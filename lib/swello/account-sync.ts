import { reconcileObservedSwelloReceipts } from "./receipt-reconciliation";
import { SwelloClient } from "./client";
import { swelloConfig } from "./config";
import { completeCreatorSnapshot, syncVerifiedSwelloAccounts } from "./account-mapping";
import { runSwelloAutoLink } from "./auto-link";
import { reconcileUnknownSwelloSchedules } from "./unknown-schedule-reconciliation";

/** Separate opt-in from publishing cutover. No Sheets writes or credit changes.
 * Call from the Scheduler only after the creator-list contract is verified. */
export async function runSwelloAccountSync() {
  if (process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true") return { skipped: "disabled" as const };
  const config = swelloConfig();
  if (!config) return { skipped: "missing_configuration" as const };
  const remote = await new SwelloClient(config).creators();
  // Owner 2026-10-03: auto-link unlinked BOOSTED deals by exact handle before the import.
  try {
    await runSwelloAutoLink(completeCreatorSnapshot(remote));
  } catch (err) {
    console.error("[swello.auto_link] tick failed; import continues", err);
  }
  const imported = await syncVerifiedSwelloAccounts(remote);
  if (process.env.SWELLO_RECEIPT_RECONCILIATION_ENABLED !== "true") return imported;
  const shouldContinue = () => process.env.SWELLO_ACCOUNT_SYNC_ENABLED === "true" && process.env.SWELLO_RECEIPT_RECONCILIATION_ENABLED === "true" && swelloConfig() !== null;
  const receipts = await reconcileObservedSwelloReceipts(config, undefined, { shouldContinue });
  // Uncertain sends with no remote IDs: settle them from the exact-reference feed.
  const unknownSchedules = await reconcileUnknownSwelloSchedules(config, { shouldContinue });
  return { ...imported, receipts, unknownSchedules };
}
