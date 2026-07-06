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
 */
export function rankInspirationVideos(
  videos: readonly RankableInspirationVideo[],
  excludeIds: ReadonlySet<string>,
  limit: number,
  now: Date = new Date(),
): RankableInspirationVideo[] {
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
