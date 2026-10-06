/**
 * Settle uncertain Boosted (Swello) SCHEDULE attempts from Swello's exact
 * client_reference feed. GET-only against Swello; never re-sends anything.
 *
 *   npx tsx scripts/repair-swello-unknown-operations.ts [opId ...]          # dry run (default)
 *   npx tsx scripts/repair-swello-unknown-operations.ts --apply [opId ...]  # write
 *
 * Idempotent: settled rows leave the candidate set, and every write is a
 * version CAS under row locks. The account-sync tick runs the same code.
 */
import { prisma } from "@/lib/prisma";
import { swelloConfig } from "@/lib/swello/config";
import { reconcileUnknownSwelloSchedules } from "@/lib/swello/unknown-schedule-reconciliation";

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const ids = args.filter(arg => !arg.startsWith("--"));
  const config = swelloConfig();
  if (!config) throw new Error("SWELLO_API_KEY is not set");
  const result = await reconcileUnknownSwelloSchedules(config, { dryRun: !apply, ...(ids.length ? { operationIds: ids } : {}) });
  console.log(apply ? "APPLIED" : "DRY RUN (pass --apply to write)");
  for (const row of result.plan) console.log(`${row.operationId}\t${row.verdict}${row.remotePostId ? `\t${row.remotePostId}` : ""}`);
  console.log(JSON.stringify({ checked: result.checked, received: result.received, notReceived: result.notReceived, unresolved: result.unresolved, stale: result.stale }));
}
main().catch(error => { console.error(error instanceof Error ? error.message : "failed"); process.exitCode = 1; }).finally(() => prisma.$disconnect());
