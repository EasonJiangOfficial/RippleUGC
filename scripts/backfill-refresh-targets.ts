/**
 * One-shot backfill: mirror InspirationSource rows into RefreshTarget +
 * CampaignRefreshLink and seed default RefreshTags.
 *
 * Run (dry-run):
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-refresh-targets.ts --dry-run
 *
 * Run (live):
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-refresh-targets.ts
 *
 * Optional connected-account targets:
 *   ... --include-connected-accounts
 */
import "dotenv/config";
import { backfillRefreshTargets } from "@/lib/refresh/backfill";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const includeConnectedAccounts = process.argv.includes("--include-connected-accounts");

  console.log(
    `[backfill-refresh-targets] starting${dryRun ? " (DRY RUN)" : ""}` +
      `${includeConnectedAccounts ? " + connected accounts" : ""}…`,
  );

  const result = await backfillRefreshTargets({ dryRun, includeConnectedAccounts });

  console.log("[backfill-refresh-targets] done:", JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error("[backfill-refresh-targets] failed:", err);
  process.exit(1);
});
