/**
 * Continuous niche ingestion — layer 1 of the LightReel-style pipeline.
 *
 * `ingestNiche` discovers videos for one Niche, upserts each into
 * `TrendVideo`, and appends a `TrendVideoMetric` timeseries sample so velocity
 * can be computed later.
 *
 * ─── POPULAR CREATORS ONLY (owner ruling, 2026-07-26) ───────────────────────
 * *"for the trending videos section those videos should only be from popular
 * creators not anywhere else or any other type of creator"*. The read side
 * enforces this in lib/inspiration/trending-feed.ts. This module is the
 * matching write side, so the table stops filling with rows the feed can never
 * show.
 *
 * TWO changes, both driven by the same production measurement (read-only
 * probe, 2026-07-26):
 *
 *   1. **Every write passes a popularity gate** (`isFromPopularCreator`).
 *      Whatever source produces a candidate, a `TrendVideo` row can no longer
 *      be created for a creator who is not CURRENTLY popular. This is the
 *      invariant; the discovery source below is just policy on top of it.
 *
 *   2. **Discovery is re-pointed at popular creators' own videos.** Hashtag /
 *      keyword search returns whatever account is winning the tag, so it is
 *      structurally incapable of respecting the ruling: of the 514 TrendVideo
 *      rows it has ingested, ZERO are from a popular creator — 0 in the last
 *      7 days, 0 in 7–30 days, 0 older. Leaving that lane on with the gate in
 *      front of it would keep paying metered `tiktok-api23 /api/search/video`
 *      calls, hourly, across 15 niches, to write nothing. The lane is
 *      therefore OFF unless `TREND_INGEST_HASHTAG_DISCOVERY=true` — a one env
 *      var flip, no redeploy, mirroring the existing `TREND_INGEST_ENABLED`
 *      kill switch — and the gate still applies when it is on.
 *
 * The replacement source is popular creators' OWN videos, read straight from
 * `PublicCreatorVideo` (8,701 rows across 149 popular creators; 793 posted in
 * the last 7 days). It costs ZERO provider calls: that corpus is already kept
 * fresh by worker/popular-creator-daily-sync.ts and
 * worker/popular-creator-metric-refresh.ts. This is the same
 * PublicCreatorVideo → TrendVideo promotion the admin tool at
 * `POST /api/admin/inspiration/seed-trend-from-creators` does by hand — which
 * is where all 2,095 popular-creator TrendVideo rows came from — just on the
 * existing hourly cron instead of admin toil.
 *
 * Note this does NOT add videos to the Trending Now feed: that feed already
 * unions `PublicCreatorVideo` directly and dedupes on `postUrl`. The point is
 * to keep the shared `TrendVideo` corpus — which Inspiration Ask retrieval,
 * semantic search, format discovery and the Ultra script drop all read, and
 * which NOTHING else keeps growing — alive and on-brand, instead of frozen
 * (what a gate-only change would do) or full of media-brand content the feed
 * must hide (what the status quo does).
 *
 * Instagram hashtag discovery (discoverInstagramByHashtag) was removed along
 * with the IPRoyal residential proxy it depended on to get past IG's bot
 * detection — see lib/scrape/hashtag-discovery.ts's module doc. The hashtag
 * lane is TikTok-only.
 *
 * Upsert keying is `[platform, platformVideoId]` — a video re-discovered on a
 * later refresh updates its engagement counts rather than creating a
 * duplicate. Discovered metadata is never destructive: caption / thumbnail are
 * only overwritten when the new value is non-empty.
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
import {
  isFromPopularCreator,
  loadPopularCreatorKeys,
} from "@/lib/inspiration/trending-creator-filter";
import { fastFields } from "@/lib/inspiration/fast-fields";
import { nudgeTrendEnrich } from "@/lib/inspiration/auto-enrich-trend";
import { warmMirrorTrendingHead } from "@/lib/inspiration/warm-mirror";

/** Per-niche, per-refresh cap on how many videos we ingest — controls cost. */
export const DEFAULT_MAX_VIDEOS_PER_NICHE = 40;
/** How many videos to pull per hashtag before moving to the next one. */
const PER_HASHTAG_LIMIT = 20;

/**
 * How far back the popular-creator lane looks for videos to promote.
 *
 * The Trending Now feed's own windows are 1 / 7 / 14 days, so anything older
 * than this can never be "trending" — it would only be re-touched forever at
 * no benefit. Overridable via `TREND_INGEST_POPULAR_MAX_AGE_DAYS`.
 */
export const DEFAULT_POPULAR_SOURCE_MAX_AGE_DAYS = 30;

/**
 * A discovered video plus the platform it came from — the shape the upsert
 * loop consumes. The platform rides alongside rather than inside
 * `DiscoveredVideo` because that type is shared with the scrapers.
 */
type PlatformDiscoveredVideo = DiscoveredVideo & { _platform: Platform };

export interface IngestResult {
  nicheId: string;
  discovered: number;
  created: number;
  updated: number;
  metricsAppended: number;
  /**
   * Candidates dropped because their creator is not currently popular (owner
   * ruling — see the module doc). Counted, not silently swallowed: this is the
   * number that says whether a discovery source is pulling its weight.
   */
  skippedNonPopular: number;
  errors: string[];
}

/** Whether the metered hashtag/keyword discovery lane is enabled. */
function hashtagDiscoveryEnabled(): boolean {
  return process.env.TREND_INGEST_HASHTAG_DISCOVERY === "true";
}

/** Resolve the popular-creator lane's lookback window, ignoring junk env. */
function popularSourceMaxAgeDays(): number {
  const raw = process.env.TREND_INGEST_POPULAR_MAX_AGE_DAYS;
  if (raw === undefined || raw.trim() === "")
    return DEFAULT_POPULAR_SOURCE_MAX_AGE_DAYS;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_POPULAR_SOURCE_MAX_AGE_DAYS;
}

/**
 * Discovery lane A (default) — popular creators' own recent videos for this
 * niche, read from `PublicCreatorVideo`. Zero provider calls.
 *
 * Scoped by `creator.popularNicheId` for the same reason the admin seed tool
 * is: a `TrendVideo` row must carry a real `nicheId`, and the creator's
 * assigned popular niche is the only niche signal available for it. Popular
 * creators with no `popularNicheId` (60 of 149 in production) contribute
 * nothing here — they still reach the Trending Now feed through its
 * `PublicCreatorVideo` pool, which does not require a niche unless one is
 * being filtered on.
 */
async function discoverFromPopularCreators(
  nicheId: string,
  maxVideos: number,
): Promise<PlatformDiscoveredVideo[]> {
  const since = new Date(
    Date.now() - popularSourceMaxAgeDays() * 24 * 60 * 60 * 1000,
  );
  const rows = await prisma.publicCreatorVideo.findMany({
    where: {
      creator: { isPopular: true, popularNicheId: nicheId },
      postedAt: { gte: since },
      // Never promote a row whose thumbnail is confirmed permanently gone —
      // it would render as a blank tile everywhere TrendVideo is read.
      thumbnailDeadAt: null,
    },
    orderBy: [{ postedAt: "desc" }],
    take: maxVideos,
    select: {
      platformVideoId: true,
      caption: true,
      thumbnailUrl: true,
      mediaUrl: true,
      postUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      creator: { select: { platform: true, username: true } },
    },
  });

  return rows.map((v) => ({
    platformVideoId: v.platformVideoId,
    creatorHandle: v.creator.username,
    caption: v.caption,
    thumbnailUrl: v.thumbnailUrl,
    mediaUrl: v.mediaUrl,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt: v.postedAt,
    _platform: v.creator.platform,
  }));
}

/**
 * Ingest one niche: discover, dedupe within the run, drop anything not from a
 * currently-popular creator, and upsert up to `maxVideos` videos.
 *
 * Never throws — partial failures (one source down) are collected into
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
    skippedNonPopular: 0,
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

  // Dedupe by platform+id across BOTH lanes within this run.
  const seen = new Set<string>();
  const discovered: PlatformDiscoveredVideo[] = [];
  const admit = (video: DiscoveredVideo, platform: Platform): boolean => {
    if (!video.platformVideoId) return false;
    const key = `${platform}:${video.platformVideoId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    discovered.push({ ...video, _platform: platform });
    return true;
  };

  // ─── Lane A: popular creators' own videos (default, zero provider cost) ──
  try {
    for (const video of await discoverFromPopularCreators(nicheId, maxVideos)) {
      if (discovered.length >= maxVideos) break;
      admit(video, video._platform);
    }
  } catch (err) {
    result.errors.push(
      `popular-creators:${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ─── Lane B: metered hashtag/keyword search — OFF unless opted in ────────
  // See the module doc: 0 of the 514 rows this lane has ever ingested are from
  // a popular creator, so with the ruling in force it spends money to write
  // nothing. Everything it does return still passes the gate below.
  if (hashtagDiscoveryEnabled()) {
    const hashtags = hashtagsForNiche(niche.name, niche.slug);
    if (hashtags.length === 0) {
      result.errors.push("no-hashtag-seeds");
    }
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
          admit(video, platform);
          if (discovered.length >= maxVideos) break;
        }
        if (discovered.length >= maxVideos) break;
      }
    }
  }

  result.discovered = discovered.length;
  if (discovered.length === 0) return result;

  // ─── The popularity gate ────────────────────────────────────────────────
  // Read live on every run so a creator demoted since the last tick stops
  // being ingested immediately, with no backfill. Applied to EVERY lane, so
  // no future discovery source can reintroduce non-popular rows by omission.
  let popularKeys: ReadonlySet<string>;
  try {
    popularKeys = await loadPopularCreatorKeys();
  } catch (err) {
    // Fail CLOSED. A creator-corpus read failure must not silently degrade
    // into "ingest everything" — that is precisely the state the owner ruled
    // against, and the rows it would write are not removable by a read filter
    // later without deleting data.
    result.errors.push(
      `popular-creator-gate:${err instanceof Error ? err.message : String(err)}`,
    );
    return result;
  }

  // Upsert each admitted video + append a metric sample.
  for (const video of discovered) {
    const platform = video._platform;
    if (!isFromPopularCreator(popularKeys, platform, video.creatorHandle)) {
      result.skippedNonPopular++;
      continue;
    }
    try {
      const sample = await upsertTrendVideo(nicheId, platform, video);
      if (sample.created) result.created++;
      else result.updated++;
      if (sample.metricAppended) result.metricsAppended++;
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
 *
 * Returns whether the TrendVideo row was newly created, and whether a metric
 * sample was actually appended.
 *
 * ─── Why an existing row only gets a sample when the numbers MOVED ──────────
 * The timeseries exists so `trendDirection` can compare interval velocities;
 * a run of byte-identical samples carries no signal, it just dilutes the
 * deltas. That was harmless while the hashtag lane was the only source —
 * TrendVideoMetric holds 1,144 rows after 40 days (~29/day) because that lane
 * discovers so little. The popular-creator lane returns a full pool every
 * tick, so appending unconditionally would write up to 600 rows/hour
 * (~14,400/day, a 500x jump) that are mostly exact duplicates of the previous
 * hour's. A new row still always gets its first sample inline.
 *
 * Downstream note: worker/trend-ingest.ts's `checkIngestFreshness` watchdog
 * measures corpus freshness as `max(TrendVideoMetric.capturedAt)`, so it now
 * means "engagement numbers last MOVED" rather than "the cron last ran". The
 * popular-creator corpus's counts are refreshed by
 * worker/popular-creator-metric-refresh.ts, well inside the watchdog's 48h
 * WARN threshold; if that worker dies, the alert firing here is correct — the
 * trend corpus really is stale — it just names trend-ingest as the messenger.
 */
async function upsertTrendVideo(
  nicheId: string,
  platform: Platform,
  video: DiscoveredVideo,
): Promise<{ created: boolean; metricAppended: boolean }> {
  const existing = await prisma.trendVideo.findUnique({
    where: {
      platform_platformVideoId: {
        platform,
        platformVideoId: video.platformVideoId,
      },
    },
    select: {
      id: true,
      caption: true,
      thumbnailUrl: true,
      thumbnailMirroredAt: true,
      mediaUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
    },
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
    const caption = video.caption ?? existing.caption;
    const mediaUrl = video.mediaUrl ?? existing.mediaUrl;
    // A pass that produced NO thumbnail keeps the stored one — and must
    // leave `thumbnailMirroredAt` alone (field omitted → Prisma no-op),
    // because the stored URL's durability is unchanged by a pass that
    // never replaced it. Nulling the stamp here would flag a perfectly
    // good mirrored row as needing a re-mirror on every sweep.
    const thumbnailFields = thumbnail.url ? thumbnailMirrorFields(thumbnail) : null;
    const countsMoved =
      video.viewCount !== existing.viewCount ||
      video.likeCount !== existing.likeCount ||
      video.commentCount !== existing.commentCount;
    // The app, lib and worker read `thumbnailMirroredAt` only as "is the
    // stored URL durable" (null or not), so a pass that would only re-stamp it
    // with a new time changes nothing they can see. One reader DOES read it as
    // an age: the hand-run diagnostic scripts/probe-bare-s3-freshness.ts
    // ("mirrored in the last N hours"). Since this skip, a re-stamp happens
    // only on a pass that writes for another reason (counts, caption, media or
    // the thumbnail moved), so that probe's window under-counts TrendVideo
    // rows whose durable URL did not change. Read its TrendVideo line with
    // that in mind.
    const thumbnailChanged =
      thumbnailFields !== null &&
      (thumbnailFields.thumbnailUrl !== existing.thumbnailUrl ||
        (thumbnailFields.thumbnailMirroredAt === null) !==
          (existing.thumbnailMirroredAt === null));
    // ⛳ NO WRITE WHEN NOTHING CHANGED. The popular-creator lane returns its
    // whole pool every hour, and most videos have not moved: production ran
    // 844,313 of these updates for 33,442 real count changes, each one a new
    // row version of a row that carries a transcript
    // (docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md, finding W5).
    if (
      !countsMoved &&
      !thumbnailChanged &&
      caption === existing.caption &&
      mediaUrl === existing.mediaUrl
    ) {
      return { created: false, metricAppended: false };
    }
    await prisma.trendVideo.update({
      where: { id: existing.id },
      data: {
        viewCount: video.viewCount,
        likeCount: video.likeCount,
        commentCount: video.commentCount,
        caption,
        ...(thumbnailFields ?? {}),
        mediaUrl,
      },
      // The result is not read. Without this Prisma returns the whole row.
      select: { id: true },
    });
    if (!countsMoved) return { created: false, metricAppended: false };

    await prisma.trendVideoMetric.create({
      data: {
        trendVideoId: existing.id,
        viewCount: video.viewCount,
        likeCount: video.likeCount,
        commentCount: video.commentCount,
      },
    });
    return { created: false, metricAppended: true };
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
  return { created: Boolean(created), metricAppended: true };
}
