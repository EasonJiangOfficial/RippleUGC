/**
 * worker/boosted-youtube-refresh.ts — VIEW COUNTS FOR BOOSTED **YOUTUBE** POSTS.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * A boosted (partner-delivered) account is a `ConnectedAccount` with a handle
 * and NO token, ever — `upsertPartnerHandleAccount` mints it that way because
 * the creator does not own the account. So `syncPostsForAccount` returns
 * "nothing synced" for it (`hasApiRail` is false) and the ONLY metrics rail
 * for a boosted post is `worker/partner-analytics-refresh.ts`, which is gated
 * on `PARTNER_ANALYTICS_API_URL` / `PARTNER_ANALYTICS_API_TOKEN` — absent on
 * every environment, with an API shape that is still a guess.
 *
 * Boosted YouTube posts therefore have no view counts and no way to get them.
 * YouTube is the one boosted platform we CAN serve today, because a channel's
 * uploads and their statistics are public: given the handle an admin already
 * typed in, the YouTube Data API answers with no token and no consent.
 *
 * TikTok, Instagram and Facebook boosted handles still have no public source
 * and are deliberately untouched by this module.
 *
 * ═══ ⛔ THE HAZARD THIS MODULE IS SHAPED AROUND ════════════════════════════
 * A boosted creator's channel holds their WHOLE history — videos from long
 * before they joined Ripple, and videos posted outside it. `PlatformPost.
 * viewCount` feeds earnings and payout surfaces, so minting a `PlatformPost`
 * for every video on the channel would pay the creator for work Ripple never
 * did. That is strictly worse than having no view counts at all.
 *
 * ⛳ SO THE CHANNEL SCAN IS FOR **MATCHING**, NEVER FOR CLAIMING. A view count
 * only ever lands on a post Ripple actually handed off, and the join is
 * {@link matchHandoffsToChannelVideos} — see its docblock for the rule and for
 * what it refuses. When a match is not confident, this module does NOTHING:
 * no row, no view count, no guess.
 *
 * ═══ THE TWO RAILS INSIDE ONE PASS ═════════════════════════════════════════
 *   REFRESH   a handed-off post that ALREADY has a `PlatformPost` (staff
 *             pasted the link into the Sheet's `post_link` column and
 *             `lib/sheets/handoff-writeback.ts` minted the row). The join is
 *             the exact `platformPostId` — no guessing at all.
 *   DISCOVERY a handed-off post staff never pasted a link for has NO
 *             `PlatformPost` row anywhere. This is the value the channel scan
 *             adds: find the video that scheduled post became, without waiting
 *             on a human to paste a URL. Confident matches only.
 *
 * ═══ COEXISTENCE WITH THE PARTNER-ANALYTICS RAIL ═══════════════════════════
 * Nothing in `worker/partner-analytics-refresh.ts` or
 * `lib/partner-analytics/*` is touched, and `syncPostsForAccount`'s no-API-rail
 * early return is left exactly as it is. If the partner API ever arrives, both
 * jobs will select the same YouTube `PlatformPost` rows and both will write
 * through `buildPartnerMetricsUpdate` + a `viewCount: { lte: … }` guard, which
 * is monotone: whichever source read the higher number wins, the loser writes
 * nothing, and the outcome does not depend on which ran first or how often.
 * The only division of labour worth adding later is a platform filter on one
 * of them; it is not needed for correctness.
 *
 * ═══ QUOTA ════════════════════════════════════════════════════════════════
 * Every call goes through the ONE client (`lib/scrape/youtube-inspiration.ts`)
 * and the ONE accountant (`lib/scrape/youtube-data-budget.ts`). `search.list`
 * (100 units) stays structurally unreachable. Cost is 4 units per boosted
 * handle per run: 1 to resolve the handle to a `UC…` id, then 3 for the
 * refresh (channels + playlistItems + videos).
 *
 * ponytail: the handle→channel resolve is re-paid every run because a PARTNER
 * `ConnectedAccount` has nowhere to cache a `UC…` id (`platformUserId` is
 * `partner:<handle>` and is the row's identity). At 4 handles that is 16 of
 * 9,000 daily units. If the boosted roster ever reaches the hundreds, add a
 * nullable `ytChannelId` column to `ConnectedAccount` and drop to 3.
 *
 * Callers: worker/index.ts (6-hourly enrich cron).
 * Tests: worker/__tests__/boosted-youtube-refresh.test.ts.
 * No schema change.
 */
import { prisma } from "@/lib/prisma";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import { buildPartnerMetricsUpdate } from "@/lib/partner-analytics/metrics";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import {
  fetchYouTubeCreatorVideos,
  resolveYouTubeChannelByHandle,
  YouTubeQuotaExceededError,
} from "@/lib/scrape/youtube-inspiration";
import { YouTubeUnitBudgetExhaustedError } from "@/lib/scrape/youtube-data-budget";

/**
 * How long AFTER the scheduled time a staff-published video may appear and
 * still be accepted as that post. Staff publish by hand and can run late; a
 * week is generous without being a licence to sweep up the back catalogue.
 */
export const MATCH_WINDOW_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * …and how long BEFORE. Small on purpose: publishing early is possible, but
 * every hour of slack here is an hour of the creator's pre-Ripple history
 * that becomes eligible to be claimed.
 */
export const MATCH_WINDOW_BEFORE_MS = 24 * 60 * 60 * 1000;

/** Bounds a single run's quota spend (4 units each). */
export const MAX_ACCOUNTS_PER_RUN = 100;

export interface BoostedYouTubeRefreshResult {
  status: "ok" | "skipped-no-api-key" | "quota-exhausted";
  accountsConsidered: number;
  /** Handed-off posts newly joined to a channel video by the title+window rule. */
  postsDiscovered: number;
  /** PlatformPost rows whose view count actually moved. */
  postsUpdated: number;
  errors: number;
}

function emptyResult(
  status: BoostedYouTubeRefreshResult["status"],
): BoostedYouTubeRefreshResult {
  return {
    status,
    accountsConsidered: 0,
    postsDiscovered: 0,
    postsUpdated: 0,
    errors: 0,
  };
}

// ─── The matching rule ──────────────────────────────────────────────────────

/**
 * Fold a video title to a comparison key: NFKC, lowercase, every run of
 * non-alphanumerics to one space. Absorbs the punctuation and casing drift of
 * a title retyped by a human, and nothing else — two DIFFERENT titles never
 * fold together.
 */
export function normalizeVideoTitle(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const folded = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return folded.length > 0 ? folded : null;
}

/** One handed-off boosted YouTube post, as the matcher sees it. */
export interface HandoffCandidate {
  targetId: string;
  /** `PostTarget.youtubeTitle` — the exact title Ripple asked them to use. */
  title: string | null;
  /** `ScheduledPost.scheduledAt` — when Ripple asked them to publish. */
  scheduledAt: Date;
}

/** One video found on the boosted channel. */
export interface ChannelVideo {
  platformVideoId: string;
  /** The video's YouTube title (`InspirationVideoData.caption`). */
  caption: string | null;
  postedAt: Date;
}

/**
 * Join handed-off posts to channel videos — the whole safety argument of this
 * module lives here.
 *
 * A candidate is matched to a video ONLY when ALL of these hold:
 *
 *   1. TITLE. The video's title folds to the same key as the `youtubeTitle`
 *      Ripple sent for that post. A post with no title we can fold is never
 *      matched — the sheet carries `yt_title` (column V) for exactly this
 *      post, so an absent one means we never told anyone what to call it.
 *   2. TIME. The video was published inside
 *      [scheduledAt − 24 h, scheduledAt + 7 d].
 *   3. UNIQUENESS, BOTH WAYS. Exactly one video satisfies 1+2 for that
 *      candidate, AND that video is the sole match of exactly one candidate.
 *      Two posts asking for the same title in overlapping windows resolve to
 *      NOTHING rather than to a coin flip.
 *   4. UNCLAIMED. No `PlatformPost` on this account already holds that video.
 *
 * ⛔ WHY THIS CANNOT CREDIT A VIDEO RIPPLE NEVER SENT. The creator's own
 * uploads fail on time (they predate the handoff) or on title (Ripple did not
 * write them). Both conditions must hold at once, and a coincidence would
 * additionally have to be unique on both sides. The residual risk is a video
 * the creator genuinely published from Ripple's brief and then re-uploaded, or
 * two identical briefs a few days apart — rule 3 refuses both.
 *
 * A FALSE POSITIVE pays a creator for someone else's work and flows into
 * earnings and payouts. A FALSE NEGATIVE leaves the post exactly where it is
 * today: no view count, waiting for a staff member to paste the link. The
 * asymmetry is why every rule above is a conjunction and every tie is a
 * refusal.
 *
 * Pure — no I/O, no clock. `targetId → platformVideoId`.
 */
export function matchHandoffsToChannelVideos(
  candidates: readonly HandoffCandidate[],
  videos: readonly ChannelVideo[],
  claimedVideoIds: ReadonlySet<string>,
): Map<string, string> {
  const byTitle = new Map<string, ChannelVideo[]>();
  for (const video of videos) {
    if (claimedVideoIds.has(video.platformVideoId)) continue;
    const key = normalizeVideoTitle(video.caption);
    if (!key) continue;
    const bucket = byTitle.get(key);
    if (bucket) bucket.push(video);
    else byTitle.set(key, [video]);
  }

  // Pass 1 — each candidate's unique in-window title match, or nothing.
  const proposed = new Map<string, string>();
  for (const candidate of candidates) {
    const key = normalizeVideoTitle(candidate.title);
    if (!key) continue;
    const scheduled = candidate.scheduledAt.getTime();
    if (!Number.isFinite(scheduled)) continue;
    const hits = (byTitle.get(key) ?? []).filter((video) => {
      const posted = video.postedAt.getTime();
      if (!Number.isFinite(posted)) return false;
      return (
        posted >= scheduled - MATCH_WINDOW_BEFORE_MS &&
        posted <= scheduled + MATCH_WINDOW_AFTER_MS
      );
    });
    if (hits.length !== 1) continue;
    proposed.set(candidate.targetId, hits[0].platformVideoId);
  }

  // Pass 2 — a video claimed by more than one candidate is nobody's.
  const claimants = new Map<string, number>();
  for (const videoId of proposed.values()) {
    claimants.set(videoId, (claimants.get(videoId) ?? 0) + 1);
  }
  const matched = new Map<string, string>();
  for (const [targetId, videoId] of proposed) {
    if ((claimants.get(videoId) ?? 0) === 1) matched.set(targetId, videoId);
  }
  return matched;
}

// ─── Selection ──────────────────────────────────────────────────────────────

/**
 * ⛳ THE RAIL IS RESOLVED FROM THE POST, NOT FROM THE DEAL. A boosted campaign
 * posts EITHER way per post since 2026-08-29 (`stampPremiumRail`), so a normal
 * API-rail post can sit on a boosted deal and must never be touched here. The
 * evidence that Ripple handed a post to a human is two columns together:
 * `premiumRail = true` (the creator chose and paid for the partner rail) AND
 * `publishHandoff` non-null (it actually reached the staff Sheet).
 */
const HANDED_OFF_PREMIUM_POST = {
  premiumRail: true,
  publishHandoff: { not: null },
} as const;

interface BoostedAccount {
  id: string;
  handle: string;
}

async function collectBoostedYouTubeAccounts(): Promise<BoostedAccount[]> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      platform: "YOUTUBE",
      provider: "PARTNER",
      disconnectedAt: null,
      // ⛳ `scheduledPosts` is ConnectedAccount's PostTarget[] back-relation
      // (schema.prisma:1730) — the name says posts, the rows are targets.
      scheduledPosts: { some: { scheduledPost: HANDED_OFF_PREMIUM_POST } },
    },
    select: { id: true, username: true },
    orderBy: { id: "asc" },
    take: MAX_ACCOUNTS_PER_RUN,
  });
  return accounts
    .map((a) => ({ id: a.id, handle: (a.username ?? "").trim() }))
    .filter((a) => a.handle.length > 0);
}

// ─── Writing ────────────────────────────────────────────────────────────────

interface StoredCounts {
  id: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

/**
 * Apply one video's public counts to one `PlatformPost`, under exactly the
 * partner rail's guards: `toPositiveCount` refuses 0 (a video with hidden
 * statistics writes nothing at all) and `keepHigherCount` plus the
 * `viewCount: { lte: … }` WHERE refuse to lower a stored number.
 */
async function applyCounts(
  stored: StoredCounts,
  video: { viewCount: number; likeCount: number; commentCount: number },
): Promise<boolean> {
  const update = buildPartnerMetricsUpdate({
    stored,
    incoming: {
      views: video.viewCount,
      likes: video.likeCount,
      comments: video.commentCount,
    },
  });
  if (Object.keys(update).length === 0) return false;

  const written = await prisma.platformPost.updateMany({
    where: {
      id: stored.id,
      viewsFrozen: false,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      ...(update.viewCount !== undefined
        ? { viewCount: { lte: update.viewCount } }
        : {}),
    },
    data: update,
  });
  if (written.count !== 1) return false;
  if (update.viewCount !== undefined) {
    await appendViewSnapshot(stored.id, {
      views: update.viewCount,
      likes: update.likeCount,
      comments: update.commentCount,
    });
  }
  return true;
}

// ─── The pass ───────────────────────────────────────────────────────────────

function isQuotaStop(err: unknown): boolean {
  return (
    err instanceof YouTubeUnitBudgetExhaustedError ||
    err instanceof YouTubeQuotaExceededError
  );
}

/**
 * One pass over every boosted YouTube handle that has at least one handed-off
 * premium-rail post. Never throws for a "this handle cannot be read" condition
 * — those are logged and counted. Quota exhaustion stops the whole run (there
 * is no point re-learning it once per handle).
 */
export async function runBoostedYouTubeRefresh(): Promise<BoostedYouTubeRefreshResult> {
  const result = emptyResult("ok");
  const accounts = await collectBoostedYouTubeAccounts();
  result.accountsConsidered = accounts.length;
  if (accounts.length === 0) {
    console.log("[boosted-youtube] no boosted YouTube handles have handed-off posts.");
    return result;
  }

  for (const account of accounts) {
    try {
      const resolved = await resolveYouTubeChannelByHandle(account.handle, "bulk");
      if (resolved.status === "unavailable") {
        console.warn(
          "[boosted-youtube] GOOGLE_API_KEY is not configured — skipping the whole pass.",
        );
        return { ...result, status: "skipped-no-api-key" };
      }
      if (resolved.status !== "ok") {
        // not-found / ambiguous. Writing nothing is the correct outcome for
        // both: an admin typed a handle we cannot pin to one channel.
        console.warn(
          `[boosted-youtube] @${account.handle} resolved to ${resolved.status} — writing nothing.`,
        );
        continue;
      }

      const refresh = await fetchYouTubeCreatorVideos(
        {
          // ⛳ NOT a PublicCreator id. The client reads
          // `PublicCreatorVideo where creatorId` to carry hidden stats
          // forward; this sentinel can never collide with a real creator row,
          // so that read returns nothing and a hidden count arrives as 0 —
          // which `toPositiveCount` then refuses to write. Same outcome, no
          // cross-feature coupling.
          id: `boosted:${account.id}`,
          username: account.handle,
          ytChannelId: resolved.channel.channelId,
        },
        "bulk",
      );
      if (refresh.skipped !== null || refresh.videos.length === 0) continue;

      const videosById = new Map(
        refresh.videos.map((v) => [v.platformVideoId, v]),
      );

      // ── Rail 1: refresh what is already tracked (exact id join) ──────────
      const tracked = await prisma.platformPost.findMany({
        where: {
          connectedAccountId: account.id,
          viewsFrozen: false,
          markedIrrelevantAt: null,
          excludeFromEarnings: false,
          scheduledPostTarget: { scheduledPost: HANDED_OFF_PREMIUM_POST },
        },
        select: {
          id: true,
          platformPostId: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
          scheduledPostTargetId: true,
        },
      });
      for (const row of tracked) {
        const video = videosById.get(row.platformPostId);
        if (!video) continue;
        if (await applyCounts(row, video)) result.postsUpdated++;
      }

      // ── Rail 2: discover the video a handed-off post became ──────────────
      const trackedTargetIds = new Set(
        tracked
          .map((r) => r.scheduledPostTargetId)
          .filter((id): id is string => Boolean(id)),
      );
      const targets = await prisma.postTarget.findMany({
        where: {
          connectedAccountId: account.id,
          scheduledPost: HANDED_OFF_PREMIUM_POST,
        },
        select: {
          id: true,
          youtubeTitle: true,
          scheduledPost: { select: { scheduledAt: true, description: true } },
          platformPost: { select: { id: true } },
        },
      });
      const candidates: HandoffCandidate[] = targets
        .filter((t) => !t.platformPost && !trackedTargetIds.has(t.id))
        .map((t) => ({
          targetId: t.id,
          title: t.youtubeTitle,
          scheduledAt: t.scheduledPost.scheduledAt,
        }));
      if (candidates.length === 0) continue;

      // Every video already spoken for on this account, whatever minted it.
      const claimed = new Set(
        (
          await prisma.platformPost.findMany({
            where: { connectedAccountId: account.id },
            select: { platformPostId: true },
          })
        ).map((r) => r.platformPostId),
      );

      const matched = matchHandoffsToChannelVideos(
        candidates,
        refresh.videos.map((v) => ({
          platformVideoId: v.platformVideoId,
          caption: v.caption,
          postedAt: v.postedAt,
        })),
        claimed,
      );

      const byTargetId = new Map(targets.map((t) => [t.id, t]));
      for (const [targetId, videoId] of matched) {
        const video = videosById.get(videoId);
        const target = byTargetId.get(targetId);
        if (!video || !target) continue;
        const { platformPostRowId } = await trackPublishedPost({
          postTargetId: targetId,
          connectedAccountId: account.id,
          platform: "YOUTUBE",
          platformPostId: videoId,
          caption: target.scheduledPost.description ?? null,
          permalinkUrl: video.postUrl,
          postedAt: video.postedAt,
        });
        result.postsDiscovered++;
        // A freshly minted row starts at 0/0/0 (track-published-post's
        // contract), so this is the first real read of its counts.
        const applied = await applyCounts(
          {
            id: platformPostRowId,
            viewCount: 0,
            likeCount: 0,
            commentCount: 0,
          },
          video,
        );
        if (applied) result.postsUpdated++;
      }
    } catch (err) {
      if (isQuotaStop(err)) {
        console.warn(
          "[boosted-youtube] YouTube quota is spent — stopping this pass:",
          err instanceof Error ? err.message : String(err),
        );
        return { ...result, status: "quota-exhausted" };
      }
      result.errors++;
      console.error(
        `[boosted-youtube] @${account.handle} failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  console.log(
    `[boosted-youtube] done: ${result.postsDiscovered} discovered, ` +
      `${result.postsUpdated} updated, ${result.accountsConsidered} handles, ` +
      `${result.errors} errors.`,
  );
  return result;
}
