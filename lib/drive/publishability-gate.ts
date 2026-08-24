/**
 * Publishability early-return gate for the drive-watch poll.
 *
 * Pure decision extracted from worker `processDriveWatchFolder` so it can be
 * unit-tested without the worker's full dependency graph.
 *
 * When NO selected account is publishable with the folder's current settings
 * (TikTok needs a privacy level; YouTube needs privacy + an explicit
 * made-for-kids choice; Instagram/Facebook always can), the poll must SKIP the
 * expensive download/upload/create work — otherwise every 2-min tick
 * re-downloads + re-uploads the same file and orphans it in storage until the
 * folder settings are configured.
 */
export interface PublishabilityGateInput {
  /** Does at least one selected folder account publish with current settings? */
  readonly anyPublishable: boolean;
}

export function shouldSkipPollForNoPublishableTargets(
  input: PublishabilityGateInput,
): boolean {
  return !input.anyPublishable;
}
