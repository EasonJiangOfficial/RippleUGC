/**
 * Finite audited October 2026 cohort. Default is Stripe READ-ONLY.
 * Input and receipts must be private files, never committed or pasted in chat.
 *
 * npx tsx scripts/legacy-paid-migration.ts --input /private/path/audit.json --receipts /private/path/receipts.jsonl
 * Add --apply --approve-paid-period-end ONLY after approved release and cohort audit.
 * Use existing STRIPE_SECRET_KEY authentication. This script never loads env files.
 */
import { appendFile, readFile, stat } from "node:fs/promises";
import { getStripe, PLANS, planForPriceId } from "../lib/stripe";
import { legacyMigrationBatchSchema, runLegacyMigrationBatch } from "../lib/stripe/legacy-paid-migration-batch";
async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("legacy-paid-migration --input <private JSON> --receipts <private JSONL> [--apply --approve-paid-period-end]. Default: dry-run.");
    return;
  }
  const allowed = new Set(["--input", "--receipts", "--apply", "--approve-paid-period-end"]);
  for (let i = 0; i < args.length; i++) {
    if (!allowed.has(args[i])) throw new Error("Invalid arguments");
    if (args[i] === "--input" || args[i] === "--receipts") i++;
  }
  const option = (name: string) => args[args.indexOf(name) + 1];
  if (!args.includes("--input") || !args.includes("--receipts")) throw new Error("Private input and receipts paths required");
  const inputPath = option("--input"); const receiptsPath = option("--receipts");
  if (!inputPath || !receiptsPath || inputPath === receiptsPath) throw new Error("Distinct private paths required");
  if ((await stat(inputPath)).mode & 0o077) throw new Error("Input file must have mode 0600");
  const batch = legacyMigrationBatchSchema.parse(JSON.parse(await readFile(inputPath, "utf8")));
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !/^(sk|rk)_(test|live)_/.test(key)) throw new Error("Stripe authentication missing");
  if (batch.entries[0].livemode !== /^(sk|rk)_live_/.test(key)) throw new Error("Stripe mode mismatch");
  const apply = args.includes("--apply");
  if (apply && !args.includes("--approve-paid-period-end")) throw new Error("Explicit paid-period-end approval required");
  // Existing receipt files must also be private. appendFile never truncates prior receipts.
  try { if ((await stat(receiptsPath)).mode & 0o077) throw new Error("Receipts must have mode 0600"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const currentTargetIds = { PRO: PLANS.PRO.monthlyPriceId, MAX: PLANS.MAX.monthlyPriceId };
  for (const e of batch.entries) {
    if (!currentTargetIds[e.targetTier] || e.targetPriceId !== currentTargetIds[e.targetTier] || planForPriceId(e.targetPriceId) !== e.targetTier) throw new Error("Target is not the configured current sold plan");
  }
  const result = await runLegacyMigrationBatch(getStripe(), batch, { apply, currentTargetIds, receipt: async (entryIndex, stage, data) => {
    await appendFile(receiptsPath, JSON.stringify({ at: new Date().toISOString(), entryIndex, stage, data }) + "\n", { mode: 0o600 });
  } });
  console.log(JSON.stringify(result)); // Aggregate only: no customer/subscription identifiers.
  if (result.skipped) process.exitCode = 2;
}
main().catch(() => { console.error("Legacy migration stopped. Inspect private receipts and re-audit before retrying; no sensitive error output emitted."); process.exitCode = 1; });
