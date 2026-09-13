import type { EnqueuedPublishJob } from "@/lib/scheduling/enqueue";

export function logDrivePublishOutcome(
  outcome: EnqueuedPublishJob,
  warn: (message: string) => void = console.warn,
): void {
  if (outcome.destination !== "SWELLO" || outcome.swello?.status === "RECEIPT_PENDING") return;
  const status = outcome.swello?.status ?? "UNCONFIRMED";
  const rawReason = outcome.swello?.status === "BLOCKED" ? outcome.swello.reason : status;
  // Reasons are internal machine codes. Never print provider errors, payloads,
  // group/operation objects, signed links, or arbitrary exception strings.
  const reason = /^[A-Z][A-Z0-9_]{0,79}$/.test(rawReason) ? rawReason : "UNCONFIRMED";
  warn(`[drive-watch] post ${outcome.postId}: Swello ${status} (${reason}); delivery is not confirmed.`);
}
