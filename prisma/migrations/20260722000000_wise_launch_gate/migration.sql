-- Wise production-launch foundation: rollout gate + kill switches + money-boundary
-- schema (WISE-DESIGN-SPEC.md §3.1, §3.5, §6). STRICTLY ADDITIVE — no column is
-- dropped or retyped; the legacy "wisePayoutsEnabled" column is KEPT (the Prisma
-- field is renamed to wiseAutoBatchEnabled via @map, so no column rename), its
-- DEFAULT is flipped to false (fail-closed launch posture), and the existing
-- seeded "default" row is EXPLICITLY set to the fail-closed state below.
--
-- Fail-closed seed (spec 3.1): ALL new Wise switches default OFF and the launch
-- allowlist defaults EMPTY (nobody launched). The explicit UPDATE at the end flips
-- the PRE-EXISTING default row's "wisePayoutsEnabled" from its old true value to
-- false — a DEFAULT change alone never rewrites existing rows, so without the
-- UPDATE the already-seeded row would keep automatic Wise batching ON.
--
-- NEVER run against a live DB by this unit — validated with `prisma validate` +
-- `prisma generate` only.

-- CreateEnum
CREATE TYPE "ProviderEnvironment" AS ENUM ('SANDBOX', 'LIVE');

-- CreateEnum
CREATE TYPE "WiseSpendReservationState" AS ENUM ('PENDING', 'COMMITTED', 'RELEASED');

-- CreateEnum
CREATE TYPE "PayoutDispatchState" AS ENUM ('PENDING', 'CLAIMED', 'DONE', 'FAILED');

-- AlterTable: SiteSettings — flip the legacy Wise batch switch DEFAULT to fail-closed
-- (column kept; Prisma field renamed to wiseAutoBatchEnabled via @map), and add the
-- global emergency-stop switch + the per-brand launch allowlist (both fail-closed).
ALTER TABLE "SiteSettings" ALTER COLUMN "wisePayoutsEnabled" SET DEFAULT false;
ALTER TABLE "SiteSettings"
  ADD COLUMN     "wiseAllSendsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN     "payoutLaunchAllowlist" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable: Payment — environment isolation (S4) + recipient binding (S5)
ALTER TABLE "Payment"
  ADD COLUMN     "providerEnvironment" "ProviderEnvironment",
  ADD COLUMN     "recipientFingerprint" TEXT,
  ADD COLUMN     "payoutInfoVersion" INTEGER;

-- AlterTable: PaymentTransaction — per-transaction binding (invariant 5)
ALTER TABLE "PaymentTransaction"
  ADD COLUMN     "providerEnvironment" "ProviderEnvironment",
  ADD COLUMN     "recipientFingerprint" TEXT,
  ADD COLUMN     "payoutInfoVersion" INTEGER,
  ADD COLUMN     "currency" TEXT;

-- AlterTable: PayCycle — CONNECT immutable-plan binding (G11)
ALTER TABLE "PayCycle"
  ADD COLUMN     "connectPlanDigest" TEXT,
  ADD COLUMN     "connectPlanJson" JSONB;

-- AlterTable: PaymentIntegration — Wise profile selection (G13) + PayPal OAuth
-- binding (S2, schema-only; feature deferred)
ALTER TABLE "PaymentIntegration"
  ADD COLUMN     "paypalOauthNonce" TEXT,
  ADD COLUMN     "paypalReferralId" TEXT,
  ADD COLUMN     "paypalOauthConsumedAt" TIMESTAMP(3),
  ADD COLUMN     "wiseProfileName" TEXT,
  ADD COLUMN     "wiseProfileType" TEXT;

-- CreateTable: WiseSpendReservation (durable per-brand spend reservation, spec 3.3)
CREATE TABLE "WiseSpendReservation" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "payCycleId" TEXT,
    "paymentId" TEXT,
    "amountCents" BIGINT NOT NULL,
    "state" "WiseSpendReservationState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "WiseSpendReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PayoutDispatch (transactional close→dispatch outbox, spec 3.2)
CREATE TABLE "PayoutDispatch" (
    "id" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "route" "PayCyclePayoutRoute" NOT NULL,
    "state" "PayoutDispatchState" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable: CreatorPayoutInfoHistory (payout-destination change audit, S1)
CREATE TABLE "CreatorPayoutInfoHistory" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "realAdminId" TEXT,
    "method" TEXT NOT NULL,
    "oldFingerprint" TEXT,
    "newFingerprint" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorPayoutInfoHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable: WiseReconciliationCursor (persisted sweep progress, spec 3.4)
CREATE TABLE "WiseReconciliationCursor" (
    "sweepName" TEXT NOT NULL,
    "cursor" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WiseReconciliationCursor_pkey" PRIMARY KEY ("sweepName")
);

-- CreateIndex
CREATE INDEX "WiseSpendReservation_brandId_state_idx" ON "WiseSpendReservation"("brandId", "state");

-- CreateIndex
CREATE INDEX "WiseSpendReservation_payCycleId_idx" ON "WiseSpendReservation"("payCycleId");

-- CreateIndex
CREATE INDEX "WiseSpendReservation_paymentId_idx" ON "WiseSpendReservation"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PayoutDispatch_payCycleId_key" ON "PayoutDispatch"("payCycleId");

-- CreateIndex
CREATE INDEX "PayoutDispatch_state_idx" ON "PayoutDispatch"("state");

-- CreateIndex
CREATE INDEX "CreatorPayoutInfoHistory_creatorId_brandId_idx" ON "CreatorPayoutInfoHistory"("creatorId", "brandId");

-- CreateIndex
CREATE INDEX "CreatorPayoutInfoHistory_brandId_idx" ON "CreatorPayoutInfoHistory"("brandId");

-- CreateIndex
CREATE INDEX "CreatorPayoutInfoHistory_createdAt_idx" ON "CreatorPayoutInfoHistory"("createdAt");

-- ─── Fail-closed seed of the EXISTING default row (spec 3.1, §8 preflight #2) ──
-- Both Wise switches OFF on the one seeded singleton. This is load-bearing: the
-- DEFAULT change above only affects rows inserted AFTER it, so the pre-existing
-- "default" row (which had wisePayoutsEnabled = true) must be explicitly flipped.
-- wiseAllSendsEnabled was created NOT NULL DEFAULT false so it is already false;
-- it is set here too so the fail-closed intent is explicit and replay-safe.
UPDATE "SiteSettings"
   SET "wisePayoutsEnabled" = false,
       "wiseAllSendsEnabled" = false
 WHERE "id" = 'default';

-- ─── Row Level Security for the 4 NEW tables (REQUIRED — prisma/__tests__/
-- rls-new-table-guard.test.ts + docs/SECURITY.md §"New tables MUST get RLS") ──
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its scan at ITS
-- apply time, BEFORE these tables existed, and Prisma runs each migration exactly
-- once — so each new public table must enable RLS in THIS migration or it deploys
-- with RLS DISABLED and is exposed via the Supabase anon PostgREST API.
--
-- Copies the role-existence-guarded idiom from 20260721000000_member_status_definitions
-- VERBATIM: ENABLE ROW LEVEL SECURITY (the catalog-observable control) always runs;
-- the belt-and-suspenders REVOKEs are guarded on anon/authenticated existence so a
-- plain Postgres (docker/CI, a fresh non-Supabase DB) where those roles are absent
-- still replays cleanly via `migrate deploy`. RLS with no policies = implicit deny
-- for those roles; the Prisma superuser has BYPASSRLS and is unaffected.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  tbl text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'WiseSpendReservation');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'WiseSpendReservation'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'WiseSpendReservation'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PayoutDispatch');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PayoutDispatch'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PayoutDispatch'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'CreatorPayoutInfoHistory');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'CreatorPayoutInfoHistory'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'CreatorPayoutInfoHistory'); END IF;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'WiseReconciliationCursor');
  IF has_anon THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'WiseReconciliationCursor'); END IF;
  IF has_auth THEN EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'WiseReconciliationCursor'); END IF;
END $$;
