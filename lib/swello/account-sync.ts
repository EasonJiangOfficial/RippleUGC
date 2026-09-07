import { SwelloClient } from "./client";
import { swelloConfig } from "./config";
import { syncVerifiedSwelloAccounts } from "./account-mapping";

/** Separate opt-in from publishing cutover. No Sheets writes or credit changes.
 * Call from the Scheduler only after the creator-list contract is verified. */
export async function runSwelloAccountSync() {
  if (process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true") return { skipped: "disabled" as const };
  const config = swelloConfig();
  if (!config) return { skipped: "missing_configuration" as const };
  const remote = await new SwelloClient(config).creators();
  return syncVerifiedSwelloAccounts(remote);
}
