/**
 * Continuous niche ingestion — layer 1 of the LightReel-style pipeline.
 *
 * `ingestNiche` discovers trending TikTok videos for one Niche (by hashtag),
 * upserts each into `TrendVideo`, and appends a `TrendVideoMetric` timeseries
 * sample so velocity can be computed later.
 *
 * Instagram hashtag discovery (discoverInstagramByHashtag) was removed along
 * with the IPRoyal residential proxy it depended on to get past IG's bot
 * detection — see lib/scrape/hashtag-discovery.ts's module doc. Niche
 * ingestion is TikTok-only until a proxy-free IG discovery provider exists.
 *
 * Upsert keying is `[platform, platformVideoId]` — a video re-discovered on a
 * later refresh updates its engagement counts and gets a fresh metric row,
 * rather than creating a duplicate. Discovered metadata is never destructive:
 * caption / thumbnail are only overwritten when the new value is non-empty.
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  discoverTikTokByHashtag,
  hashtagsForNiche,
  type DiscoveredVideo,
} from "@/lib/scrape/hashtag-discovery";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import { fastFields } from "@/lib/inspiration/fast-fields";
import { nudgeTrendEnrich } from "@/lib/inspiration/auto-enrich-trend";
import { warmMirrorTrendingHead } from "@/lib/inspiration/warm-mirror";

/** Per-niche, per-refresh cap on how many videos we ingest — controls cost. */
export const DEFAULT_MAX_VIDEOS_PER_NICHE = 40;
/** How many videos to pull per hashtag before moving to the next one. */
const PER_HASHTAG_LIMIT = 20;

export interface IngestResult {
  nicheId: string;
  discovered: number;
  created: number;
  updated: number;
  metricsAppended: number;
  errors: string[];
}

/**
 * Ingest one niche. Discovers across TikTok + Instagram for each hashtag seed,
 * dedupes within the run, and upserts up to `maxVideos` videos.
 *
 * Never throws — partial failures (one platform down) are collected into
 * `errors` so the worker can still record what succeeded.
 */
export async function ingestNiche(
  nicheId: string,
  options: { maxVideos?: number } = {},
): Promise<IngestResult> {
  const maxVideos = options.maxVideos ?? DEFAULT_MAX_VIDEOS_PER_NICHE;
  const result: IngestResult = {
    nicheId,
    discovered: 0,
    created: 0,
    updated: 0,
    metricsAppended: 0,
    errors: [],
  };

  const niche = await prisma.niche.findUnique({
    where: { id: nicheId },
    select: { id: true, name: true, slug: true },
  });
  if (!niche) {
    result.errors.push("niche-not-found");
    return result;
  }

  const hashtags = hashtagsForNiche(niche.name, niche.slug);
  if (hashtags.length === 0) {
    result.errors.push("no-hashtag-seeds");
    return result;
  }

  // Discover across both platforms, deduping by platform+id within this run.
  const seen = new Set<string>();
  const discovered: DiscoveredVideo[] = [];

  for (const tag of hashtags) {
    if (discovered.length >= maxVideos) break;

    const remaining = maxVideos - discovered.length;
    const perTag = Math.min(PER_HASHTAG_LIMIT, remaining);

    const [tiktok] = await Promise.allSettled([
      discoverTikTokByHashtag(tag, perTag),
    ]);

    for (const [platform, settled] of [
      ["TIKTOK", tiktok],
    ] as const) {
      if (settled.status === "rejected") {
        result.errors.push(
          `${platform}:${tag}:${settled.reason instanceof Error ? settled.reason.message : String(settled.reason)}`,
        );
        continue;
      }
      for (const video of settled.value) {
        if (!video.platformVideoId) continue;
        const key = `${platform}:${video.platformVideoId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        discovered.push({ ...video, _platform: platform } as DiscoveredVideo & {
          _platform: Platform;
        });
        if (discovered.length >= maxVideos) break;
      }
      if (discovered.length >= maxVideos) break;
    }
  }

  result.discovered = discovered.length;

  // Upsert each discovered video + append a metric sample.
  for (const video of discovered) {
    const platform = (video as DiscoveredVideo & { _platform: Platform })
      ._platform;
    try {
      const sample = await upsertTrendVideo(nicheId, platform, video);
      if (sample.created) result.created++;
      else result.updated++;
      result.metricsAppended++;
    } catch (err) {
      result.errors.push(
        `upsert:${platform}:${video.platformVideoId}:${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // Automatic phase-2 enrichment ("from any source"). Correctness here was
  // never in doubt — worker/trend-enrich.ts's claim selector is UNSCOPED, so
  // every TrendVideo is already reachable — but a freshly-ingested row would
  // otherwise sit un-enriched for up to a full 15-minute tick. One empty-
  // payload nudge, bucket-deduped per niche, removes that wait; it is the same
  // move the admin "Seed Trend index" route already makes after seeding.
  //
  // Deliberately AFTER the loop, not per video: the trend queue's payload has
  // no `videoIds` branch (nothing needs one), so a per-video nudge would be N
  // identical no-op enqueues. Never throws — a Redis outage just means the
  // tick handles it on schedule.
  await nudgeTrendEnrich({ nicheId, createdCount: result.created });

  // ─── Warm-at-ingest: mirror the visible head of the trending feed ────────
  // 100% of the TikTok plays ever observed in production came from this
  // corpus, so this is the hook that matters. It runs on EVERY call, including
  // ones that created nothing, because the selector's question is "what is in
  // the visible head right now" — a row ingested three ticks ago that has
  // since accelerated into the top 60 is worth exactly as much as a new one,
  // and re-running is free (three de-dup layers, see lib/inspiration/warm-mirror.ts).
  //
  // Bounded by SELECTION, not by scrape volume: top-60-by-trendScore inside the
  // feed's own 14-day window costs ~190 metered calls/day no matter how many
  // rows the scraper produced. Warming everything created instead would cost
  // ~1,455 calls/day (30% of the bulk ceiling) and would grow with ingestion.
  //
  // KNOWN AND ACCEPTED REDUNDANCY: worker/trend-ingest.ts fans out one job per
  // niche (15 today), so this global head pass runs ~15x per hourly tick. Every
  // pass after the first is a no-op in the only sense that costs money — the
  // deterministic, cooldown-bucketed jobId means the repeated enqueues collapse
  // onto the same ≤60 jobs, so metered RapidAPI spend is unchanged. What the
  // repeats do cost is ~15 extra indexed `findMany(take: 300)` queries and
  // ~900 pipelined Redis `add`s per hour, which is genuinely negligible at this
  // scale. It buys real robustness in exchange: the pass is self-healing across
  // niches, so a row that failed to enqueue on one niche's job (Redis blip,
  // 1s enqueue timeout) is simply picked up by the next, with no retry
  // bookkeeping anywhere. Hoisting this to the fan-out branch would remove the
  // redundancy and the self-healing together, and would move the hook away from
  // the call site the concurrent auto-enrichment work also hooks.
  //
  // Never throws (the callee swallows its own errors and returns an empty
  // summary) — ingestion must not fail because a Redis add did.
  const warmed = await warmMirrorTrendingHead();
  if (warmed.enqueued > 0) {
    console.log(
      `[Ingest] ${niche.slug}: warmed ${warmed.enqueued} trending-head mirror(s) ` +
        `(~${warmed.projectedTikTokCalls} projected tiktok-api23 calls)`,
    );
  }

  return result;
}

/**
 * Upsert a single discovered video and append a TrendVideoMetric row.
 * Returns whether the TrendVideo row was newly created.
 */
async function upsertTrendVideo(
  nicheId: string,
  platform: Platform,
  video: DiscoveredVideo,
): Promise<{ created: boolean }> {
  const existing = await prisma.trendVideo.findUnique({
    where: {
      platform_platformVideoId: {
        platform,
        platformVideoId: video.platformVideoId,
      },
    },
    select: { id: true, caption: true, thumbnailUrl: true, mediaUrl: true },
  });

  // Mirror the (signed, soon-to-expire) IG/TikTok CDN thumbnail to durable
  // storage so the card stays renderable after the signature expires.
  // `mirrorThumbnails` skips null and already-durable URLs with NO network
  // call, so a re-discovery on a later refresh costs no extra download.
  // Best-effort: it never throws, and reports `durable: false` (carrying the
  // original URL) on any failure, so ingest is never blocked by a storage
  // hiccup — the failure is recorded as a null `thumbnailMirroredAt` instead
  // of vanishing.
  const [thumbnail] = await mirrorThumbnails([
    {
      key: `trend-${platform}-${video.platformVideoId}`,
      url: video.thumbnailUrl,
    },
  ]);

  if (existing) {
    // Update engagement counts; only overwrite metadata when we have a value.
    await prisma.trendVideo.update({
      where: { id: existing.id },
      data: {
        viewCount: video.viewCount,
        likeCount: video.likeCount,
        commentCount: video.commentCount,
        caption: video.caption ?? existing.caption,
        // A pass that produced NO thumbnail keeps the stored one — and must
        // leave `thumbnailMirroredAt` alone (field omitted → Prisma no-op),
        // because the stored URL's durability is unchanged by a pass that
        // never replaced it. Nulling the stamp here would flag a perfectly
        // good mirrored row as needing a re-mirror on every sweep.
        ...(thumbnail.url ? thumbnailMirrorFields(thumbnail) : {}),
        mediaUrl: video.mediaUrl ?? existing.mediaUrl,
      },
    });
    await prisma.trendVideoMetric.create({
      data: {
        trendVideoId: existing.id,
        viewCount: video.viewCount,
        likeCount: video.likeCount,
        commentCount: video.commentCount,
      },
    });
    return { created: false };
  }

  const created = await prisma.trendVideo.create({
    data: {
      nicheId,
      platform,
      platformVideoId: video.platformVideoId,
      creatorHandle: video.creatorHandle || "unknown",
      caption: video.caption,
      ...thumbnailMirrorFields(thumbnail),
      // Phase-1 (fast path) enrichment scalars — pure, zero-I/O, zero-cost
      // functions of the caption, so the row carries a hook + format label the
      // instant it exists instead of waiting for the enrich tick. Create-only:
      // the background pass recomputes both from the transcript, and the
      // re-discovery `update` branch above must never overwrite that. Does NOT
      // set `enrichedAt` — the row still owes a transcript + embedding.
      ...fastFields({ caption: video.caption }),
      mediaUrl: video.mediaUrl ?? null,
      postUrl: video.postUrl,
      viewCount: video.viewCount,
      likeCount: video.likeCount,
      commentCount: video.commentCount,
      postedAt: video.postedAt,
      metrics: {
        create: {
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
        },
      },
    },
  });
  return { created: Boolean(created) };
}
