/**
 * Creator trend alerts — pure window aggregation + threshold evaluation.
 *
 * NO database access and NO money: inputs are the lean PlatformPost
 * projection (views/likes/comments/postedAt) plus lifetime counts; outputs
 * are `CandidateAlert`s. The worker feeds it per-creator post slices; tests
 * feed it fixtures. All windows use the exact `utcDaysAgo` UTC start-of-day
 * convention from `lib/community/dashboard/creators-health.ts`, which makes
 * same-UTC-day cron re-runs deterministic (the idempotency invariant, §5).
 */
import {
  DEFAULT_THRESHOLDS,
  RULE_CONSTANTS,
  TREND_ALERT_COOLDOWN_DAYS,
  TREND_ALERT_PERIOD,
  TREND_ALERT_SEVERITY,
  buildAlertCopy,
  type TrendThresholds,
} from "./catalog";
import type {
  CandidateAlert,
  CreatorLifetimeStats,
  CreatorTrendAggregates,
  CreatorTrendAlertType,
  TrendPostInput,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * UTC start-of-day `daysAgo` days back from `now` (today inclusive when
 * daysAgo === 0). Same convention as creators-health, parameterized on `now`
 * so the evaluator stays pure/testable.
 */
export function utcDaysAgo(daysAgo: number, now: Date = new Date()): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d;
}

/** Rounded percent change vs prior; null when prior is 0 (avoids div-by-zero). */
export function deltaPct(recent: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((recent - prior) / prior) * 100);
}

/** Whole UTC days between the start of `date`'s day and the start of today. */
function utcDayIndex(date: Date, now: Date): number {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return Math.round((utcDaysAgo(0, now).getTime() - day.getTime()) / DAY_MS);
}

/** Engagement rate per window — (likes + comments) / views, 0 when no views (R3). */
function rate(interactions: number, views: number): number {
  return views > 0 ? interactions / views : 0;
}

/** Rate as a percent rounded to 1 decimal for context/copy (3.0% → 3). */
function ratePct(r: number): number {
  return Math.round(r * 1000) / 10;
}

/**
 * Fold one creator's scanned posts (the ≥ utcDaysAgo(34) slice) plus lifetime
 * stats into the window aggregates the evaluator consumes. Single pass;
 * null counts coalesce to 0; deterministic within a UTC day.
 */
export function computeCreatorAggregates(
  creatorId: string,
  posts: readonly TrendPostInput[],
  lifetime: CreatorLifetimeStats,
  now: Date = new Date(),
): CreatorTrendAggregates {
  let recentViews = 0;
  let recentInteractions = 0;
  let recentVideos = 0;
  let priorViews = 0;
  let priorInteractions = 0;
  let priorVideos = 0;
  let views30d = 0;
  let videos30d = 0;
  let baselinePosts28d = 0;
  let bestRecentPostViews: number | null = null;
  const postDayIdx = new Set<number>();

  for (const p of posts) {
    const d = utcDayIndex(p.postedAt, now);
    if (d < 0 || d > 34) continue; // future clock skew / outside every window
    const views = p.viewCount ?? 0;
    const interactions = (p.likeCount ?? 0) + (p.commentCount ?? 0);

    postDayIdx.add(d);
    if (d <= 6) {
      recentViews += views;
      recentInteractions += interactions;
      recentVideos += 1;
    } else if (d <= 13) {
      priorViews += views;
      priorInteractions += interactions;
      priorVideos += 1;
    }
    if (d <= 29) {
      views30d += views;
      videos30d += 1;
    }
    if (d >= 7) {
      baselinePosts28d += 1; // the 4 full weeks before the recent window
    }
    if (d <= 2 && (bestRecentPostViews === null || views > bestRecentPostViews)) {
      bestRecentPostViews = views; // breakout candidate (≤ 3 calendar days old)
    }
  }

  // Current posting streak in consecutive UTC days. The 05:30 UTC cron runs
  // before most of the day's posting, so a missing TODAY doesn't break the
  // streak — counting may start at yesterday instead (early-cron grace).
  let streakDays = 0;
  let cursor = postDayIdx.has(0) ? 0 : 1;
  while (postDayIdx.has(cursor)) {
    streakDays += 1;
    cursor += 1;
  }

  return {
    creatorId,
    recentViews,
    recentInteractions,
    recentVideos,
    priorViews,
    priorInteractions,
    priorVideos,
    views30d,
    videos30d,
    baselinePosts28d,
    streakDays,
    bestRecentPostViews,
    lifetimeVideos: lifetime.lifetimeVideos,
    lastPostedAt: lifetime.lastPostedAt,
  };
}

/** Assemble a candidate with catalog severity/period/cooldown + copy. */
function candidate(
  type: CreatorTrendAlertType,
  creatorId: string,
  context: Record<string, number | string | null>,
): CandidateAlert {
  const { title, message } = buildAlertCopy(type, context);
  return {
    creatorId,
    alertType: type,
    severity: TREND_ALERT_SEVERITY[type],
    period: TREND_ALERT_PERIOD[type],
    title,
    message,
    context,
    cooldownDays: TREND_ALERT_COOLDOWN_DAYS[type],
  };
}

/**
 * The pure threshold evaluator — applies the full §3 catalog to one
 * creator's aggregates and returns every alert that fires. Conditions and
 * noise guards are spelled per the spec table; comparisons are strict where
 * the boundary cases say "no" (e.g. ratio exactly 0.6 does not fire).
 */
export function evaluateCreatorTrends(
  agg: CreatorTrendAggregates,
  thresholds: TrendThresholds = DEFAULT_THRESHOLDS,
  now: Date = new Date(),
): CandidateAlert[] {
  const out: CandidateAlert[] = [];
  const t = thresholds;

  const currentRate = rate(agg.recentInteractions, agg.recentViews);
  const priorRate = rate(agg.priorInteractions, agg.priorViews);

  // 1 · MOMENTUM_DECLINE — recent/prior views < 0.6 on a ≥100-view baseline.
  if (
    agg.priorViews >= t.momentumDecline.minPriorViews &&
    agg.recentVideos >= 1 &&
    agg.recentViews / agg.priorViews < t.momentumDecline.declineThreshold / 100
  ) {
    out.push(
      candidate("MOMENTUM_DECLINE", agg.creatorId, {
        recentViews: agg.recentViews,
        priorViews: agg.priorViews,
        deltaPct: deltaPct(agg.recentViews, agg.priorViews),
      }),
    );
  }

  // 6 · MOMENTUM_SURGE — recent/prior views ≥ 2.0 on a ≥50-view baseline.
  if (
    agg.priorViews >= t.momentumSurge.minPriorViews &&
    agg.recentVideos >= 1 &&
    agg.recentViews / agg.priorViews >= t.momentumSurge.surgeThreshold / 100
  ) {
    out.push(
      candidate("MOMENTUM_SURGE", agg.creatorId, {
        recentViews: agg.recentViews,
        priorViews: agg.priorViews,
        deltaPct: deltaPct(agg.recentViews, agg.priorViews),
      }),
    );
  }

  // 2 · ENGAGEMENT_DECLINE — rate halved, current ≥ 0.5%, prior sample ≥ 500 views.
  if (
    currentRate >= t.engagementDecline.minEngagementRate / 100 &&
    priorRate > 0 &&
    agg.priorViews >= t.engagementDecline.minSampleViews &&
    currentRate / priorRate < RULE_CONSTANTS.engagementDeclineRatio
  ) {
    out.push(
      candidate("ENGAGEMENT_DECLINE", agg.creatorId, {
        currentRatePct: ratePct(currentRate),
        priorRatePct: ratePct(priorRate),
        deltaPct: deltaPct(currentRate, priorRate),
      }),
    );
  }

  // 8 · ENGAGEMENT_SURGE — ≥1.5× prior on a ≥1% baseline, current ≥ 1.5%,
  // recent sample ≥ 200 views.
  if (
    priorRate >= t.engagementSurge.minPriorRate / 100 &&
    agg.recentViews >= t.engagementSurge.minSampleViews &&
    currentRate >= priorRate * t.engagementSurge.surgeMultiplier &&
    currentRate >= RULE_CONSTANTS.engagementSurgeMinCurrentRate
  ) {
    out.push(
      candidate("ENGAGEMENT_SURGE", agg.creatorId, {
        currentRatePct: ratePct(currentRate),
        priorRatePct: ratePct(priorRate),
        deltaPct: deltaPct(currentRate, priorRate),
      }),
    );
  }

  // 3 · CADENCE_COLLAPSE — prior ≥ 2 posts/week collapsing >2.5×; a full stop
  // (recent 0) fires when the prior guard passes (∞-ratio rule).
  {
    const priorPerDay = agg.priorVideos / 7;
    const recentPerDay = agg.recentVideos / 7;
    const collapsed =
      recentPerDay === 0
        ? true
        : priorPerDay / recentPerDay > t.cadenceCollapse.minDropMultiplier;
    if (
      agg.lifetimeVideos >= RULE_CONSTANTS.cadenceCollapseMinLifetimePosts &&
      priorPerDay >= t.cadenceCollapse.minPriorCadence &&
      recentPerDay <= RULE_CONSTANTS.cadenceCollapseMaxRecentPerDay &&
      collapsed
    ) {
      out.push(
        candidate("CADENCE_COLLAPSE", agg.creatorId, {
          priorPosts: agg.priorVideos,
          recentPosts: agg.recentVideos,
        }),
      );
    }
  }

  // 4 · GOING_DORMANT — no post in the 30d activity window, ≥5 lifetime videos.
  if (
    agg.lifetimeVideos >= t.goingDormant.minLifetimeVideos &&
    (agg.lastPostedAt === null ||
      agg.lastPostedAt < utcDaysAgo(t.goingDormant.activeWindowDays, now))
  ) {
    out.push(
      candidate("GOING_DORMANT", agg.creatorId, {
        daysSinceLast: agg.lastPostedAt
          ? utcDayIndex(agg.lastPostedAt, now)
          : null,
        lifetimeVideos: agg.lifetimeVideos,
      }),
    );
  }

  // 5 · AVG_VIEWS_DECLINE — recent avg/post < 0.65 of a ≥500 prior avg.
  if (agg.recentVideos >= 1 && agg.priorVideos >= 1) {
    const priorAvg = agg.priorViews / agg.priorVideos;
    const currentAvg = agg.recentViews / agg.recentVideos;
    if (
      priorAvg >= t.avgViewsDecline.minPriorAvgViews &&
      currentAvg / priorAvg < t.avgViewsDecline.declineThreshold / 100
    ) {
      out.push(
        candidate("AVG_VIEWS_DECLINE", agg.creatorId, {
          currentAvgViews: Math.round(currentAvg),
          priorAvgViews: Math.round(priorAvg),
          deltaPct: deltaPct(currentAvg, priorAvg),
        }),
      );
    }
  }

  // 7 · BREAKOUT_POST — a ≤3-day-old post at ≥3× the 30d average (avg ≥ 100,
  // ≥5 lifetime videos).
  if (
    agg.lifetimeVideos >= 5 &&
    agg.videos30d > 0 &&
    agg.bestRecentPostViews !== null
  ) {
    const avg30d = agg.views30d / agg.videos30d;
    if (
      avg30d >= t.breakoutPost.minCreatorAvg &&
      agg.bestRecentPostViews >= avg30d * t.breakoutPost.breakoutMultiplier
    ) {
      out.push(
        candidate("BREAKOUT_POST", agg.creatorId, {
          postViews: agg.bestRecentPostViews,
          priorAvgViews: Math.round(avg30d),
          multiplier:
            Math.round((agg.bestRecentPostViews / avg30d) * 100) / 100,
        }),
      );
    }
  }

  // 9 · CONSISTENCY_MILESTONE — 7 consecutive posting days on a ≥2/week
  // 4-week baseline (the baseline check IS the first-time-poster guard).
  // The 14-day alt rule is deferred (R15).
  {
    const baselineWeekly = agg.baselinePosts28d / 4;
    if (
      agg.streakDays >= t.consistencyStreak.consecutiveDays &&
      baselineWeekly >= t.consistencyStreak.minBaselineWeekly
    ) {
      out.push(
        candidate("CONSISTENCY_MILESTONE", agg.creatorId, {
          streakDays: agg.streakDays,
          baselineWeekly,
        }),
      );
    }
  }

  return out;
}
