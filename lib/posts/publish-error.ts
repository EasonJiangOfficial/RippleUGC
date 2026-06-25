/**
 * Decision seam for the worker publish-loop catch block: when a publish attempt
 * throws, should we leave the target PUBLISHING (let the reconciliation cron
 * settle it against PFM) or mark it FAILED right now?
 *
 * The rule — once PFM has accepted the POST (we hold a providerPostId), the
 * post EXISTS upstream, so any AMBIGUOUS error (a poll-window timeout, or a
 * transient 429 / 5xx / network blip) must NOT be turned into FAILED: doing so
 * is exactly the "posted to Instagram but marked FAILED" bug, and a later
 * manual retry could double-post. Leave it PUBLISHING and let
 * recoverStuckPublishingTargets() ask PFM the authoritative outcome.
 *
 * A DEFINITIVE failure (PFM reported success:false → a plain Error from the
 * poller, or any non-retryable error) still marks FAILED immediately, and an
 * error with NO providerPostId means the POST never landed → FAILED so the
 * user can retry. Pure + dependency-light so it is exhaustively unit-testable.
 */
import { PfmPublishPendingError } from "@/lib/providers/pfm-errors";
import { isRetryablePfmError } from "@/lib/providers/pfm-backoff";

export function shouldLeavePublishing(
  err: unknown,
  hasProviderPostId: boolean,
): boolean {
  if (!hasProviderPostId) return false;
  if (err instanceof PfmPublishPendingError) return true;
  return isRetryablePfmError(err);
}
