/**
 * Wise integration-suite environment shim — SIDE-EFFECT module (no exports).
 *
 * The existing pay-cycle integration tests only ever talk to the DB through
 * `makeTestPrisma()` (an explicit, safety-checked `datasources.db.url`), so they
 * never touch `process.env.DATABASE_URL`. The Wise wave-1 primitives, however, run
 * their transactions through the PRODUCTION `@/lib/prisma` singleton
 * (`acquireBatchSpendReservation`, `commitReservation`, `releaseReservation`,
 * `handleWiseWebhookEvent`, `previewWiseEligibilitySplit`, `closePayCycle`) — and
 * that singleton resolves its URL from `env("DATABASE_URL")` at CONSTRUCTION time
 * (prisma/schema.prisma datasource). To exercise the REAL modules against the REAL
 * test Postgres, `DATABASE_URL` must therefore be pointed at the disposable test DB
 * BEFORE any `@/lib/*` module is first imported.
 *
 * Every Wise integration test file imports THIS module on its FIRST line, before any
 * `@/lib/...` import, so the singleton binds to the test DB and never to an ambient
 * production URL. The assignment is idempotent and fail-closed:
 *   - `resolveTestDatabaseUrl()` returns `process.env.DATABASE_URL` when already set
 *     (CI points it at the service container) or the local docker default (:5433),
 *     and THROWS if it looks like a non-test / cloud DB — the same tripwire the rest
 *     of the harness uses.
 *   - re-assigning that resolved (already safe) value changes nothing when it was set
 *     and only fills it in for the local `pg:local` run, which leaves it unset.
 *
 * It also sets a DUMMY `ENCRYPTION_KEY` (a fixed 32-byte hex) when absent, so the
 * eligibility-digest test can round-trip an encrypted `CreatorPayoutInfo.details`
 * blob through the real `@/lib/encrypt` + `parseWiseEmail`. The worktree has no
 * `.env` by design; this is a throwaway key that only ever encrypts test fixtures in
 * the disposable DB.
 */
import { resolveTestDatabaseUrl } from "./db";

// Resolve + safety-check ONCE, then bind both URLs the datasource reads. DIRECT_URL
// mirrors DATABASE_URL so nothing can leak to an ambient production direct URL either.
const testUrl = resolveTestDatabaseUrl();
process.env.DATABASE_URL = testUrl;
process.env.DIRECT_URL = testUrl;

// Fixed throwaway 32-byte (64 hex char) key — only encrypts disposable test fixtures.
if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length !== 64) {
  process.env.ENCRYPTION_KEY =
    "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
}
