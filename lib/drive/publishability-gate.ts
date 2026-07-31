/**
 * Publishability early-return gate for the drive-watch poll (Inc 8).
 *
 * Pure decision extracted from worker `processDriveWatchFolder` so it can be
 * unit-tested without the worker's full dependency graph.
 *
 * NON-Ultra: when NO selected account is publishable with the folder's current
 * settings (TikTok needs a privacy level; YouTube needs privacy + an explicit
 * made-for-kids choice; Instagram/Facebook always can), the poll must SKIP the
 * expensive download/upload/create work — otherwise every 2-min tick
 * re-downloads + re-uploads the same file and orphans it in storage until the
 * folder settings are configured.
 *
 * ULTRA: NEVER skip on publishability. An Ultra READY export must always be
 * downloaded + imported (so the `(userId, driveFileId)` dedupe marker is set)
 * and run through the RUGC-code match → attach/hold path, EVEN when the folder
 * has no publishable target at import time. Ultra rows are held at
 * PENDING_APPROVAL and only get real posting targets when the VA approves
 * (dispatchUltraPost), so publishability now is irrelevant. Skipping would make
 * the READY file invisible — never imported/deduped, never held/alerted — which
 * is exactly the fail-open hole this gate closes (a no-target folder simply
 * produces a fail-closed hold instead).
 */
export interface PublishabilityGateInput {
  /** Does at least one selected folder account publish with current settings? */
  readonly anyPublishable: boolean;
  /** Is this a VA-MANAGED creator's folder (READY-import path)? */
  readonly isUltra: boolean;
}

export function shouldSkipPollForNoPublishableTargets(
  input: PublishabilityGateInput,
): boolean {
  // Ultra always runs the READY import path, publishable or not.
  if (input.isUltra) return false;
  return !input.anyPublishable;
}
