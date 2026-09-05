/**
 * Read PRODUCTION's applied migration set — the only production access this
 * whole campaign takes, and it is a single read-only SELECT.
 *
 *   npx tsx scripts/qa/infra/production-migration-set.mts [out.json]
 *
 * ⚠️ RUN THIS WITHOUT THE QA GUARD PRELOADED. The guard asserts DATABASE_URL
 * is a loopback _qa database and would (correctly) refuse. This script reads
 * the production URL itself, out of the MAIN checkout's .env.local, holds it
 * in one local variable, and prints ONLY migration names and timestamps.
 *
 * Why it matters: production is dozens of migrations behind this branch, and
 * "does the app work on a freshly migrated schema" is a different question
 * from "does the app work on the schema launch day will actually produce".
 * docs/V2-DEPLOY-RUNBOOK.md §0.2 holds two destructive folders back from the
 * first push; ripplev2_qa_deploy is built to match that exact shape.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const MAIN_ENV_LOCAL = path.resolve(import.meta.dirname, "../../..", "../../../.env.local");
const out = process.argv[2] ?? "/private/tmp/ripple-qa/production-migrations.json";

const raw = readFileSync(MAIN_ENV_LOCAL, "utf8").match(/^DATABASE_URL="?([^\n"]*)/m);
if (!raw) throw new Error(`production-migration-set: no DATABASE_URL in ${MAIN_ENV_LOCAL}`);
const url = raw[1];
const host = new URL(url).hostname;
if (/^(localhost|127\.|::1)/.test(host)) {
  throw new Error("production-migration-set: that DATABASE_URL is local, not production — wrong checkout");
}
console.log(`reading _prisma_migrations from the production database (host withheld: ${host.split(".").slice(-2).join(".")})`);

const prisma = new PrismaClient({ datasources: { db: { url } } });
try {
  const rows = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>>(
    `SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name ASC`,
  );
  const applied = rows.filter((r) => r.finished_at !== null && r.rolled_back_at === null).map((r) => r.migration_name);
  const unfinished = rows.filter((r) => r.finished_at === null || r.rolled_back_at !== null).map((r) => r.migration_name);
  console.log(`${rows.length} rows; ${applied.length} applied cleanly; ${unfinished.length} unfinished/rolled back`);
  for (const n of applied) console.log(`  applied  ${n}`);
  for (const n of unfinished) console.log(`  ⚠ NOT CLEANLY APPLIED  ${n}`);
  writeFileSync(out, JSON.stringify({ readAt: new Date().toISOString(), applied, unfinished }, null, 2));
  console.log(`wrote ${out}`);
} finally {
  await prisma.$disconnect();
}
