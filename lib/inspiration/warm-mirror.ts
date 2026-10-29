/**
 * Warm-at-ingest video mirroring — enqueue the mirror when a video ENTERS the
 * corpus, not when someone finally clicks play on it.
 *
 * ## Why this exists
 *
 * #1101 attacked the waste around the TikTok resolve — in-process retries with
 * decorrelating gaps, a shorter queue backoff, higher mirror concurrency, a
 * client poll ramp — and took first-play latency from ~13.9 s to ~10.3 s with
 * failures from ~32% to ~2–5%. It named its own residual precisely:
 *
 *   > The residual ~10 s is dominated by the resolve itself (~5.7 s expected,
 *   > ~3.6 s even when it succeeds first try). That is irreducible on the click
 *   > path — it is a third-party call with a ~31% hit rate.
 *
 * There is no tuning left. A ~31%-success third-party call needs ~3.2 attempts
 * in expectation, and you cannot make that fast; you can only make it happen
 * BEFORE the click. That is all this module does.
 *
 * ## What it deliberately does NOT do: warm everything
 *
 * The cold corpus is ~3,731 TikTok rows ≈ 11,700–14,300 metered calls against a
 * 6,000/day ceiling SHARED with live scraping — multiple days of full quota to
 * buy coverage of, as it turns out, almost nothing. The only revealed-preference
 * signal in this schema is mirror touches (a mirrored/attempted row is a row a
 * human actually clicked), and across the complete history of 21 TikTok
 * TrendVideo plays:
 *
 *   - ranked by `postedAt` DESC, ALL 21 fell in the top 44 and 19 in the top 29;
 *   - ranked by `viewCount` DESC they sat at 318–628 of 818. **View count is
 *     ANTI-predictive** — warming the top-N by views would have hit ~zero of
 *     them. That negative result is why the selector below scores by
 *     `trendScore` (velocity × recency decay) and never by raw views.
 *   - `createdAt` is a poor proxy too: trend ingest bulk-inserts, so it clusters
 *     by discovery batch rather than by feed position.
 *
 * So the rule is TOP-N BY THE SAME `trendScore` THE FEED ITSELF RANKS BY,
 * inside the same 14-day window the feed queries. Its key property is that it
 * is INVARIANT TO SCRAPE VOLUME: trend ingest now produces ~462 new TikTok rows
 * a day, and warming all of them would cost ~1,455 calls/day (30% of the bulk
 * ceiling) forever. Warming the top 60 costs ~190 calls/day no matter how much
 * the scraper ingests, because in steady state only rows that genuinely
 * displace something in the visible head get warmed. A "warm everything in the
 * window" rule would NOT be robust here — at 462 rows/day the 14-day window
 * holds thousands within a fortnight.
 *
 * ## Instagram is free and should be warmed first
 *
 * Instagram rows carry a `mediaUrl` on cdninstagram.com / fbcdn.net which is
 * freshly signed and ALIVE at ingest, and both hosts are already on
 * THUMBNAIL_HOST_ALLOWLIST — so a direct-fetch mirror enqueued at ingest costs
 * ZERO provider calls of any kind. Today the same bytes instead cost a paid
 * instagram-looter2 single-post re-scrape on first play, out of the budget
 * that is actually under pressure (looter2 hit exactly 6,000/6,000 on
 * 2026-07-25, versus tiktok-api23's ~1,031/6,000). Warming Instagram at ingest
 * is pure upside. It only works for NEW rows: the 12,109-row Instagram backlog
 * has stored URLs that are already dead, so there is nothing free to backfill.
 *
 * ## Boundary
 *
 * `lib/` only. The enqueue is a pure Redis add (see lib/queue.ts) and the
 * download stays in `worker/video-mirror.ts` — worker code is never imported
 * into the Next.js app.
 *
 * ## Relationship to the automatic-enrichment work
 *
 * Automatic enrichment on every scrape landed as #1103 while this was in
 * flight, and its module doc scoped mirroring OUT on purpose: *"it does NOT
 * resolve TikTok media URLs, which would be one metered RapidAPI call per
 * video."* That seam was left open deliberately, and this module fills it
 * rather than building a second path.
 *
 * Concretely, every hook here sits at the SAME post-upsert call site #1103
 * already enqueues from — `ingestNiche` (beside `nudgeTrendEnrich`),
 * `refreshPublicCreator` and `reference-from-url` (both beside
 * `enqueueAutoEnrich`) — so there is one place per producer where "a new video
 * arrived" fans out, not two.
 *
 * What is deliberately NOT reused is `nudgeTrendEnrich` itself. It is a
 * payload-less nudge because the trend-enrich worker's selector is unscoped;
 * mirroring needs per-row `(id, postUrl, mediaUrl)` and a spend-bounded
 * selection, so it enqueues its own jobs alongside that call.
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueVideoMirror, enqueueVideoMirrorWarm } from "@/lib/queue";
import { trendScore } from "@/lib/inspiration/trends";
import {
  shouldWarmMirror,
  shouldEnqueueVideoMirror,
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
  type WarmableVideoMirrorSource,
  type WarmVideoMirrorState,
} from "@/lib/inspiration/video-mirror";

/**
 * How many trending rows one ingest tick may warm.
 *
 * Matched to what the feed can actually DISPLAY, not to what the scraper
 * produces: `getTrendingFeed` takes `limit` 24 by default and 60 at most,
 * inside a 14-day window, after a per-creator cap of 4. 60 is therefore the
 * largest set a user could possibly reach in one view of the Trending tab —
 * warming past it buys nothing anyone can see.
 */
export const WARM_TREND_HEAD_LIMIT = 60;

/** The trending feed's own recency window — kept in sync with getTrendingFeed. */
export const WARM_TREND_RECENCY_DAYS = 14;

/**
 * Candidate pool size for the trend selector. Deliberately wider than
 * {@link WARM_TREND_HEAD_LIMIT} because `trendScore` is computed in JS (it is
 * a function of viewCount and age, not a column — see lib/inspiration/trends.ts)
 * and therefore cannot be ordered in SQL. 300 mirrors `getTrendingFeed`'s own
 * candidate cap so the two see the same pool.
 */
const WARM_TREND_CANDIDATE_POOL = 300;

/**
 * Per-creator cap for public-creator warming: the exact rows `listPopularCreators`
 * renders on a creator card (`take: 3, orderBy viewCount desc`).
 *
 * Note this is the ONE place view-rank is used, and it is used because it is
 * what the card literally displays — not because views predict plays (they
 * anti-predict, see the module doc). This tier is openly speculative: exactly
 * one TikTok PublicCreatorVideo has ever been played in the product's history,
 * and it was rank 20 within its creator, not top-3.
 */
export const WARM_POPULAR_CREATOR_TOP_N = 3;

/** Outcome of one warm pass — every number is a COUNT, for logging and tests. */
export interface WarmMirrorSummary {
  /** Rows the selector considered. */
  readonly considered: number;
  /** Rows that passed every filter and were handed to the queue. */
  readonly enqueued: number;
  /** Rows skipped because they are mirrored or inside a cooldown. */
  readonly skippedNotWarmable: number;
  /** Rows skipped because they carry no URL this strategy can use. */
  readonly skippedNoSource: number;
  /** Enqueues Redis did not accept (never throws — see enqueueVideoMirrorWarm). */
  readonly enqueueFailed: number;
  /** Upper bound on metered RapidAPI calls this pass could cost. */
  readonly projectedTikTokCalls: number;
}

const EMPTY_SUMMARY: WarmMirrorSummary = {
  considered: 0,
  enqueued: 0,
  skippedNotWarmable: 0,
  skippedNoSource: 0,
  enqueueFailed: 0,
  projectedTikTokCalls: 0,
};

/**
 * Expected metered tiktok-api23 calls per TikTok video warmed.
 *
 * Derived, not guessed. `mirrorTikTokVideoToStorage` loops the resolve up to
 * TIKTOK_RESOLVE_ATTEMPTS = 5, breaking on first success, and every iteration
 * meters one call. For a per-call success rate p the truncated geometric
 * expectation is (1−(1−p)^5)/p. At the measured p = 0.31 that is 2.72 calls;
 * the warm queue runs `attempts: 1` so there is no job-level retry to double
 * it (the LIVE queue's `attempts: 2` is what makes a live enqueue cost up to
 * 3.15). Rounded up to 3.2 as a deliberately conservative planning figure,
 * because p itself is estimated from only 49 calls (95% CI ≈ 13–39%).
 *
 * Used ONLY for projection and reporting. The real enforcement is the "warm"
 * budget tier (lib/scrape/tiktok-api23-budget.ts), which counts actual metered
 * calls — a projection can be wrong, a counter cannot.
 */
export const EXPECTED_CALLS_PER_TIKTOK_WARM = 3.2;

/** A row shaped for warming — the minimum every selector must produce. */
export interface WarmMirrorCandidate extends WarmVideoMirrorState {
  readonly id: string;
  /**
   * The full Prisma `Platform` enum rather than a hand-narrowed subset.
   *
   * Narrowing it here would push every caller into a cast — a pasted reference
   * link, for instance, carries whatever `Platform` the URL parser produced,
   * which includes FACEBOOK. Nothing downstream needs the narrowing either:
   * {@link warmMirrorPayload} branches on TIKTOK and treats everything else as
   * a direct byte fetch, which is gated on a real allowlisted `mediaUrl`
   * anyway, so an unexpected platform degrades to "no usable source" rather
   * than to a wrong strategy.
   */
  readonly platform: Platform;
  readonly postUrl: string | null;
  readonly mediaUrl: string | null;
}

/** The columns every warm selector must select. Shared so they cannot drift. */
export const WARM_CANDIDATE_SELECT = {
  id: true,
  postUrl: true,
  mediaUrl: true,
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
  videoMirrorWarmAttemptedAt: true,
} as const;

/**
 * Turn one candidate row into a warm job payload, or `null` when it carries
 * nothing this platform's strategy can use.
 *
 * The host gates are the SAME ones the worker re-applies at the point of use
 * (a payload crosses Redis in between), and the same ones the play route
 * applies before its live enqueue — shared imports rather than re-implemented
 * checks, so the enqueue side and download side cannot drift apart.
 */
export function warmMirrorPayload(
  row: WarmMirrorCandidate,
  source: WarmableVideoMirrorSource,
):
  | { videoId: string; source: WarmableVideoMirrorSource; pageUrl: string; strategy: "yt-dlp" }
  | { videoId: string; source: WarmableVideoMirrorSource; sourceUrl: string; strategy: "direct-fetch" }
  | null {
  if (row.platform === "TIKTOK") {
    // TikTok rows carry NO mediaUrl at all (verified: 0 of 2,927 PCV and 0 of
    // 803 TrendVideo), so the paid resolve is the only path — there is no free
    // alternative being passed over here.
    if (!row.postUrl || !isMirrorableTikTokPageUrl(row.postUrl)) return null;
    return {
      videoId: row.id,
      source,
      pageUrl: row.postUrl,
      // Legacy wire value kept for backward compat with in-flight Redis jobs;
      // nothing downstream spawns yt-dlp any more (owner ruling 2026-07-25).
      strategy: "yt-dlp",
    };
  }

  // Instagram (and anything else with a live CDN url): FREE — a direct byte
  // fetch, zero provider calls. Only viable while the signed url is still
  // alive, which is exactly why this is worth doing AT INGEST and is not
  // backfillable for the existing 12k-row backlog.
  if (!row.mediaUrl || !isMirrorableSourceUrl(row.mediaUrl)) return null;
  return {
    videoId: row.id,
    source,
    sourceUrl: row.mediaUrl,
    strategy: "direct-fetch",
  };
}

/**
 * Enqueue warm mirrors for a batch of candidate rows. Idempotent at three
 * layers (see `shouldWarmMirror`'s doc): this predicate filters here, the
 * deterministic jobId collapses bursts in Redis, and the worker re-reads the
 * row before spending anything.
 *
 * Never throws. A warm pass is a side-effect of ingestion, and a Redis hiccup
 * must never turn a successful scrape into a failed one.
 */
export async function enqueueWarmMirrors(
  rows: readonly WarmMirrorCandidate[],
  source: WarmableVideoMirrorSource,
  now: number = Date.now(),
): Promise<WarmMirrorSummary> {
  let enqueued = 0;
  let skippedNotWarmable = 0;
  let skippedNoSource = 0;
  let enqueueFailed = 0;
  let tiktokEnqueued = 0;

  for (const row of rows) {
    if (!shouldWarmMirror(row, now)) {
      skippedNotWarmable++;
      continue;
    }
    const payload = warmMirrorPayload(row, source);
    if (!payload) {
      skippedNoSource++;
      continue;
    }
    const accepted = await enqueueVideoMirrorWarm(payload);
    if (accepted) {
      enqueued++;
      if (payload.strategy === "yt-dlp") tiktokEnqueued++;
    } else {
      enqueueFailed++;
    }
  }

  return {
    considered: rows.length,
    enqueued,
    skippedNotWarmable,
    skippedNoSource,
    enqueueFailed,
    projectedTikTokCalls: Math.ceil(tiktokEnqueued * EXPECTED_CALLS_PER_TIKTOK_WARM),
  };
}

/**
 * Rank candidates by the SAME `trendScore` the feed ranks by and keep the head.
 *
 * Exported for testing and for the backfill script, which must process in
 * exactly this order so value accrues from the first minute rather than after
 * the whole run.
 */
export function selectWarmTrendHead<T extends { viewCount: number; postedAt: Date }>(
  rows: readonly T[],
  limit: number = WARM_TREND_HEAD_LIMIT,
  now: Date = new Date(),
): T[] {
  return [...rows]
    .map((r) => ({ r, score: trendScore(Math.max(0, r.viewCount), r.postedAt, now) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, limit))
    .map((x) => x.r);
}

/**
 * THE TREND-INGEST HOOK. Warm the visible head of the trending feed.
 *
 * Called after `ingestNiche`'s upsert loop. Deliberately NOT "warm everything
 * this tick created" — see the module doc: that costs ~1,455 calls/day and
 * scales with scrape volume, whereas this costs ~190 calls/day and does not.
 *
 * Selects across the WHOLE window rather than only this tick's rows on
 * purpose. The question worth spending on is "what is in the visible head
 * right now", and a row ingested three ticks ago that has since accelerated
 * into the top 60 deserves warming exactly as much as one created this
 * minute. It also makes the pass self-healing: rows the previous tick failed
 * to enqueue get another chance for free, with no extra bookkeeping.
 */
export async function warmMirrorTrendingHead(
  options: {
    limit?: number;
    recencyDays?: number;
    now?: Date;
  } = {},
): Promise<WarmMirrorSummary> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? WARM_TREND_HEAD_LIMIT;
  const recencyDays = options.recencyDays ?? WARM_TREND_RECENCY_DAYS;
  const since = new Date(now.getTime() - recencyDays * 24 * 60 * 60 * 1000);

  try {
    const candidates = await prisma.trendVideo.findMany({
      where: {
        postedAt: { gte: since },
        // Never spend on a row the feed will not render — the same
        // `thumbnailDeadAt: null` filter every public-facing query applies.
        thumbnailDeadAt: null,
        mirroredVideoKey: null,
      },
      orderBy: { postedAt: "desc" },
      take: WARM_TREND_CANDIDATE_POOL,
      select: {
        ...WARM_CANDIDATE_SELECT,
        platform: true,
        viewCount: true,
        postedAt: true,
      },
    });

    const head = selectWarmTrendHead(candidates, limit, now);
    return await enqueueWarmMirrors(
      head as unknown as WarmMirrorCandidate[],
      "TREND_VIDEO",
      now.getTime(),
    );
  } catch (err) {
    console.warn(
      "[warm-mirror] trending-head warm pass failed:",
      err instanceof Error ? err.message : String(err),
    );
    return EMPTY_SUMMARY;
  }
}

/**
 * THE PUBLIC-CREATOR HOOK. Warm rows a creator refresh just wrote.
 *
 * Two very different economics behind one call, which is why the split is
 * inside rather than at the call site:
 *
 *   - INSTAGRAM rows are FREE (direct-fetch of a freshly-signed, currently
 *     alive CDN url — zero provider calls), so every new row is warmed. This
 *     is the part that should ship first and the part that relieves the budget
 *     actually under pressure.
 *   - TIKTOK rows cost ~3.2 metered calls each, so they are restricted to
 *     popular creators and to the top {@link WARM_POPULAR_CREATOR_TOP_N} by
 *     viewCount — the exact rows a creator card renders. Openly speculative;
 *     there is one TikTok PublicCreatorVideo play in the product's history.
 *
 * `videoIds` should be the BRAND-NEW rows from the refresh (refreshPublicCreator
 * already tracks these as `newVideoIds`), which is what keeps a re-sync from
 * re-enqueuing: an unchanged row is not new, so it is never even considered.
 */
export async function warmMirrorPublicCreatorVideos(
  videoIds: readonly string[],
  options: { now?: Date } = {},
): Promise<WarmMirrorSummary> {
  if (videoIds.length === 0) return EMPTY_SUMMARY;
  const now = options.now ?? new Date();

  try {
    const rows = await prisma.publicCreatorVideo.findMany({
      where: { id: { in: [...videoIds] }, mirroredVideoKey: null },
      select: {
        ...WARM_CANDIDATE_SELECT,
        viewCount: true,
        creatorId: true,
        creator: { select: { platform: true, isPopular: true } },
      },
    });

    const instagram: WarmMirrorCandidate[] = [];
    const tiktokByCreator = new Map<string, (WarmMirrorCandidate & { viewCount: number })[]>();

    for (const row of rows) {
      const platform = row.creator.platform;
      const candidate = { ...row, platform } as unknown as WarmMirrorCandidate & {
        viewCount: number;
      };
      if (platform !== "TIKTOK") {
        instagram.push(candidate);
        continue;
      }
      // Paid path — popular creators only.
      if (!row.creator.isPopular) continue;
      const bucket = tiktokByCreator.get(row.creatorId) ?? [];
      bucket.push(candidate);
      tiktokByCreator.set(row.creatorId, bucket);
    }

    const tiktokHead: WarmMirrorCandidate[] = [];
    for (const bucket of tiktokByCreator.values()) {
      bucket.sort((a, b) => b.viewCount - a.viewCount);
      tiktokHead.push(...bucket.slice(0, WARM_POPULAR_CREATOR_TOP_N));
    }

    const igSummary = await enqueueWarmMirrors(
      instagram,
      "PUBLIC_CREATOR_VIDEO",
      now.getTime(),
    );
    const ttSummary = await enqueueWarmMirrors(
      tiktokHead,
      "PUBLIC_CREATOR_VIDEO",
      now.getTime(),
    );
    return mergeSummaries(igSummary, ttSummary);
  } catch (err) {
    console.warn(
      "[warm-mirror] public-creator warm pass failed:",
      err instanceof Error ? err.message : String(err),
    );
    return EMPTY_SUMMARY;
  }
}

/**
 * THE PASTED-LINK HOOK — and the one place warming uses the LIVE queue.
 *
 * Someone pasting a reference URL is the highest-intent surface in the
 * product: they are about to watch it, usually within seconds. Treating that
 * as speculative would be exactly wrong — it would pace the job behind the
 * warm limiter and bill it to the warm tier, which is cut off at 45% of the
 * day, so the one video a user is actively waiting for could be the one the
 * budget refuses. So this enqueues on the LIVE queue at the INTERACTIVE tier,
 * identical to what a play click produces.
 *
 * It still buys the whole point of warming: the mirror starts at PASTE time
 * rather than at PLAY time, which is typically several seconds of head start
 * on a ~10 s resolve, and often all of it.
 */
export async function warmMirrorPastedReference(
  row: WarmMirrorCandidate,
  source: WarmableVideoMirrorSource,
  now: number = Date.now(),
): Promise<boolean> {
  // The LIVE predicate, not the warm one — this is user-intent work, so it is
  // allowed to run inside the warm cooldown and is gated only by the same
  // already-mirrored / live-cooldown rules a play click obeys.
  if (!shouldEnqueueVideoMirror(row, now)) return false;
  const payload = warmMirrorPayload(row, source);
  if (!payload) return false;
  return enqueueVideoMirror(payload);
}

function mergeSummaries(
  a: WarmMirrorSummary,
  b: WarmMirrorSummary,
): WarmMirrorSummary {
  return {
    considered: a.considered + b.considered,
    enqueued: a.enqueued + b.enqueued,
    skippedNotWarmable: a.skippedNotWarmable + b.skippedNotWarmable,
    skippedNoSource: a.skippedNoSource + b.skippedNoSource,
    enqueueFailed: a.enqueueFailed + b.enqueueFailed,
    projectedTikTokCalls: a.projectedTikTokCalls + b.projectedTikTokCalls,
  };
}
