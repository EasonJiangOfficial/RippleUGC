-- Hyper Credits (Ripple V2) — the credit ledger foundation.
--
-- HAND-WRITTEN. `prisma migrate dev` was NEVER run to author this file: the
-- repo-root `.env.local` points at the PRODUCTION database, so `migrate dev`
-- (or `db push`, or `migrate reset`) from a dev machine would mutate
-- production. The DDL below was cross-checked against
--   prisma migrate diff --from-schema-datamodel <schema@f152dc36> \
--                       --to-schema-datamodel  prisma/schema.prisma --script
-- (a pure file-to-file diff — it opens NO database connection), then made
-- idempotent and given RLS + CHECK constraints by hand.
--
-- ─── APPLY ORDER (prisma/__tests__/migration-apply-order.adversarial.test.ts) ──
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order, NOT merge order. `20260730000000_hyper_credits` sorts strictly AFTER
-- the current last migration `20260729211017_attach_org_resources`, and the
-- only table it REFERENCEs that it does not itself CREATE is "User", which the
-- 2026-07-17 baseline creates. So the chain still replays from an EMPTY
-- database. This is the exact invariant #1167 restored — do not rename this
-- directory to anything that sorts earlier.
--
-- ─── WHY EVERY STATEMENT IS IDEMPOTENT ────────────────────────────────────
-- Not strictly required for a brand-new migration, but this file lives on a
-- long-lived local branch (`v2/credits-ledger`) that will be applied to
-- scratch/dev databases repeatedly while the rest of the V2 epic is built.
-- Postgres has NO `CREATE TYPE IF NOT EXISTS` and NO `ADD CONSTRAINT IF NOT
-- EXISTS`, so those two are guarded on the catalog by hand (DO blocks below);
-- everything else uses a native `IF NOT EXISTS`.
--
-- ─── NOT-SCHEMA-REPRESENTABLE OBJECTS CREATED HERE ────────────────────────
-- The three CHECK constraints at the bottom are invisible to Prisma's
-- introspection/diff (so they cause NO drift), which also means a future
-- regeneration of `20260717000000_baseline` MUST re-append them by hand — see
-- prisma/migrations/README.md §"Non-schema-representable objects". They are
-- the last line of defence that survives a future code path bypassing
-- lib/credits/ entirely.

-- ════════════════════════════════════════════════════════════════════════
-- 1) Enums. Postgres has no CREATE TYPE IF NOT EXISTS — guard on pg_type.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CreditAccountStatus') THEN
    CREATE TYPE "CreditAccountStatus" AS ENUM ('ACTIVE', 'FROZEN');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CreditEntryType') THEN
    CREATE TYPE "CreditEntryType" AS ENUM ('GRANT', 'TOPUP', 'DEBIT', 'REFUND', 'EXPIRY', 'ADJUSTMENT');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CreditCycleEventKind') THEN
    CREATE TYPE "CreditCycleEventKind" AS ENUM ('GRANT', 'EXPIRY');
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 2) Plan.LITE — the V2 entry tier.
--
-- TRANSACTIONAL RESTRICTION, handled: `prisma migrate deploy` runs each
-- migration.sql inside ONE transaction. On PostgreSQL 12+ `ALTER TYPE ... ADD
-- VALUE` IS permitted inside a transaction block, but the newly added value
-- CANNOT BE USED until that transaction commits. This migration therefore
-- never references 'LITE' anywhere below — no column default, no backfill, no
-- CHECK, no WHERE. (Same pattern and same note as the existing
-- 20260722120000_per_creator_payout_rail / 20260723070000_pay_cycle_status_held
-- migrations, so the deployed Postgres is known to be 12+.) On pre-12 this
-- statement would have to be split into its own migration; that is not this
-- database.
--
-- `IF NOT EXISTS` makes the re-apply a no-op. `BEFORE 'PRO'` places LITE in
-- the same position it occupies in schema.prisma, so the database's enum sort
-- order matches the declared order (LITE < PRO < MAX) instead of appending it
-- after ADMIN. Prisma's own differ emitted the unpositioned form, i.e. it does
-- not compare position — so `BEFORE` is safe either way and strictly tidier.
--
-- Behaviour today: ZERO. No User row holds LITE, no code reads it. It exists
-- only so the LATER tier-restructure unit can reference it.
-- ════════════════════════════════════════════════════════════════════════
ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE' BEFORE 'PRO';

-- ════════════════════════════════════════════════════════════════════════
-- 3) Tables.
-- ════════════════════════════════════════════════════════════════════════

-- CreateTable
CREATE TABLE IF NOT EXISTS "CreditAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "balanceCredits" INTEGER NOT NULL DEFAULT 0,
    "currentCycleKey" TEXT,
    "lifetimeGrantedCredits" BIGINT NOT NULL DEFAULT 0,
    "lifetimeSpentCredits" BIGINT NOT NULL DEFAULT 0,
    "status" "CreditAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "creditAccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "CreditEntryType" NOT NULL,
    "amountCredits" INTEGER NOT NULL,
    "balanceAfterCredits" INTEGER NOT NULL,
    "rateVersion" INTEGER NOT NULL,
    "action" TEXT,
    "unitCount" INTEGER,
    "cycleKey" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "memo" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CreditCycleEvent" (
    "id" TEXT NOT NULL,
    "creditAccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "cycleKey" TEXT NOT NULL,
    "kind" "CreditCycleEventKind" NOT NULL,
    "creditsApplied" INTEGER NOT NULL,
    "ledgerEntryId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditCycleEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CreditKillSwitch" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "engaged" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "engagedBy" TEXT,
    "engagedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditKillSwitch_pkey" PRIMARY KEY ("id")
);

-- ════════════════════════════════════════════════════════════════════════
-- 4) Indexes.
-- ════════════════════════════════════════════════════════════════════════

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CreditAccount_userId_key" ON "CreditAccount"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditAccount_status_idx" ON "CreditAccount"("status");

-- CreateIndex — THE re-post guard. A retried scheduler/cron/worker re-derives
-- the same key and the duplicate insert is refused (P2002), which
-- lib/credits/ledger.ts turns into a no-op replay ack.
CREATE UNIQUE INDEX IF NOT EXISTS "CreditLedgerEntry_idempotencyKey_key" ON "CreditLedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditLedgerEntry_creditAccountId_createdAt_idx" ON "CreditLedgerEntry"("creditAccountId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditLedgerEntry_userId_createdAt_idx" ON "CreditLedgerEntry"("userId", "createdAt");

-- CreateIndex — backs the refund bound (SUM of DEBIT/REFUND per reference).
CREATE INDEX IF NOT EXISTS "CreditLedgerEntry_creditAccountId_refType_refId_idx" ON "CreditLedgerEntry"("creditAccountId", "refType", "refId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditLedgerEntry_type_idx" ON "CreditLedgerEntry"("type");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditLedgerEntry_creditAccountId_cycleKey_idx" ON "CreditLedgerEntry"("creditAccountId", "cycleKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CreditCycleEvent_idempotencyKey_key" ON "CreditCycleEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditCycleEvent_creditAccountId_createdAt_idx" ON "CreditCycleEvent"("creditAccountId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditCycleEvent_userId_cycleKey_idx" ON "CreditCycleEvent"("userId", "cycleKey");

-- CreateIndex — THE structural per-cycle guard: a retried monthly cron cannot
-- double-grant even if it invents a fresh idempotencyKey.
CREATE UNIQUE INDEX IF NOT EXISTS "CreditCycleEvent_creditAccountId_cycleKey_kind_key" ON "CreditCycleEvent"("creditAccountId", "cycleKey", "kind");

-- ════════════════════════════════════════════════════════════════════════
-- 5) Foreign keys — all ON DELETE RESTRICT, so credit history can never be
--    cascaded away by deleting a User or a CreditAccount. Postgres has no
--    `ADD CONSTRAINT IF NOT EXISTS`, so each is guarded on pg_constraint,
--    matched on (conname, conrelid) because constraint names are unique per
--    TABLE not per schema. to_regclass (not ::regclass) so a missing table
--    yields NULL instead of raising.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditAccount_userId_fkey'
      AND conrelid = to_regclass('public."CreditAccount"')
  ) THEN
    ALTER TABLE "CreditAccount" ADD CONSTRAINT "CreditAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditLedgerEntry_creditAccountId_fkey'
      AND conrelid = to_regclass('public."CreditLedgerEntry"')
  ) THEN
    ALTER TABLE "CreditLedgerEntry" ADD CONSTRAINT "CreditLedgerEntry_creditAccountId_fkey" FOREIGN KEY ("creditAccountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditCycleEvent_creditAccountId_fkey'
      AND conrelid = to_regclass('public."CreditCycleEvent"')
  ) THEN
    ALTER TABLE "CreditCycleEvent" ADD CONSTRAINT "CreditCycleEvent_creditAccountId_fkey" FOREIGN KEY ("creditAccountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 6) CHECK constraints — Prisma cannot express these, and is blind to them
--    (so they cause NO `migrate diff` drift). They enforce at the DATABASE
--    level the three invariants lib/credits/ledger.ts enforces in code, so
--    they still hold if some future path writes these tables directly.
--    RE-APPEND THESE BY HAND if the baseline is ever regenerated.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  -- No overdraft, ever. There is no auto-purchase and no negative balance;
  -- an insufficient balance BLOCKS the schedule instead.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditAccount_balance_nonneg'
      AND conrelid = to_regclass('public."CreditAccount"')
  ) THEN
    ALTER TABLE "CreditAccount" ADD CONSTRAINT "CreditAccount_balance_nonneg"
      CHECK ("balanceCredits" >= 0);
  END IF;

  -- Per-type sign rule (also enforced in validateEntryShape): a positive
  -- DEBIT or a negative GRANT is a caller bug, not a balance to apply. Also
  -- forbids a zero-amount entry outright — a no-op line is never appended.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditLedgerEntry_amount_sign_by_type'
      AND conrelid = to_regclass('public."CreditLedgerEntry"')
  ) THEN
    ALTER TABLE "CreditLedgerEntry" ADD CONSTRAINT "CreditLedgerEntry_amount_sign_by_type"
      CHECK (
        ("type" IN ('GRANT', 'TOPUP', 'REFUND') AND "amountCredits" > 0)
        OR ("type" IN ('DEBIT', 'EXPIRY') AND "amountCredits" < 0)
        OR ("type" = 'ADJUSTMENT' AND "amountCredits" <> 0)
      );
  END IF;

  -- A cycle event applies a MAGNITUDE (credits granted, or credits swept
  -- away). Zero is legal and load-bearing: it is how an expiry of an
  -- already-empty balance records that it ran without appending a ledger row.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'CreditCycleEvent_credits_nonneg'
      AND conrelid = to_regclass('public."CreditCycleEvent"')
  ) THEN
    ALTER TABLE "CreditCycleEvent" ADD CONSTRAINT "CreditCycleEvent_credits_nonneg"
      CHECK ("creditsApplied" >= 0);
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 7) Row-Level Security. MANDATORY for every post-baseline table — the
--    baseline's catalog-driven RLS scan ran at ITS apply time and cannot
--    cover tables created later, so a new table would otherwise deploy with
--    RLS DISABLED and be exposed through the Supabase anon PostgREST API.
--    See docs/SECURITY.md and prisma/__tests__/rls-new-table-guard.test.ts.
--    Already idempotent: ENABLE on an RLS-enabled table is a no-op, and
--    REVOKE of a privilege that is not held is a no-op.
-- ════════════════════════════════════════════════════════════════════════
-- Named one table per statement (not a loop) so the static guard can SEE each
-- table by name on the same statement as ENABLE ROW LEVEL SECURITY.
ALTER TABLE "public"."CreditAccount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."CreditLedgerEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."CreditCycleEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."CreditKillSwitch" ENABLE ROW LEVEL SECURITY;

-- The REVOKEs must be role-guarded: `anon`/`authenticated` exist only on
-- Supabase, and the chain must also replay on a plain Postgres (the shadow
-- database, the integration harness, a clean-room rebuild). This is the exact
-- defect that broke empty-replay before the 2026-07-17 baseline — the old
-- `enable_rls_*` migrations REVOKEd from roles that do not exist there.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['CreditAccount', 'CreditLedgerEntry', 'CreditCycleEvent', 'CreditKillSwitch'] LOOP
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
