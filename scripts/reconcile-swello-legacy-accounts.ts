/** Operator-only, dry-run default. JSON plan contains explicit campaign/creator
 * IDs and account ID pairs. No username inference, publishing or remote writes.
 * Usage: qa.sh tsx scripts/reconcile-swello-legacy-accounts.ts --plan /path/plan.json
 * Applying requires a separately approved operator run with --apply. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { SwelloClient } from "../lib/swello/client";
import { swelloConfig } from "../lib/swello/config";
import { LegacyAdoptionRefusal, reconcileSwelloLegacyAccounts } from "../lib/swello/legacy-account-adoption";

export function parseAdoptionArgs(args: string[]) {
  if (args.length < 2 || args[0] !== "--plan" || !args[1] || args[1].startsWith("--") || args.length > 3 || (args.length === 3 && args[2] !== "--apply")) throw new Error("INVALID_ARGUMENTS");
  return { path: args[1], apply: args[2] === "--apply" };
}
export async function main(args = process.argv.slice(2)) {
  const { path, apply } = parseAdoptionArgs(args);
  const config = swelloConfig();
  if (!config || process.env.SWELLO_ACCOUNT_SYNC_ENABLED !== "true") throw new LegacyAdoptionRefusal("SYNC_NOT_CONFIGURED");
  const plan: unknown = JSON.parse(await readFile(path, "utf8"));
  const client = new SwelloClient({ ...config, timeoutMs: 10_000, maxPages: 1 });
  const result = await reconcileSwelloLegacyAccounts(plan, () => client.creators(), { apply });
  console.log(JSON.stringify(result));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch(error => {
  // Never log raw transport/Prisma errors, provider snapshots, or credentials.
  console.error(JSON.stringify({ ok: false, reason: error instanceof LegacyAdoptionRefusal ? error.reason : "INVALID_PLAN_OR_RECONCILIATION_FAILED" }));
  process.exitCode = 1;
});
