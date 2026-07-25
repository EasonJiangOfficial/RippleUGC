-- Escrow payout EMERGENCY STOP (kill switch).
--
-- Purely ADDITIVE: one new table, no changes to any existing table, no data
-- backfill. Nothing reads or writes it until an operator engages the switch.
--
-- DELIBERATELY NOT SEEDED. An absent row means NOT ENGAGED (payouts flow
-- normally) — see lib/escrow/kill-switch.ts. Seeding a `default` row here
-- would be harmless but pointless; the CLI upserts it on first engage.

-- CreateTable
CREATE TABLE "EscrowKillSwitch" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "engaged" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "engagedBy" TEXT,
    "engagedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowKillSwitch_pkey" PRIMARY KEY ("id")
);

-- Row Level Security — MANDATORY for every table created after the
-- 20260717000000 baseline (docs/SECURITY.md §"New tables MUST get RLS";
-- enforced by prisma/__tests__/rls-new-table-guard.test.ts). The baseline's
-- catalog-driven scan ran at ITS apply time and cannot cover a table created
-- later, so without this the switch would deploy RLS-DISABLED and be readable
-- — and writable — through the Supabase anon PostgREST API. For a table whose
-- entire purpose is stopping money movement, an unauthenticated writer is the
-- worst possible outcome: it would let anyone halt every creator payout, or
-- quietly un-halt one during an incident.
--
-- No policies are created, which is deliberate: RLS with zero policies denies
-- everything to non-superuser/non-owner roles. The app and worker connect as
-- the table owner and bypass RLS, which is exactly the access this needs.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'EscrowKillSwitch');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'EscrowKillSwitch'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'EscrowKillSwitch'); END IF;
END $$;
