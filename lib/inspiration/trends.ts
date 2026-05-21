/**
 * Trend detection — layer 4 of the LightReel-style pipeline.
 *
 * Pure math for engagement velocity, trendScore, and rising / played-out
 * classification, plus the DB-backed format ranking per niche. Velocity =
 * views per hour since posting; trendScore decays that with recency so a
 * week-old viral video doesn't out-rank a fresh fast-mover.
 *
 * All exported math functions are pure (no I/O) so they're trivially unit
 * tested. `rankFormatsForNiche` is the only one that touches the DB.
 */
import { prisma } from "@/lib/prisma";

// ─── Constants ──────────────────────────────────────────────────────────────

/** A video younger than this (hours) is "too new" — velocity is noisy. */
const MIN_AGE_HOURS = 1;
/** Recency half-life: trendScore halves every N hours of age. */
const RECENCY_HALF_LIFE_HOURS = 72;
/** Minimum samples needed to call a trend rising / played-out vs flat. */
const MIN_SAMPLES_FOR_DIRECTION = 2;
/** Velocity must change by more than this ratio to count as rising/falling. */
const DIRECTION_THRESHOLD = 0.15;

export type TrendDirection = "rising" | "played-out" | "steady";

export interface MetricSample {
  viewCount: number;
  capturedAt: Date;
}

export interface TrendStats {
  velocity: number; // views per hour
  trendScore: number; // velocity weighted by recency decay
  direction: TrendDirection;
  ageHours: number;
}

// ─── Pure math ──────────────────────────────────────────────────────────────

/** Whole hours between two instants, clamped to >= MIN_AGE_HOURS. */
export function hoursSince(postedAt: Date, now: Date = new Date()): number {
  const ms = now.getTime() - postedAt.getTime();
  const hours = ms / (1000 * 60 * 60);
  return Math.max(MIN_AGE_HOURS, hours);
}

/**
 * Engagement velocity = views ÷ hours since posted. A 100k-view video posted
 * 10h ago (10k/h) is hotter than a 1M-view video posted 6 months ago (~230/h).
 */
export function engagementVelocity(
  viewCount: number,
  postedAt: Date,
  now: Date = new Date(),
): number {
  const views = Math.max(0, viewCount);
  return views / hoursSince(postedAt, now);
}

/**
 * Exponential recency decay in [0, 1] — 1.0 at age 0, 0.5 at one half-life.
 */
export function recencyDecay(
  postedAt: Date,
  now: Date = new Date(),
  halfLifeHours: number = RECENCY_HALF_LIFE_HOURS,
): number {
  const age = hoursSince(postedAt, now);
  return Math.pow(0.5, age / halfLifeHours);
}

/**
 * trendScore = velocity × recencyDecay. The headline ranking number for the
 * "Trending Now" feed and format ranking.
 */
export function trendScore(
  viewCount: number,
  postedAt: Date,
  now: Date = new Date(),
): number {
  return engagementVelocity(viewCount, postedAt, now) * recencyDecay(postedAt, now);
}

/**
 * Classify a video's trajectory from its metric timeseries. Compares the
 * average velocity of the most recent sample-interval against the earliest.
 *
 * "rising"      — recent velocity is meaningfully higher than early velocity.
 * "played-out"  — recent velocity is meaningfully lower (engagement cooling).
 * "steady"      — within the threshold band, or not enough samples.
 */
export function trendDirection(
  postedAt: Date,
  samples: ReadonlyArray<MetricSample>,
): TrendDirection {
  if (samples.length < MIN_SAMPLES_FOR_DIRECTION) return "steady";

  // Sort ascending by capture time (defensive — callers may pass any order).
  const sorted = [...samples].sort(
    (a, b) => a.capturedAt.getTime() - b.capturedAt.getTime(),
  );

  // Velocity of the *interval* between consecutive samples: delta views over
  // delta hours. This is the instantaneous rate, not the lifetime average —
  // a video can have a high lifetime velocity while cooling right now.
  const intervalVelocities: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const deltaViews = Math.max(0, cur.viewCount - prev.viewCount);
    const deltaHours = Math.max(
      MIN_AGE_HOURS / 4,
      (cur.capturedAt.getTime() - prev.capturedAt.getTime()) / (1000 * 60 * 60),
    );
    intervalVelocities.push(deltaViews / deltaHours);
  }

  if (intervalVelocities.length < 1) return "steady";

  const first = intervalVelocities[0];
  const last = intervalVelocities[intervalVelocities.length - 1];

  // First interval had zero growth — any later growth is "rising".
  if (first <= 0) return last > 0 ? "rising" : "steady";

  const ratio = (last - first) / first;
  if (ratio > DIRECTION_THRESHOLD) return "rising";
  if (ratio < -DIRECTION_THRESHOLD) return "played-out";
  return "steady";
}

/** Bundle the full trend picture for one video. */
export function computeTrendStats(
  viewCount: number,
  postedAt: Date,
  samples: ReadonlyArray<MetricSample>,
  now: Date = new Date(),
): TrendStats {
  return {
    velocity: engagementVelocity(viewCount, postedAt, now),
    trendScore: trendScore(viewCount, postedAt, now),
    direction: trendDirection(postedAt, samples),
    ageHours: hoursSince(postedAt, now),
  };
}

// ─── Format ranking (DB-backed) ─────────────────────────────────────────────

export interface FormatRanking {
  format: string;
  videoCount: number;
  meanTrendScore: number;
  /** Direction of the format overall — derived from its top video's trend. */
  topVideoDirection: TrendDirection;
}

/**
 * Rank the enriched `format` labels within a niche by mean trendScore.
 *
 * Considers videos posted within `lookbackDays` so a format that trended
 * months ago doesn't dominate. Formats with fewer than `minVideos` samples
 * are dropped — one fluke video is not a trend.
 */
export async function rankFormatsForNiche(
  nicheId: string,
  options: { lookbackDays?: number; minVideos?: number; now?: Date } = {},
): Promise<FormatRanking[]> {
  const lookbackDays = options.lookbackDays ?? 30;
  const minVideos = options.minVideos ?? 2;
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);

  const videos = await prisma.trendVideo.findMany({
    where: {
      nicheId,
      format: { not: null },
      postedAt: { gte: since },
    },
    select: { format: true, viewCount: true, postedAt: true },
  });

  // Group by format label, accumulating trendScores.
  const groups = new Map<string, number[]>();
  for (const v of videos) {
    if (!v.format) continue;
    const score = trendScore(v.viewCount, v.postedAt, now);
    const bucket = groups.get(v.format) ?? [];
    bucket.push(score);
    groups.set(v.format, bucket);
  }

  const rankings: FormatRanking[] = [];
  for (const [format, scores] of groups) {
    if (scores.length < minVideos) continue;
    const mean = scores.reduce((s, x) => s + x, 0) / scores.length;
    const peak = Math.max(...scores);
    rankings.push({
      format,
      videoCount: scores.length,
      meanTrendScore: mean,
      // A format is "rising" if its hottest video is well above its mean.
      topVideoDirection:
        peak > mean * 1.5 ? "rising" : peak < mean * 0.9 ? "played-out" : "steady",
    });
  }

  return rankings.sort((a, b) => b.meanTrendScore - a.meanTrendScore);
}
