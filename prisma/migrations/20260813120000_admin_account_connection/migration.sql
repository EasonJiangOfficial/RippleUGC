-- "AdminAccountConnection" — WHO connected a BOOSTED campaign's posting account.
--
-- ⚠️⚠️ WRITTEN, NOT APPLIED. Nobody has run this against any database, exactly
-- like 20260809120000_v2_pricing_ladder and 20260810120000_campaign_boosted_at
-- which it sits on top of. It is committed so the table exists in version
-- control alongside the code that reads it. Until an operator runs
-- `prisma migrate deploy`, every query against this table fails at the
-- database — and every caller in lib/connected-account/admin-connect.ts
-- absorbs that and falls back to CREATOR-CONNECTED, which is the pre-feature
-- behaviour. Nothing degrades for a normal campaign.
--
-- HAND-WRITTEN. `prisma migrate dev` was NEVER run to author this file: the
-- repo-root `.env.local` points at the PRODUCTION database, so `migrate dev`
-- (or `db push`, or `migrate reset`) from a dev machine would mutate
-- production. See prisma/migrations/README.md.
--
-- ─── WHY A NEW TABLE AND NOT TWO COLUMNS ON "ConnectedAccount" ────────────
-- This is the containment property of the whole feature, expressed in DDL.
--
-- Attribution obviously "belongs" on the account: connectedByAdminId,
-- adminConnectedAt. That shape is WRONG HERE for one reason that outweighs the
-- modelling argument entirely — the deploy window. Migrations in this repo are
-- written by an agent and applied by the owner, by hand, later. So there is
-- always an interval in which the code is live and the column is not. Prisma's
-- DEFAULT SELECT enumerates every scalar column of a model, so on the day this
-- merged, a `ConnectedAccount` with two undeployed columns would make
-- `prisma.connectedAccount.findMany()` throw P2022 — in the accounts page, the
-- publish path, the pay cycles, the sync jobs, everywhere. 195 campaigns and
-- every connected account in production would break to add an audit field to a
-- feature that applies to ZERO of them (all 195 are NORMAL; `fulfilment`
-- shipped with @default(NORMAL) and no backfill).
--
-- A separate table has exactly one reader — lib/connected-account/admin-connect.ts
-- — and that module treats "table missing" as "nothing is admin-connected",
-- which is the truth. The blast radius of applying this late is zero.
--
-- ─── NO FOREIGN KEYS, DELIBERATELY ────────────────────────────────────────
-- "connectedAccountId", "campaignId", "creatorUserId" and "connectedByAdminId"
-- are BARE ids with no REFERENCES clause, the same choice
-- `SocialAccountFingerprint."firstUserId"` makes and for the same reason: an
-- AUDIT RECORD MUST OUTLIVE THE THING IT AUDITS. With a FK + ON DELETE CASCADE,
-- deleting the connected account (or the admin's own user row) would erase the
-- only evidence that an admin reached into a creator's campaign. With FK +
-- RESTRICT it would instead BLOCK an ordinary account disconnect. Neither is
-- acceptable for an attribution table, so it carries no constraint at all and
-- accepts that a row may name an id that no longer resolves.
--
-- A second, smaller consequence: with no FK this table can be created in any
-- order relative to "ConnectedAccount"/"Campaign"/"User", so it cannot deadlock
-- or fail a replay on a partially-built schema.
--
-- ─── ADDITIVE ONLY. NOTHING IS BACKFILLED, AND THERE IS NOTHING TO BACKFILL ─
-- Zero campaigns in production are BOOSTED, so zero accounts have ever been
-- admin-connected. An empty table is the complete and correct answer for the
-- entire existing population. A backfill here would be a fabricated audit
-- trail — rows asserting that an admin connected something they did not.
--
-- ─── APPLY ORDER ──────────────────────────────────────────────────────────
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order. 20260813120000 sorts after 20260812120000_editor_tax_forms and after
-- both boosted migrations. It creates a brand-new table and ALTERS nothing, so
-- the chain still replays from an EMPTY database regardless of what came
-- before. Do not rename this directory to anything that sorts earlier.
--
-- ─── IDEMPOTENT + LOCK-FREE ───────────────────────────────────────────────
-- CREATE TABLE IF NOT EXISTS / CREATE UNIQUE INDEX IF NOT EXISTS so it can be
-- re-applied to a scratch database that already has it. It touches no existing
-- table, so it takes no lock on anything a live request could be using.

CREATE TABLE IF NOT EXISTS "AdminAccountConnection" (
  "id"                 TEXT         NOT NULL,
  "connectedAccountId" TEXT         NOT NULL,
  "campaignId"         TEXT         NOT NULL,
  "creatorUserId"      TEXT         NOT NULL,
  "connectedByAdminId" TEXT         NOT NULL,
  "connectedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "detachedAt"         TIMESTAMP(3),
  "detachedByAdminId"  TEXT,
  "note"               TEXT,

  CONSTRAINT "AdminAccountConnection_pkey" PRIMARY KEY ("id")
);

-- One row per (account, campaign). The admin attach UPSERTs on this, so a
-- repeated bind re-stamps the actor instead of accumulating duplicate audit
-- rows, while a move to a DIFFERENT boosted campaign still records separately.
CREATE UNIQUE INDEX IF NOT EXISTS "AdminAccountConnection_connectedAccountId_campaignId_key"
  ON "AdminAccountConnection" ("connectedAccountId", "campaignId");

-- "which accounts did an admin bind to THIS campaign" — the admin surface's read.
CREATE INDEX IF NOT EXISTS "AdminAccountConnection_campaignId_idx"
  ON "AdminAccountConnection" ("campaignId");

-- "what was ever admin-connected for THIS creator" — the support answer to
-- "why can't I change my account".
CREATE INDEX IF NOT EXISTS "AdminAccountConnection_creatorUserId_idx"
  ON "AdminAccountConnection" ("creatorUserId");

-- "everything THIS admin did" — the reason the column exists at all.
CREATE INDEX IF NOT EXISTS "AdminAccountConnection_connectedByAdminId_idx"
  ON "AdminAccountConnection" ("connectedByAdminId");

-- ═══ ROW LEVEL SECURITY (REQUIRED — docs/SECURITY.md) ═════════════════════
-- The catalog-wide RLS enablement in 20260717000000_baseline ran its
-- `pg_tables WHERE rowsecurity = false` scan at ITS apply time — BEFORE this
-- migration exists — and Prisma runs each migration exactly once. Without this
-- block the table would deploy with RLS DISABLED and be exposed through the
-- Supabase anon PostgREST API. `prisma/__tests__/rls-new-table-guard.test.ts`
-- is the sentinel that refuses to let a post-baseline CREATE TABLE ship
-- without it, and it caught this one.
--
-- WHAT AN ANON READ WOULD LEAK HERE: the internal user ids of every admin who
-- has acted on a creator's campaign, paired with the creator they acted on and
-- when. That is an operational map of who has privileged reach over whom —
-- exactly the thing an attacker enumerates before phishing an admin. An anon
-- WRITE would be worse: forging a row would fabricate an audit trail, which
-- defeats the only purpose this table has.
--
-- Copies the baseline's role-existence-guarded idiom VERBATIM (see
-- 20260812120000_editor_tax_forms): ENABLE ROW LEVEL SECURITY always runs,
-- while the belt-and-suspenders REVOKEs are guarded on `anon`/`authenticated`
-- existence so a plain Postgres (docker/CI, a fresh non-Supabase DB) where
-- those roles are absent still replays cleanly via `migrate deploy`.
--
-- No POLICY is created, deliberately: with RLS enabled and no policy, the table
-- is readable ONLY by the owner/bypassrls role the app connects as. Every
-- legitimate access goes through the Next Prisma client, which does exactly
-- that. A policy would be a second, weaker door.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
  t text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  FOREACH t IN ARRAY ARRAY['AdminAccountConnection'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', t);
    END IF;
    IF has_auth THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', t);
    END IF;
  END LOOP;
END $$;
