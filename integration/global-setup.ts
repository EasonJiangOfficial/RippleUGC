import { execSync } from "node:child_process";
import { resolveTestDatabaseUrl } from "./db";

/**
 * vitest globalSetup for the integration project (runs ONCE before any
 * integration test file). Brings the schema up to date on the disposable test
 * Postgres via `prisma migrate deploy` — the same command prod runs in the
 * Vercel build — so the tables the real-DB tests touch actually exist.
 *
 * NOT loaded by the default unit config; this only runs under
 * `vitest run --config vitest.integration.config.ts`.
 */
export default async function globalSetup(): Promise<void> {
  // Throws if the URL doesn't look like a disposable local/CI test DB — the
  // tripwire runs before we ever apply a migration.
  const url = resolveTestDatabaseUrl();

  // migrate deploy uses the datasource `directUrl` (DIRECT_URL); point both at
  // the test DB so nothing can leak to an ambient production URL.
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}
