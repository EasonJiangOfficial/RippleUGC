import { reconcileObservedSwelloReceipts } from "./receipt-reconciliation";
import { SwelloClient } from "./client";
import { swelloConfig, swelloSweepEnabled } from "./config";
import { getSwelloEnabled } from "@/lib/site-settings";
import { syncVerifiedSwelloAccounts } from "./account-mapping";

/** Account import and receipt reconciliation, both behind the ONE admin kill
 * switch (`SiteSettings.swelloEnabled`, owner 2026-09-11).
 *
 * These two used to carry SEPARATE env flags — `SWELLO_ACCOUNT_SYNC_ENABLED`
 * and `SWELLO_RECEIPT_RECONCILIATION_ENABLED` — so "account import on, receipts
 * off" was an expressible state, and it is half of why shadow mode needed a
 * five-element list of switches to exclude. One switch now answers both.
 *
 * No Sheets writes or credit changes on this path; it is a READ sweep, so it
 * takes the CACHED settings read, not the fresh one the dispatch money seam
 * uses. `shouldContinue` re-asks the switch between pages so an operator
 * flipping it off stops the scan mid-sweep rather than after it.
 *
 * The two skip reasons stay DISTINCT and in this order: "the switch is off" and
 * "no credential is configured" are different operator problems, and collapsing
 * them into one null config would tell an admin to go looking for a missing key
 * when what is actually missing is one click. */
export async function runSwelloAccountSync() {
  if (!(await getSwelloEnabled())) return { skipped: "disabled" as const };
  const config = swelloConfig();
  if (!config) return { skipped: "missing_configuration" as const };
  const remote = await new SwelloClient(config).creators();
  const imported = await syncVerifiedSwelloAccounts(remote);
  const receipts = await reconcileObservedSwelloReceipts(config, undefined, {
    shouldContinue: () => swelloSweepEnabled(),
  });
  return { ...imported, receipts };
}
