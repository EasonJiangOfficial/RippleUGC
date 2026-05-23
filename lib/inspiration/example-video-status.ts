/**
 * Pure helpers for the admin Trending Formats live-status experience.
 *
 * Two responsibilities:
 *  1. Detect status transitions across consecutive poll snapshots so the UI
 *     can fire success/failure toasts exactly once per transition.
 *  2. Format a human-readable identifier ("host shortcode") for each video
 *     so toasts can identify WHICH video transitioned.
 *
 * These functions are deliberately framework-free (no React, no DOM) so the
 * polling hook can stay thin and the transition logic can be unit-tested in
 * the Node Vitest environment.
 */

export type ExampleVideoFetchStatus = "PENDING" | "OK" | "FAILED" | string;

export interface ExampleVideoStatusSnapshot {
  readonly id: string;
  readonly postUrl: string;
  readonly fetchStatus: ExampleVideoFetchStatus;
  readonly fetchError: string | null;
  readonly updatedAt: string;
}

export interface VideoTransition {
  readonly id: string;
  readonly label: string;
  readonly fetchError: string | null;
}

export interface DetectedTransitions {
  readonly successes: readonly VideoTransition[];
  readonly failures: readonly VideoTransition[];
}

const TERMINAL_STATUSES: ReadonlySet<ExampleVideoFetchStatus> = new Set([
  "OK",
  "FAILED",
]);

export function isTerminalStatus(status: ExampleVideoFetchStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** True when at least one video is still PENDING (worth polling for). */
export function hasAnyPending(
  videos: readonly ExampleVideoStatusSnapshot[],
): boolean {
  return videos.some((v) => !isTerminalStatus(v.fetchStatus));
}

/**
 * Derive a short, recognisable label for a video URL — used inside toasts.
 *
 * Examples:
 *   https://www.tiktok.com/@user/video/1234567890       -> "tiktok.com 1234567890"
 *   https://vm.tiktok.com/ZMabc/                        -> "vm.tiktok.com ZMabc"
 *   https://www.instagram.com/reel/ABC123/              -> "instagram.com ABC123"
 *   https://youtu.be/xyz                                -> "youtu.be xyz"
 *   https://youtube.com/shorts/xyz                      -> "youtube.com xyz"
 *   "not a url"                                         -> "video"
 *
 * Falls back gracefully on unparseable URLs (we never want to throw inside a
 * toast pipeline).
 */
export function videoLabel(postUrl: string): string {
  if (!postUrl || typeof postUrl !== "string") return "video";

  let url: URL;
  try {
    url = new URL(postUrl.trim());
  } catch {
    return "video";
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, ""); // strip trailing slashes

  // TikTok long form: /@user/video/<id>
  const ttVideo = path.match(/\/video\/(\d+)/);
  if (ttVideo) return `${host} ${ttVideo[1]}`;

  // Instagram reel/p/tv: /<kind>/<shortcode>
  const ig = path.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
  if (ig) return `${host} ${ig[2]}`;

  // YouTube shorts: /shorts/<id>
  const ytShorts = path.match(/\/shorts\/([\w-]+)/);
  if (ytShorts) return `${host} ${ytShorts[1]}`;

  // YouTube watch?v=<id>
  const ytWatch = url.searchParams.get("v");
  if (ytWatch) return `${host} ${ytWatch}`;

  // youtu.be/<id> or short links (vm.tiktok.com/<id>) -- take last path segment.
  const lastSegment = path.split("/").filter(Boolean).pop();
  if (lastSegment) return `${host} ${lastSegment}`;

  return host || "video";
}

/**
 * Compare two snapshots of an example-video list and return transitions that
 * should fire a toast.
 *
 * Rules:
 *  - A video appears in `successes` when its NEXT status is "OK" and either:
 *      (a) we have no prior record (first time we see it terminal), or
 *      (b) prior status was non-terminal (typically PENDING).
 *  - Same logic for `failures` with status "FAILED".
 *  - Videos already in `seenTerminalIds` are skipped (de-dupe across renders).
 *  - A video that stays PENDING, or stays in the same terminal status, is a
 *    no-op (no toast).
 *
 * The caller is responsible for adding emitted ids to its `seenTerminalIds`
 * after firing toasts so they never fire twice (e.g. when polling races a
 * manual refetch and yields the same updatedAt twice).
 */
export function detectTransitions(
  prev: readonly ExampleVideoStatusSnapshot[],
  next: readonly ExampleVideoStatusSnapshot[],
  seenTerminalIds: ReadonlySet<string>,
): DetectedTransitions {
  const prevById = new Map(prev.map((v) => [v.id, v]));
  const successes: VideoTransition[] = [];
  const failures: VideoTransition[] = [];

  for (const v of next) {
    if (!isTerminalStatus(v.fetchStatus)) continue;
    if (seenTerminalIds.has(v.id)) continue;

    const before = prevById.get(v.id);

    // If we observed the SAME terminal status with the SAME updatedAt before,
    // it's not a transition -- just a re-render of the same row.
    if (
      before &&
      isTerminalStatus(before.fetchStatus) &&
      before.fetchStatus === v.fetchStatus &&
      before.updatedAt === v.updatedAt
    ) {
      continue;
    }

    // Fire on transition: missing prior, prior non-terminal, OR prior terminal
    // with a different updatedAt (covers re-fetch flips like OK -> PENDING -> OK).
    const isTransition =
      !before ||
      !isTerminalStatus(before.fetchStatus) ||
      before.updatedAt !== v.updatedAt;

    if (!isTransition) continue;

    const transition: VideoTransition = {
      id: v.id,
      label: videoLabel(v.postUrl),
      fetchError: v.fetchError,
    };
    if (v.fetchStatus === "OK") successes.push(transition);
    else if (v.fetchStatus === "FAILED") failures.push(transition);
  }

  return { successes, failures };
}

/** Truncate a long error tail so it fits comfortably inside a toast. */
export function shortError(error: string | null, maxLen = 80): string {
  if (!error) return "Unknown error";
  const cleaned = error.trim().replace(/\s+/g, " ");
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}
