import { PrismaClient } from "@prisma/client";
import { qaSealed } from "../scripts/qa/guard/qa-worktree";

/**
 * Real-Postgres test harness — shared client + safety rails.
 *
 * CP-A of the data-integrity program (docs/plans/data-integrity-program-2026-07.md §4).
 * Every helper here runs ONLY against a disposable local/CI Postgres. The guard
 * below is deliberately strict: `.env.local` in this repo holds a REAL production
 * DATABASE_URL, and this suite issues `TRUNCATE ... CASCADE`, so a misconfigured
 * run pointed at prod would be catastrophic. Fail-closed is the only safe default.
 */

// Matches docker-compose.test.yml (host port 5433 to avoid colliding with a
// developer's real local Postgres on 5432). CI overrides DATABASE_URL to its
// service container on 5432.
const DEFAULT_LOCAL_TEST_URL =
  "postgresql://postgres:postgres@localhost:5433/ripple_integration_test?schema=public";

// Hosts we accept as "obviously a disposable test DB": loopback + common docker
// service names. Anything else (a cloud host) is refused.
const ALLOWED_TEST_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "0.0.0.0",
  "postgres",
  "db",
]);

/**
 * Throw unless `url` is unmistakably a disposable local/CI test database.
 * Two independent gates, BOTH required:
 *   1. host must be loopback / a docker service name (never a cloud host);
 *   2. database name must contain "test" (a prod DB never does).
 * This is the tripwire that stops an accidental TRUNCATE against production.
 */
export function assertSafeTestDatabaseUrl(url: string): void {
  // In a sealed QA worktree the only acceptable database is the LANE database.
  // `DEFAULT_LOCAL_TEST_URL` points at localhost:5433 — which on this box is
  // the owner's `ripple-v2-db` container, and it already holds a
  // `ripple_integration_test`. (MEASURED: those credentials are rejected —
  // `Authentication failed against database server, the provided database
  // credentials for 'postgres' are not valid` — so the default cannot in fact
  // reach it. This rail does not depend on that password staying wrong.)
  if (qaSealed() && !/_qa/.test(url)) {
    throw new Error(
      `[integration] this is a sealed QA worktree (.env.qa is present) and "${url.replace(/\/\/[^@]*@/, "//")}" is not a lane database. ` +
        "A QA lane database name contains _qa. Run integration tests from a normal checkout, " +
        "or point DATABASE_URL at your lane: . scripts/qa/infra/env.sh",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "[integration] DATABASE_URL is not a valid URL — refusing to run.",
    );
  }
  const host = parsed.hostname.toLowerCase();
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!ALLOWED_TEST_HOSTS.has(host)) {
    throw new Error(
      `[integration] refusing to run against non-local DB host "${host}". ` +
        "Integration tests only run against the disposable docker-compose / CI " +
        "Postgres. Set DATABASE_URL to the test database (see docs/integration-tests.md).",
    );
  }
  if (!/test/i.test(dbName)) {
    throw new Error(
      `[integration] refusing to run: database name "${dbName}" does not contain ` +
        '"test". This guard prevents TRUNCATE against a real database.',
    );
  }
}

/** Resolve (and safety-check) the test database URL. Throws if it looks like prod. */
export function resolveTestDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim() || DEFAULT_LOCAL_TEST_URL;
  assertSafeTestDatabaseUrl(url);
  return url;
}

/**
 * A PrismaClient bound explicitly to the resolved test URL. Constructing with an
 * explicit `datasources.db.url` (rather than the `@/lib/prisma` singleton) means
 * this client can NEVER silently pick up an ambient production DATABASE_URL.
 */
export function makeTestPrisma(): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: resolveTestDatabaseUrl() } },
    log: ["error"],
  });
}

/**
 * Truncate the named tables (Prisma model names — no @@map in this schema, so the
 * Postgres table name equals the PascalCase model name). RESTART IDENTITY + CASCADE
 * gives each test a clean slate regardless of FK order.
 */
export async function truncate(
  prisma: PrismaClient,
  tables: readonly string[],
): Promise<void> {
  if (tables.length === 0) return;
  const list = tables.map((t) => `"${t}"`).join(", ");
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
  );
}
