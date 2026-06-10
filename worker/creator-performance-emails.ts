/**
 * Weekly creator performance check-in emails (cron 06:15 UTC — registered in
 * worker/index.ts with the safeWithCronLock + heartbeat pattern, after the
 * 05:30 trend evaluation).
 *
 * Scans ALL creators with at least one connected account (role CREATOR, no
 * org scoping) using the community-style lens: posts across all their
 * accounts, no campaign filter, marked-irrelevant kept. Reuses the PURE
 * trend evaluator (lib/alerts/creator-trends) in BOTH directions: decline
 * types get the coaching tone, win types (MOMENTUM_SURGE, ENGAGEMENT_SURGE,
 * BREAKOUT_POST, CONSISTENCY_MILESTONE) get the celebration tone, and a
 * mixed week sends ONE email leading with the wins. When at least one type
 * fired, the creator gets ONE motivational email per calendar week via the
 * outbox messageKey `creator-performance:{userId}:{ISO week}`.
 *
 * Video card: win weeks show the surging/breakout post (the breakout post
 * by id when BREAKOUT_POST fired, otherwise the top recent-window post);
 * decline-only weeks keep the creator's latest post.
 *
 * Opt-out: `User.emailOnPerformance` (Settings toggle) is honored BEFORE any
 * evaluation work; suppressed/bounced recipients are additionally blocked by
 * the outbox itself.
 *
 * Fail-soft per creator and per batch: one bad creator or one failed batch
 * scan never blocks the rest; errors are counted, logged, and batch failures
 * are filed as SystemAlerts under cron/creator-performance-emails.
 *
 * Money-free by construction: the scan selects views/likes/comments/postedAt
 * only; the video-card lookup adds caption/mediaUrl/platform, never pay data.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { enqueueEmail } from "@/lib/email/outbox";
import {
  buildCreatorPerformanceEmail,
  isPerformanceDeclineType,
  isPerformanceWinType,
  isoWeekLabel,
  type PerformanceDecline,
  type PerformanceWin,
} from "@/lib/email/creator-performance";
import {
  computeCreatorAggregates,
  evaluateCreatorTrends,
  utcDaysAgo,
} from "@/lib/alerts/creator-trends/evaluate";
import type {
  CandidateAlert,
  TrendPostInput,
} from "@/lib/alerts/creator-trends/types";

/** Same scan horizon as the trend cron — deepest window is utcDaysAgo(34). */
const SCAN_DAYS_AGO = 34;

/** Creators per batched post-scan, bounding each query's id list. */
const CREATOR_BATCH_SIZE = 200;

export interface PerformanceEmailRunSummary {
  creators: number;
  emailed: number;
  /** Outbox already had this week's messageKey (same-week re-run). */
  deduped: number;
  /** Skipped before evaluation: opted out or no email address. */
  optedOut: number;
  errors: number;
}

interface CreatorRow {
  id: string;
  email: string | null;
  name: string | null;
  emailOnPerformance: boolean;
}

interface PostCard {
  caption: string | null;
  thumbnailUrl: string | null;
  platform: string;
  viewCount: number;
}

const POST_CARD_SELECT = {
  caption: true,
  mediaUrl: true,
  platform: true,
  viewCount: true,
} as const;

function toPostCard(
  post: {
    caption: string | null;
    mediaUrl: string | null;
    platform: string;
    viewCount: number;
  } | null,
): PostCard | null {
  if (!post) return null;
  return {
    caption: post.caption,
    thumbnailUrl: post.mediaUrl,
    platform: post.platform,
    viewCount: post.viewCount,
  };
}

/** Latest-post lookup for the email's video card. Fail-soft to null. */
async function loadLatestPostCard(creatorId: string): Promise<PostCard | null> {
  const post = await prisma.platformPost.findFirst({
    where: { connectedAccount: { userId: creatorId, disconnectedAt: null } },
    orderBy: { postedAt: "desc" },
    select: POST_CARD_SELECT,
  });
  return toPostCard(post);
}

/** By-id lookup for the win weeks' surging/breakout post card. */
async function loadPostCardById(postId: string): Promise<PostCard | null> {
  const post = await prisma.platformPost.findFirst({
    where: { id: postId },
    select: POST_CARD_SELECT,
  });
  return toPostCard(post);
}

/**
 * Pick the post id whose card headlines a WIN week:
 *  - BREAKOUT_POST fired: the breakout post itself (highest `postViews` when
 *    several broke out at once) — the win IS that post,
 *  - otherwise (surge/streak wins): the top recent-window post by views,
 * Pure (exported for tests). Null when no recent post exists; the caller
 * falls back to the latest-post card.
 */
export function pickWinPostId(
  winCandidates: ReadonlyArray<Pick<CandidateAlert, "alertType" | "context">>,
  posts: readonly TrendPostInput[],
  now: Date,
): string | null {
  const breakouts = winCandidates.filter(
    (c) => c.alertType === "BREAKOUT_POST",
  );
  if (breakouts.length > 0) {
    const best = breakouts.reduce((a, b) =>
      Number(b.context.postViews ?? 0) > Number(a.context.postViews ?? 0)
        ? b
        : a,
    );
    if (typeof best.context.postId === "string") return best.context.postId;
  }
  const recentCutoff = utcDaysAgo(6, now);
  let top: TrendPostInput | null = null;
  for (const p of posts) {
    if (p.postedAt < recentCutoff) continue;
    if (!top || (p.viewCount ?? 0) > (top.viewCount ?? 0)) top = p;
  }
  return top?.postId ?? null;
}

/**
 * Evaluate + email one batch of creators. Returns per-batch counters.
 * Throws only on batch-level query failure (caller records + continues).
 */
async function processBatch(
  batch: CreatorRow[],
  weekLabel: string,
  now: Date,
): Promise<Omit<PerformanceEmailRunSummary, "creators">> {
  const counters = { emailed: 0, deduped: 0, optedOut: 0, errors: 0 };
  const sendable = batch.filter((c) => c.emailOnPerformance && c.email);
  counters.optedOut += batch.length - sendable.length;
  if (sendable.length === 0) return counters;

  const sendableIds = sendable.map((c) => c.id);

  // Account universe (community-style lens: every active account, no
  // campaign scoping) — also the lifetime-groupBy id → creator map.
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: { in: sendableIds }, disconnectedAt: null },
    select: { id: true, userId: true },
  });
  const creatorByAccount = new Map(accounts.map((a) => [a.id, a.userId]));

  // ONE windowed scan per batch. Lean, MONEY-FREE select; marked-irrelevant
  // posts are KEPT (this is the creator's own all-content lens).
  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: { in: sendableIds }, disconnectedAt: null },
      postedAt: { gte: utcDaysAgo(SCAN_DAYS_AGO, now) },
    },
    select: {
      id: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      connectedAccount: { select: { userId: true } },
    },
  });

  // Lifetime stats (date-unbounded) for the dormancy/cadence guards.
  const lifetimeRows = await prisma.platformPost.groupBy({
    by: ["connectedAccountId"],
    where: { connectedAccountId: { in: accounts.map((a) => a.id) } },
    _count: { _all: true },
    _max: { postedAt: true },
  });
  const lifetimeByCreator = new Map<
    string,
    { lifetimeVideos: number; lastPostedAt: Date | null }
  >();
  for (const row of lifetimeRows) {
    const creatorId = creatorByAccount.get(row.connectedAccountId);
    if (!creatorId) continue;
    const acc = lifetimeByCreator.get(creatorId) ?? {
      lifetimeVideos: 0,
      lastPostedAt: null,
    };
    acc.lifetimeVideos += row._count._all;
    const last = row._max.postedAt;
    if (last && (!acc.lastPostedAt || last > acc.lastPostedAt)) {
      acc.lastPostedAt = last;
    }
    lifetimeByCreator.set(creatorId, acc);
  }

  const postsByCreator = new Map<string, TrendPostInput[]>();
  for (const p of posts) {
    const creatorId = p.connectedAccount.userId;
    const list = postsByCreator.get(creatorId) ?? [];
    list.push({
      postId: p.id,
      viewCount: p.viewCount,
      likeCount: p.likeCount,
      commentCount: p.commentCount,
      postedAt: p.postedAt,
    });
    postsByCreator.set(creatorId, list);
  }

  // Per-creator: evaluate, split into wins + declines, email. Fail-soft per
  // creator. ONE email per week regardless of mix (wins lead in the body).
  for (const creator of sendable) {
    try {
      const creatorPosts = postsByCreator.get(creator.id) ?? [];
      const agg = computeCreatorAggregates(
        creator.id,
        creatorPosts,
        lifetimeByCreator.get(creator.id) ?? {
          lifetimeVideos: 0,
          lastPostedAt: null,
        },
        now,
      );
      const candidates = evaluateCreatorTrends(agg, undefined, now);
      const declines: PerformanceDecline[] = candidates
        .map((c) => c.alertType)
        .filter(isPerformanceDeclineType)
        .map((alertType) => ({ alertType }));
      const winCandidates = candidates.filter((c) =>
        isPerformanceWinType(c.alertType),
      );
      const wins: PerformanceWin[] = winCandidates
        .map((c) => c.alertType)
        .filter(isPerformanceWinType)
        .map((alertType) => ({ alertType }));
      if (wins.length === 0 && declines.length === 0) continue;

      // Win weeks headline the surging/breakout post; decline-only weeks
      // keep the latest post.
      const winPostId =
        wins.length > 0 ? pickWinPostId(winCandidates, creatorPosts, now) : null;
      const videoCard = winPostId
        ? await loadPostCardById(winPostId)
        : await loadLatestPostCard(creator.id);
      const { subject, html } = buildCreatorPerformanceEmail({
        creatorName: creator.name,
        wins,
        declines,
        stats: {
          recentViews: agg.recentViews,
          priorViews: agg.priorViews,
          recentVideos: agg.recentVideos,
          priorVideos: agg.priorVideos,
        },
        videoCard,
      });

      const result = await enqueueEmail({
        messageKey: `creator-performance:${creator.id}:${weekLabel}`,
        to: creator.email as string,
        subject,
        html,
      });
      if (result.deduped) counters.deduped += 1;
      else counters.emailed += 1;
    } catch (err) {
      counters.errors += 1;
      console.error(
        `[creator-performance-emails] creator ${creator.id} failed:`,
        err,
      );
    }
  }

  return counters;
}

/**
 * Run the weekly performance check-in sweep over every CREATOR with at least
 * one active connected account. Idempotent within an ISO week per creator
 * (outbox messageKey); fail-soft at the batch and creator level.
 */
export async function runCreatorPerformanceEmails(
  now: Date = new Date(),
): Promise<PerformanceEmailRunSummary> {
  const creators: CreatorRow[] = await prisma.user.findMany({
    where: {
      role: "CREATOR",
      connectedAccounts: { some: { disconnectedAt: null } },
    },
    select: { id: true, email: true, name: true, emailOnPerformance: true },
  });

  const weekLabel = isoWeekLabel(now);
  const summary: PerformanceEmailRunSummary = {
    creators: creators.length,
    emailed: 0,
    deduped: 0,
    optedOut: 0,
    errors: 0,
  };

  for (let i = 0; i < creators.length; i += CREATOR_BATCH_SIZE) {
    const batch = creators.slice(i, i + CREATOR_BATCH_SIZE);
    try {
      const r = await processBatch(batch, weekLabel, now);
      summary.emailed += r.emailed;
      summary.deduped += r.deduped;
      summary.optedOut += r.optedOut;
      summary.errors += r.errors;
    } catch (err) {
      summary.errors += 1;
      console.error(
        `[creator-performance-emails] batch starting at ${i} failed:`,
        err,
      );
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CREATOR_PERFORMANCE_EMAILS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Performance email batch failed (offset ${i}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  console.log(
    `[creator-performance-emails] week=${weekLabel} creators=${summary.creators} emailed=${summary.emailed} deduped=${summary.deduped} optedOut=${summary.optedOut} errors=${summary.errors}`,
  );
  return summary;
}
