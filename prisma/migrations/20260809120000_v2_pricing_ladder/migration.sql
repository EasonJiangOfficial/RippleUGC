-- Ripple V2 PRICING LADDER (owner 2026-08-08) — two schema changes, one deploy unit:
--   1. Campaign.fulfilment      — NORMAL ($0) vs BOOSTED ($25/month at the partner)
--   2. ScheduledPost.premiumRail — which fulfilment rail THIS post chose
--
-- ⚠️⚠️ WRITTEN, NOT APPLIED. Nobody has run this against any database. It is
-- committed so the column exists in version control alongside the code that
-- reads it, exactly as 20260730000000_hyper_credits committed `Plan.LITE` ahead
-- of its consumers. Until an operator runs `prisma migrate deploy`, ANY query
-- that selects or filters `Campaign."fulfilment"` will fail at the database —
-- see app/api/admin/usage/route.ts, which is the only reader and which catches
-- that failure and reports the roll-up as unavailable rather than 500ing.
--
-- HAND-WRITTEN. `prisma migrate dev` was NEVER run to author this file: the
-- repo-root `.env.local` points at the PRODUCTION database, so `migrate dev`
-- (or `db push`, or `migrate reset`) from a dev machine would mutate
-- production. See prisma/migrations/README.md.
--
-- ─── WHY THIS MIGRATION IS THE POINT OF THE WHOLE UNIT ────────────────────
-- Before it, EVERY campaign was implicitly fulfilled by the partner's phone
-- farm, at $25/month each, with no counter and no charge anywhere in the
-- product. 195 campaigns exist in production and two creators run eight apiece.
-- The column splits that population in two so the recurring cost becomes
-- OPT-IN: a NORMAL campaign is API posting and costs $0.
--
-- ─── THE DEFAULT IS THE SAFETY PROPERTY. DO NOT ADD A BACKFILL. ───────────
-- `DEFAULT 'NORMAL'` on ADD COLUMN is what puts all 195 existing rows on the
-- free side without a single UPDATE. There is deliberately NO data migration
-- here and there must never be one that writes 'BOOSTED': guessing which
-- existing campaigns "look boosted" would enrol live customers in a $25/month
-- cost they never asked for and never agreed to pay for. Boosting is an
-- explicit, purchased act (a $49/month add-on) and the only writer of 'BOOSTED'
-- must be that purchase flow.
--
-- ─── APPLY ORDER ──────────────────────────────────────────────────────────
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order. 20260809120000 sorts strictly after 20260808160000_user_hidden_member_blocks,
-- the current last migration, and the only table it touches ("Campaign") is
-- created by the 2026-07-17 baseline. The chain still replays from an EMPTY
-- database. Do not rename this directory to anything that sorts earlier.
--
-- ─── IDEMPOTENT ───────────────────────────────────────────────────────────
-- Postgres has no `CREATE TYPE IF NOT EXISTS`, so the enum is guarded on the
-- catalog by hand; the column uses the native `IF NOT EXISTS`. Both so this can
-- be re-applied to a scratch/dev database that already has it.

-- ════════════════════════════════════════════════════════════════════════
-- 1) The enum.
-- ════════════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CampaignFulfilment') THEN
    CREATE TYPE "CampaignFulfilment" AS ENUM ('NORMAL', 'BOOSTED');
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════
-- 2) The column.
--
-- NOT NULL with a DEFAULT, in ONE statement. On PostgreSQL 11+ that is a
-- metadata-only change — no table rewrite and no long ACCESS EXCLUSIVE lock —
-- so it is safe on a live "Campaign" table. (The deployed Postgres is known to
-- be 12+; see 20260730000000_hyper_credits, which relies on transactional
-- `ALTER TYPE ... ADD VALUE`.)
--
-- Every existing row therefore becomes NORMAL, i.e. $0/month, with no UPDATE.
-- ════════════════════════════════════════════════════════════════════════
ALTER TABLE "Campaign"
  ADD COLUMN IF NOT EXISTS "fulfilment" "CampaignFulfilment" NOT NULL DEFAULT 'NORMAL';

-- ════════════════════════════════════════════════════════════════════════
-- 3) A PARTIAL index on the boosted rows only.
--
-- Every read of this column asks the same question — "which campaigns are
-- BOOSTED?" — for the per-creator entitlement check and for the admin cost
-- roll-up. A partial index is the right shape twice over: it stays tiny
-- (boosted campaigns are the rare case, and are metered precisely because they
-- are expensive), and it cannot be chosen for the overwhelmingly common
-- `fulfilment = 'NORMAL'` scan where it would be useless.
--
-- NOT `CONCURRENTLY`: `prisma migrate deploy` runs each file in ONE
-- transaction and CREATE INDEX CONCURRENTLY cannot run inside one. On a
-- 195-row table the plain form takes microseconds. See
-- prisma/__tests__/manual-sql-concurrent-index.test.ts for the repo's rule here.
-- ════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS "Campaign_fulfilment_boosted_idx"
  ON "Campaign" ("userId")
  WHERE "fulfilment" = 'BOOSTED';

-- ════════════════════════════════════════════════════════════════════════
-- 4) ScheduledPost.premiumRail — WHICH RAIL THIS POST CHOSE.
--
-- FALSE = the API rail (Post-for-Me): free, every plan, bounded only by
-- `PLAN_LIMITS[plan].postsPerDay`. TRUE = the PREMIUM rail: the partner warms
-- the accounts up and posts by hand, at 2 credits and $1.20 of real cost.
--
-- ⚠️ THE DEFAULT PUTS EVERY EXISTING ROW ON THE FREE RAIL, which is not merely
-- safe but CORRECT: the premium rail did not exist when those posts were
-- created, and none of them was charged for it. No backfill, ever.
--
-- ⚠️ WHY A PERSISTED COLUMN AND NOT JUST THE IN-FLIGHT INTENT. Four paths mint
-- a publish job for an ALREADY-EXISTING row — brand approval, release-from-hold,
-- reschedule and managed dispatch — and every one of them re-resolves the
-- destination from the ROW. Without this column they would each silently
-- downgrade an opted-in post back to the API rail, after the creator had already
-- paid 2 credits for the partner one.
--
-- Same NOT NULL + DEFAULT in one statement as section 2: metadata-only on
-- PostgreSQL 11+, so no rewrite and no long lock on a live "ScheduledPost".
--
-- NO INDEX. Unlike `fulfilment`, nothing queries BY this column: it is read
-- per-row alongside the rest of a post that has already been located by id.
-- An index would be pure write cost on the hottest table in the schema.
-- ════════════════════════════════════════════════════════════════════════
ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "premiumRail" BOOLEAN NOT NULL DEFAULT false;
