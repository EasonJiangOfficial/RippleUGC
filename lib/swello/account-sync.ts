import { reconcileObservedSwelloReceipts } from "./receipt-reconciliation";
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
  const imported = await syncVerifiedSwelloAccounts(remote);
  if (process.env.SWELLO_RECEIPT_RECONCILIATION_ENABLED !== "true") return imported;
  const receipts = await reconcileObservedSwelloReceipts(config, undefined, { shouldContinue: () => process.env.SWELLO_ACCOUNT_SYNC_ENABLED === "true" && process.env.SWELLO_RECEIPT_RECONCILIATION_ENABLED === "true" && swelloConfig() !== null });
  return { ...imported, receipts };
}
