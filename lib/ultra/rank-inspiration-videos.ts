/**
 * Pure ranking for Ultra daily script-drop — picks the hottest brand-inspiration
 * videos by engagement velocity × recency decay (lib/inspiration/trends.ts).
 *
 * No Prisma / I/O — unit-testable in isolation.
 */
import { trendScore } from "@/lib/inspiration/trends";

export interface RankableInspirationVideo {
  readonly id: string;
  readonly caption: string | null;
  readonly transcript: string | null;
  readonly viewCount: number;
  readonly postedAt: Date;
}

/** True when the video has a non-empty transcript or caption to script from. */
export function hasScriptContent(video: RankableInspirationVideo): boolean {
  if (typeof video.transcript === "string" && video.transcript.trim().length > 0) {
    return true;
  }
  if (typeof video.caption === "string" && video.caption.trim().length > 0) {
    return true;
  }
  return false;
}

/** Resolve the shooting script text from transcript, falling back to caption. */
export function scriptTextFromVideo(video: RankableInspirationVideo): string | null {
  if (typeof video.transcript === "string" && video.transcript.trim().length > 0) {
    return video.transcript.trim();
  }
  if (typeof video.caption === "string" && video.caption.trim().length > 0) {
    return video.caption.trim();
  }
  return null;
}

/** Caption for the post description field (may equal the script when no caption). */
export function captionTextFromVideo(video: RankableInspirationVideo): string {
  if (typeof video.caption === "string" && video.caption.trim().length > 0) {
    return video.caption.trim();
  }
  const script = scriptTextFromVideo(video);
  return script ?? "";
}

/**
 * Rank inspiration videos by trendScore, excluding already-used ids and videos
 * with no transcript or caption. Returns at most `limit` candidates.
 *
 * Generic over `T extends RankableInspirationVideo` so callers can pass a
 * richer row (e.g. carrying `referenceVideoType` / `trendingFormatId`
 * provenance — see lib/ultra/script-drop.ts's `InspirationVideoRow`) and get
 * that exact shape back instead of casting.
 */
export function rankInspirationVideos<T extends RankableInspirationVideo>(
  videos: readonly T[],
  excludeIds: ReadonlySet<string>,
  limit: number,
  now: Date = new Date(),
): T[] {
  if (limit <= 0) return [];
  const scored = videos
    .filter((v) => !excludeIds.has(v.id) && hasScriptContent(v))
    .map((v) => ({
      video: v,
      score: trendScore(Math.max(0, v.viewCount), v.postedAt, now),
    }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.video.postedAt.getTime() !== b.video.postedAt.getTime()) {
      return b.video.postedAt.getTime() - a.video.postedAt.getTime();
    }
    return a.video.id < b.video.id ? -1 : a.video.id > b.video.id ? 1 : 0;
  });
  return scored.slice(0, limit).map((s) => s.video);
}

/**
 * Ultra P1 — durable viral pool: pick videos from a PRIORITY-ORDERED list of
 * candidate tiers (e.g. [campaign-linked, brand-fallback, niche-viral-pool]),
 * cascading to the next tier only when the current tier can't fill the
 * remaining deficit after exclusion. This preserves "keep the current order,
 * append one tier" from the architecture plan (tier priority beats a
 * cross-tier trendScore merge) while every tier is still internally ranked
 * by trendScore via `rankInspirationVideos`.
 *
 * A video picked from an earlier tier is excluded from later tiers (in case
 * the same underlying video id appears in more than one tier's raw list,
 * e.g. a brand-fallback sibling campaign happens to link the same creator).
 *
 * Pure / no I/O — unit-testable without Prisma.
 */
export function selectFromTieredPools<T extends RankableInspirationVideo>(
  tiers: ReadonlyArray<readonly T[]>,
  excludeIds: ReadonlySet<string>,
  limit: number,
  now: Date = new Date(),
): T[] {
  if (limit <= 0) return [];
  const picks: T[] = [];
  const chosenIds = new Set<string>();
  for (const tier of tiers) {
    if (picks.length >= limit) break;
    const remaining = limit - picks.length;
    const combinedExclude =
      chosenIds.size === 0 ? excludeIds : new Set([...excludeIds, ...chosenIds]);
    const tierPicks = rankInspirationVideos(tier, combinedExclude, remaining, now);
    for (const v of tierPicks) {
      picks.push(v);
      chosenIds.add(v.id);
    }
  }
  return picks;
}
