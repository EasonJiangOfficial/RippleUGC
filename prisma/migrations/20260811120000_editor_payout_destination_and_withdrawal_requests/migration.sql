-- Ripple V2 — THE EDITOR'S OWN PAYOUT DESTINATION, AND THE WITHDRAWAL *ASK*.
--
-- ⚠️ HAND-WRITTEN AND NOT APPLIED ANYWHERE. There is no database in this
-- worktree; this file was never run against Postgres. It is additive-only
-- (two brand-new tables, no ALTER of an existing one, no backfill) and uses
-- IF NOT EXISTS throughout.
--
-- ═══ WHAT THE OWNER ASKED FOR ══════════════════════════════════════════════
-- 2026-08-09, verbatim: "dont make it automatically then just have it send a
-- notification to my email, have them input their paypal email though".
-- Earlier the same day: "minimum threshold is 10 credits" — and 1 credit is
-- $1.00 = 100 cents (lib/credits/cash-value.ts), so the floor is 1000 cents.
--
-- NOTHING BELOW MOVES MONEY. `EditorEarning` is not touched by this migration
-- and not written by the lane that uses these tables; `EDITOR_PAYOUT_ENABLED`
-- and lib/editor/payout.ts are unchanged and still have exactly one (admin)
-- caller. An editor RAISES A ROW, the owner is emailed, the owner pays by hand.
--
-- ═══ WHAT THIS MIGRATION DELIBERATELY DOES *NOT* DO ════════════════════════
-- It does NOT widen `EditorEarning_status_allowed`, and it does not add an
-- in-flight status. Marking a withdrawal SETTLED does not flip the underlying
-- earnings to PAID, because `EditorEarning_paid_requires_provenance` requires a
-- NON-NULL `payoutProviderId` on a PAID row and
-- `EditorEarning_payoutProviderId_key` is UNIQUE — so one hand-made PayPal
-- reference cannot legally stamp the N earnings a single withdrawal covers.
-- Making that flip possible is a separate, separately-reviewed constraint
-- change; see the report and lib/editor/withdrawal.ts's header.

-- ─── (1) The editor's payout destination. One row per editor user. ──────────
-- Encrypted at rest with AES-256-GCM through lib/encrypt.ts (the one crypto
-- path; .semgrep/rippleugc.yml's token-crypto-bypass rule enforces it). The
-- masked copy is the ONLY form a browser-facing response may carry.
CREATE TABLE IF NOT EXISTS "EditorPayoutAccount" (
  "id"                   TEXT NOT NULL,
  "userId"               TEXT NOT NULL,
  "paypalEmailEncrypted" TEXT NOT NULL,
  "paypalEmailMasked"    TEXT NOT NULL,
  "version"              INTEGER NOT NULL DEFAULT 1,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EditorPayoutAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EditorPayoutAccount_userId_key"
  ON "EditorPayoutAccount" ("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorPayoutAccount_userId_fkey'
      AND conrelid = to_regclass('public."EditorPayoutAccount"')
  ) THEN
    ALTER TABLE "EditorPayoutAccount"
      ADD CONSTRAINT "EditorPayoutAccount_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  -- Neither column may be blank. A blank ciphertext would decrypt-throw at read
  -- time on a money destination; a blank mask would render as "no address set"
  -- next to a request that does have one.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorPayoutAccount_destination_present'
      AND conrelid = to_regclass('public."EditorPayoutAccount"')
  ) THEN
    ALTER TABLE "EditorPayoutAccount"
      ADD CONSTRAINT "EditorPayoutAccount_destination_present"
      CHECK (btrim("paypalEmailEncrypted") <> '' AND btrim("paypalEmailMasked") <> '');
  END IF;
END
$$;

-- ─── (2) The withdrawal ASK. ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "EditorWithdrawalRequest" (
  "id"                   TEXT NOT NULL,
  "editorUserId"         TEXT NOT NULL,
  "amountCents"          INTEGER NOT NULL,
  "currency"             TEXT NOT NULL DEFAULT 'USD',
  "status"               TEXT NOT NULL DEFAULT 'REQUESTED',
  "paypalEmailEncrypted" TEXT NOT NULL,
  "paypalEmailMasked"    TEXT NOT NULL,
  "destinationVersion"   INTEGER NOT NULL,
  "requestedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAt"            TIMESTAMP(3),
  "settledByUserId"      TEXT,
  "settlementNote"       TEXT,
  "cancelledAt"          TIMESTAMP(3),
  "cancelReason"         TEXT,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EditorWithdrawalRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "EditorWithdrawalRequest_editorUserId_status_idx"
  ON "EditorWithdrawalRequest" ("editorUserId", "status");
CREATE INDEX IF NOT EXISTS "EditorWithdrawalRequest_status_requestedAt_idx"
  ON "EditorWithdrawalRequest" ("status", "requestedAt");

-- ═══ THE INVARIANT THIS WHOLE FEATURE RESTS ON ═════════════════════════════
-- ONE OPEN REQUEST PER EDITOR, ENFORCED HERE AND NOT IN A HANDLER.
--
-- An editor double-clicking "withdraw" lands in two request threads. Both read
-- "no open request", both pass, both insert — and the owner gets TWO emails for
-- the SAME money and pays it twice BY HAND. That is strictly worse than a code
-- double-pay because no reconciliation job, no unique provider reference and no
-- CAS is watching a human's PayPal tab. A partial unique index makes the second
-- insert fail (P2002) no matter how the callers interleave.
--
-- Partial (status = 'REQUESTED') so SETTLED and CANCELLED history accumulates
-- freely — an editor withdraws many times over their life, just never twice at
-- once. Prisma cannot express a partial unique index, so this is raw SQL,
-- exactly as ReferralWithdrawal_one_in_flight_per_user_idx already is.
CREATE UNIQUE INDEX IF NOT EXISTS "EditorWithdrawalRequest_one_open_per_editor_idx"
  ON "EditorWithdrawalRequest" ("editorUserId")
  WHERE "status" = 'REQUESTED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_editorUserId_fkey'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_editorUserId_fkey"
      FOREIGN KEY ("editorUserId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  -- SetNull: deleting the admin who settled a request must never cascade away
  -- the record that the editor was paid.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_settledByUserId_fkey'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_settledByUserId_fkey"
      FOREIGN KEY ("settledByUserId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- Bounded vocabulary. Deliberately NOT the EditorEarning words: 'SETTLED'
  -- means "a human says he PayPal'd this", which is a different claim from
  -- EditorEarning's 'PAID' (= a provider accepted a send and the row carries
  -- its reference). Sharing the word would invite a false join.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_status_allowed'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_status_allowed"
      CHECK ("status" IN ('REQUESTED', 'SETTLED', 'CANCELLED'));
  END IF;

  -- The owner's floor, at the DATABASE. A handler bug, a script, or a future
  -- second writer cannot raise a request for less than 10 credits.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_meets_minimum'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_meets_minimum"
      CHECK ("amountCents" >= 1000);
  END IF;

  -- Terminal states carry their timestamp, and a REQUESTED row carries neither.
  -- Makes "has this been dealt with?" answerable from the row alone.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_terminal_requires_timestamp'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_terminal_requires_timestamp"
      CHECK (
        ("status" = 'REQUESTED'  AND "settledAt" IS NULL     AND "cancelledAt" IS NULL)
        OR
        ("status" = 'SETTLED'    AND "settledAt" IS NOT NULL AND "cancelledAt" IS NULL)
        OR
        ("status" = 'CANCELLED'  AND "cancelledAt" IS NOT NULL AND "settledAt" IS NULL)
      );
  END IF;

  -- Same non-blank rule as the account table: the SNAPSHOT is what the owner
  -- was shown, so an empty one would make the audit trail unreadable.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'EditorWithdrawalRequest_destination_present'
      AND conrelid = to_regclass('public."EditorWithdrawalRequest"')
  ) THEN
    ALTER TABLE "EditorWithdrawalRequest"
      ADD CONSTRAINT "EditorWithdrawalRequest_destination_present"
      CHECK (btrim("paypalEmailEncrypted") <> '' AND btrim("paypalEmailMasked") <> '');
  END IF;
END
$$;

-- ═══ ROW LEVEL SECURITY FOR BOTH NEW TABLES (REQUIRED — docs/SECURITY.md) ══
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration creates these tables — and Prisma runs each migration exactly once.
-- Without this block they would deploy with RLS DISABLED and be exposed via the
-- Supabase anon PostgREST API.
--
-- ⚠️ THAT WOULD BE UNUSUALLY BAD FOR *THESE* TABLES. Between them they hold
-- every editor's PayPal address (ciphertext + a mask that still reveals the
-- domain) and exactly how much money each one is owed — a PII leak and a
-- ready-made target list in one query. `EditorPayoutAccount` in particular is a
-- MONEY DESTINATION: a writable anon path to it would let anyone redirect an
-- editor's pay, which is worse than the read.
--
-- Copies the baseline's role-existence-guarded idiom VERBATIM (see
-- 20260723040000_progress_log_entries / 20260809120000_creator_reminders):
-- ENABLE ROW LEVEL SECURITY always runs, while the belt-and-suspenders REVOKEs
-- are guarded on `anon`/`authenticated` existence so a plain Postgres
-- (docker/CI, a fresh non-Supabase DB) where those roles are absent still
-- replays cleanly via `migrate deploy`.
--
-- No POLICY is created, deliberately: with RLS enabled and no policy, the table
-- is readable ONLY by the owner/bypassrls role the app connects as. Every
-- legitimate access in this feature goes through the Next/worker Prisma client,
-- which does exactly that. A policy would be a second, weaker door.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['EditorPayoutAccount', 'EditorWithdrawalRequest'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
