/**
 * Standalone PFM error types — kept dependency-free (no axios, no prisma, no
 * heavy provider imports) so consumers like lib/posts/publish-error.ts can
 * reference them without dragging in the whole provider module, and so the
 * publish-classification logic is trivially unit-testable in isolation.
 */

/**
 * Thrown by the publish poller when PFM accepted the POST (a social-post id
 * exists) but the result didn't settle within the poll window. The post is
 * NOT failed — it is deferred to the reconciliation cron, which asks PFM the
 * authoritative outcome. Distinct class so callers can branch on it.
 */
export class PfmPublishPendingError extends Error {
  readonly name = "PfmPublishPendingError";
}

/** Surface PFM HTTP validation errors in publish logs (400 bodies are often actionable). */
export function formatPfmHttpError(err: unknown): string {
  const message = err instanceof Error ? err.message : "Unknown error";
  if (typeof err !== "object" || err === null || !("response" in err)) {
    return message;
  }
  const response = (err as { response?: { data?: unknown; status?: number } })
    .response;
  const status = response?.status ?? "unknown";
  const body =
    response?.data != null ? JSON.stringify(response.data) : "No response body";
  return `${message} | HTTP ${status} | API: ${body}`;
}
