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
 *   2. `prisma db push` to materialize the CURRENT schema.prisma.
 *
 * STOPGAP — why `db push` and not `migrate deploy`: the committed migration
 * chain in prisma/migrations does NOT replay cleanly from an empty database
 * (a known defect, tracked separately for an explicit migration-chain repair).
 * `db push` diffs the live (empty) DB against schema.prisma and applies the
 * result directly, sidestepping the broken replay. Once the chain is repaired
 * this bootstrap should move back to `prisma migrate deploy` (the same command
 * prod runs in the Vercel build) so the tests exercise the real migration path.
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

  // Step 2: build the current schema. `db push` uses the datasource `directUrl`
  // (DIRECT_URL); point both DATABASE_URL and DIRECT_URL at the test DB so
  // nothing can leak to an ambient production URL. --skip-generate: the client
  // is already generated (npm ci postinstall); --accept-data-loss: the DB is
  // disposable, so never prompt.
  execSync("npx prisma db push --skip-generate --accept-data-loss", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}
