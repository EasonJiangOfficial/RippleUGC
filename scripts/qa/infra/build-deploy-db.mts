/**
 * Build `ripplev2_qa_deploy` — the DEPLOY-SHAPE rehearsal database.
 *
 *   . scripts/qa/infra/env.sh \
 *     && npx tsx scripts/qa/infra/build-deploy-db.mts
 *
 * Not a fresh `migrate deploy` of the whole tree. Launch day does not produce
 * that schema, and the difference is the point (methodology §3):
 *
 *   pass 1  apply exactly the migrations PRODUCTION has already applied and
 *           this branch still carries a folder for (92 of 144). Production's
 *           other 208 applied names are pre-baseline history this branch
 *           squashed into `20260717000000_baseline`, which production has
 *           applied too — so the baseline folder stands in for all of them.
 *   pass 2  apply the LAUNCH SET (the 52 pending) MINUS the two destructive
 *           warmup-drop folders that docs/V2-DEPLOY-RUNBOOK.md §0.2 holds back
 *           from the first push.
 *
 * Each pass runs `prisma migrate deploy` against a TEMP prisma directory that
 * contains only the folders for that pass, so `_prisma_migrations` in the
 * result records exactly what a real deploy would have recorded, and
 * `prisma migrate status` afterwards is meaningful (it will report the two
 * held-back folders as pending — that is correct, and is the launch state).
 *
 * The production set comes from scripts/qa/infra/production-migration-set.mts.
 * This script never touches production.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const PROD_SET = process.env.QA_PRODUCTION_MIGRATIONS ?? "/private/tmp/ripple-qa/production-migrations.json";
const WORK = "/private/tmp/ripple-qa/deploy-rehearsal";

/** docs/V2-DEPLOY-RUNBOOK.md §0.2 / §2 — destructive, hand-applied later. */
const HELD_BACK = [
  "20260808170000_delete_in_app_warmup_product",
  "20260826120000_drop_in_app_warmup_product",
];

const dbUrl = process.env.DATABASE_URL?.replace(/\/[^/?]+(\?|$)/, "/ripplev2_qa_deploy$1");
if (!dbUrl || !dbUrl.includes("ripplev2_qa_deploy")) {
  throw new Error("build-deploy-db: could not derive the ripplev2_qa_deploy URL — run `. scripts/qa/infra/env.sh` first");
}

const treeFolders = readdirSync(MIGRATIONS)
  .filter((d) => existsSync(path.join(MIGRATIONS, d, "migration.sql")))
  .sort();
const produced = new Set<string>(JSON.parse(readFileSync(PROD_SET, "utf8")).applied);

const pass1 = treeFolders.filter((d) => produced.has(d));
const pass2 = treeFolders.filter((d) => !produced.has(d) && !HELD_BACK.includes(d));
const heldBackPresent = treeFolders.filter((d) => HELD_BACK.includes(d));

console.log(`tree folders            ${treeFolders.length}`);
console.log(`pass 1 (production has) ${pass1.length}`);
console.log(`pass 2 (launch set)     ${pass2.length}`);
console.log(`held back               ${heldBackPresent.length}  ${heldBackPresent.join(", ")}`);

function runPass(label: string, folders: string[]) {
  const dir = path.join(WORK, label);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "migrations"), { recursive: true });
  cpSync(path.join(ROOT, "prisma/schema.prisma"), path.join(dir, "schema.prisma"));
  cpSync(path.join(MIGRATIONS, "migration_lock.toml"), path.join(dir, "migrations/migration_lock.toml"));
  for (const f of folders) cpSync(path.join(MIGRATIONS, f), path.join(dir, "migrations", f), { recursive: true });
  console.log(`\n── ${label}: prisma migrate deploy with ${folders.length} folder(s) ──`);
  const out = execFileSync(
    "npx",
    ["prisma", "migrate", "deploy", "--schema", path.join(dir, "schema.prisma")],
    { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl, DIRECT_URL: dbUrl }, encoding: "utf8" },
  );
  console.log(out.trim().split("\n").slice(-4).join("\n"));
}

runPass("pass1-production-shape", pass1);
runPass("pass2-launch-set", pass2);

writeFileSync(
  "/private/tmp/ripple-qa/deploy-db-manifest.json",
  JSON.stringify({ builtAt: new Date().toISOString(), pass1, pass2, heldBack: heldBackPresent }, null, 2),
);
console.log("\nwrote /private/tmp/ripple-qa/deploy-db-manifest.json");
console.log("ripplev2_qa_deploy is at the LAUNCH-DAY shape. It is NOT seeded — the seed lane owns that.");
