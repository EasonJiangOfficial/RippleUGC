import { execSync } from "node:child_process";
import { makeTestPrisma, resolveTestDatabaseUrl } from "./db";

/**
 * vitest globalSetup for the integration project (runs ONCE before any
 * integration test file). Bootstraps the disposable test Postgres so the
 * real-DB tests have the tables (and extensions) they touch.
 *
 * Two steps:
 *   1. CREATE EXTENSION vector + pg_trgm — the schema declares
 *      `Unsupported("vector(1536)")` columns and several migrations add
 *      pg_trgm GIN indexes, so both extensions must exist before the schema
 *      can be built. The docker image is pgvector/pgvector:pg16, which ships
 *      the `vector` extension; these statements enable it in this database.
 *   2. `prisma migrate deploy` to apply the committed migration chain — the SAME
 *      command prod runs in the Vercel build, so the tests exercise the real
 *      migration path.
 *
 * The migration chain was baselined on 2026-07-17 (prisma/migrations/README.md):
 * a single `20260717000000_baseline` now replays cleanly from empty, so this
 * bootstrap is back on `migrate deploy` (it previously used the `db push` STOPGAP
 * while the chain did not replay). Step 1 still pre-creates the extensions the
 * baseline needs; the baseline's own `CREATE EXTENSION IF NOT EXISTS` is
 * idempotent, so running both is safe.
 *
 * NOT loaded by the default unit config; this only runs under
 * `vitest run --config vitest.integration.config.ts`.
 */
export default async function globalSetup(): Promise<void> {
  // Throws if the URL doesn't look like a disposable local/CI test DB — the
  // tripwire runs before we ever build a schema or apply a migration.
  const url = resolveTestDatabaseUrl();

  // Step 1: enable the extensions the schema depends on. IF NOT EXISTS keeps
  // this idempotent across reruns against a warm (non-tmpfs) database.
  const prisma = makeTestPrisma();
  try {
    await prisma.$executeRawUnsafe(
      "CREATE EXTENSION IF NOT EXISTS vector",
    );
    await prisma.$executeRawUnsafe(
      "CREATE EXTENSION IF NOT EXISTS pg_trgm",
    );
  } finally {
    await prisma.$disconnect();
  }

  // Step 2: apply the committed migration chain. `migrate deploy` uses the
  // datasource `directUrl` (DIRECT_URL); point both DATABASE_URL and DIRECT_URL
  // at the test DB so nothing can leak to an ambient production URL. This is the
  // exact command prod runs, so the integration suite now exercises the real
  // migration path (the 2026-07-17 baseline).
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}
