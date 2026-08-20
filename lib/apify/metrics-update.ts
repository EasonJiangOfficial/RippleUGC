/**
 * Provider-independent metric mapping + the no-overwrite WRITE GUARD shared by
 * every Apify-sourced metrics job (Facebook, Instagram, TikTok).
 *
 * Lifted verbatim out of lib/apify/facebook-posts.ts — the logic was never
 * Facebook-specific, only its name was. facebook-posts.ts re-exports the
 * Facebook-named aliases so its existing callers/tests are untouched.
 *
 * NO DB, NO worker, NO Next.js imports — imported by BOTH the Railway worker
 * and unit tests, so it stays side-effect-free.
 *
 * THE RULE THIS MODULE EXISTS TO ENFORCE: a metric column is written ONLY when
 * we hold a usable POSITIVE number for it. An absent / null / NaN / negative /
 * zero reading is "unknown" and is left untouched — a fabricated 0 in
 * PlatformPost.viewCount silently prices a creator's video at $0
 * (lib/campaign-earnings.ts sums viewCount), and viewCount is
 * `Int @default(0)` with no null state, so a wrong 0 is indistinguishable from
 * a real one. A stale real number is recoverable; a fabricated zero is not.
 */

/** Trim a value to a non-empty string, or null. */
export function clean(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/**
 * Coerce an unknown into a non-negative integer count, or `undefined` when it
 * is not a usable number (null / NaN / negative / non-finite / non-number).
 * `undefined` = "unknown" and is skipped by the no-overwrite guard.
 */
export function toCount(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Math.trunc(v);
}

/**
 * Pick the first source that yields a POSITIVE count. Unlike `a ?? b` (which
 * only skips null/undefined and would keep a real `0`), this skips a `0`/absent
 * primary and falls through to the next source. Returns `undefined` when no
 * source is a usable positive count.
 */
export function firstPositiveCount(...vals: unknown[]): number | undefined {
  for (const v of vals) {
    const n = toCount(v);
    if (n !== undefined && n > 0) return n;
  }
  return undefined;
}

/**
 * Metrics mapped onto the repo's PlatformPost columns. `undefined` means
 * "unknown" (field absent / not a usable number) — the no-overwrite guard
 * leaves such fields untouched so a failed/partial payload never clobbers a
 * real stored value.
 */
export interface MappedPostMetrics {
  /** Ids to match against PlatformPost.platformPostId (any candidate may hit). */
  candidateIds: string[];
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
}

/** The PlatformPost update payload the metrics map to (partial by design). */
export interface PostMetricsUpdate {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
  viewsSyncedAt?: Date;
}

/**
 * Build the PlatformPost update payload from mapped metrics, applying the
 * no-overwrite guard: a field is written ONLY when we have a usable POSITIVE
 * value, so a failed / partial / photo / metric-less payload never clobbers a
 * real stored value with 0/null.
 *
 * A partial payload is normal and supported: an actor that returns views but no
 * comments writes views and leaves commentCount exactly as it was.
 *
 * `viewCount`, when written, also stamps `viewsSyncedAt` — the freshness
 * watermark moves ONLY when view data was actually pulled.
 *
 * Returns `{}` when nothing is writable — the caller then skips the DB write.
 */
export function buildMetricsUpdate(
  metrics: MappedPostMetrics,
  now: Date = new Date(),
): PostMetricsUpdate {
  const update: PostMetricsUpdate = {};
  if (metrics.viewCount != null && metrics.viewCount > 0) {
    update.viewCount = metrics.viewCount;
    update.viewsSyncedAt = now;
  }
  if (metrics.likeCount != null && metrics.likeCount > 0) {
    update.likeCount = metrics.likeCount;
  }
  if (metrics.commentCount != null && metrics.commentCount > 0) {
    update.commentCount = metrics.commentCount;
  }
  if (metrics.shareCount != null && metrics.shareCount > 0) {
    update.shareCount = metrics.shareCount;
  }
  return update;
}

/** True when the update payload has at least one writable field. */
export function hasWritableMetrics(update: PostMetricsUpdate): boolean {
  return Object.keys(update).length > 0;
}
