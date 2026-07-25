-- PayPal send EMERGENCY STOP — the missing brake on the brand-credentialed
-- PayPal rails (SiteSettings.paypalAllSendsEnabled).
--
-- Purely ADDITIVE: one new column on an EXISTING table. No table is created, no
-- column is dropped or retyped, no data is rewritten in a way that changes
-- behaviour.
--
-- ─── DEFAULT true, on purpose ────────────────────────────────────────────────
-- Every other payout switch on SiteSettings (stripeConnectEnabled aside) was
-- seeded fail-CLOSED, because each one gated a rail that had not launched yet.
-- This one is different: PayPal payouts are LIVE today and the owner explicitly
-- asked for a brake, not a gate. `NOT NULL DEFAULT true` means:
--   • the existing `default` row is backfilled to true by this very statement
--     (Postgres applies the DEFAULT to existing rows for a NOT NULL add), so
--     applying this migration cannot stop a single send that works today; and
--   • any row inserted later (e.g. the admin-settings upsert on a fresh DB)
--     also starts ALLOWING.
-- Engaging the brake is an operator action — flip it to false via
-- PATCH /api/admin/settings {"paypalAllSendsEnabled": false} — and takes effect
-- within one payment, with no deploy: every money seam reads it FRESH
-- (lib/site-settings.ts:getPayPalAllSendsEnabled({ fresh: true })).
--
-- ─── RLS ─────────────────────────────────────────────────────────────────────
-- No RLS block here, deliberately: RLS is a TABLE-level control and this
-- migration creates NO table. "SiteSettings" predates the 20260717000000
-- baseline, whose catalog-driven scan already enabled RLS on it, and the
-- new-table guard (prisma/__tests__/rls-new-table-guard.test.ts) only fires on
-- `CREATE TABLE`. Adding a column inherits the table's existing RLS posture.
--
-- NEVER run against a live DB by this unit — validated with `prisma validate` +
-- `prisma generate` only.

-- AlterTable: SiteSettings — the PayPal emergency stop, seeded ALLOWING.
ALTER TABLE "SiteSettings"
  ADD COLUMN     "paypalAllSendsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- Belt-and-braces, and replay-safe: state the seeded singleton's intended value
-- EXPLICITLY rather than relying on a reader knowing that a NOT NULL ADD COLUMN
-- backfills existing rows. This is a no-op on a correctly-applied ADD COLUMN;
-- it exists so the intended post-migration state ("PayPal sends still flow") is
-- readable straight off the migration.
UPDATE "SiteSettings"
   SET "paypalAllSendsEnabled" = true
 WHERE "id" = 'default';
