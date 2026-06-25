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
