/**
 * Shared status vocabulary for the public one-click retry flow.
 *
 * The retry-link endpoint (app/api/posts/[id]/retry-link/route.ts) redirects to
 * the public result page (app/retry-result/page.tsx) with one of these `status`
 * values; the page renders a friendly outcome for each. Kept in one place so
 * the producer and the consumer cannot drift.
 */

export type RetryResultStatus =
  /** Re-published successfully (fresh publish OR adopted an already-live post). */
  | "success"
  /** Target was already published — no retry needed (replay of the link). */
  | "already"
  /** Provider is still processing the previous attempt — no retry needed yet. */
  | "processing"
  /** TikTok 24h active-creator cap — resets within 24h. */
  | "cap"
  /** Token missing / forged / expired, or URL tampered. */
  | "invalid"
  /** Anything else — couldn't retry right now. */
  | "failed";

export const RETRY_RESULT_STATUSES: readonly RetryResultStatus[] = [
  "success",
  "already",
  "processing",
  "cap",
  "invalid",
  "failed",
] as const;

/** Narrow an arbitrary query value to a known status; defaults to "failed". */
export function parseRetryResultStatus(value: unknown): RetryResultStatus {
  return RETRY_RESULT_STATUSES.includes(value as RetryResultStatus)
    ? (value as RetryResultStatus)
    : "failed";
}

/** Build the public result-page URL for a given status. */
export function retryResultUrl(base: string, status: RetryResultStatus): string {
  // Trim a trailing slash so we never emit `//retry-result`.
  const trimmed = base.replace(/\/+$/, "");
  return `${trimmed}/retry-result?status=${encodeURIComponent(status)}`;
}
