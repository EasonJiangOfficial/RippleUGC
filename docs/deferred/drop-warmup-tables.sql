-- The warmup teardown, deferred out of the V2 launch deploy.
-- Promote with: docs/deferred/README.md

-- ══ from 20260808170000_delete_in_app_warmup_product ══
-- ══════════════════════════════════════════════════════════════════════════════
-- DELETE THE IN-APP WARMUP PRODUCT (owner directive, 2026-08-08)
-- ══════════════════════════════════════════════════════════════════════════════
--
-- ⚠️⚠️ NOT APPLIED TO ANY DATABASE BY THE UNIT THAT WROTE IT. Written and
-- reviewed only. The repo-root `.env.local` points at the PRODUCTION database,
-- so `prisma migrate dev` / `db push` / `migrate reset` from a dev machine would
-- mutate production; this file was authored BY HAND against
-- `prisma/schema.prisma` and never executed. It opens no connection.
--
-- ⚠️ THIS MIGRATION IS DESTRUCTIVE AND IRREVERSIBLE. It DROPs four tables, one
-- enum and three columns. Read the row-count evidence below before applying.
--
-- ─── WHY ──────────────────────────────────────────────────────────────────────
-- Owner, verbatim (2026-08-08): "by autowarmup now I mean my partner warming up
-- with his phone farm, not the old autowarmup feature, that should be eliminated
-- for good".
--
-- The in-app warmup product had three layers, all removed in the same commit:
--   1. an automated browser BOT (Patchright) that liked/followed/scrolled around
--      each publish — engine stripped 2026-07-12, gates + flag + queue removed now;
--   2. a HUMAN VA warmup queue — `WarmupTask` (one row per account per UTC day,
--      worked off /va/warmup) and `VaWarmupTask` (PRE/POST blocks per managed
--      post, worked off the /va/today runsheet + an iCal feed);
--   3. a PAID ADD-ON — `WarmupEntitlement`, its own Stripe subscription.
-- "Warmup" now means the PARTNER'S PHONE FARM: external fulfilment, no in-app
-- code, billed with the post on the premium credit rail. See the full tombstone
-- in `lib/posts/warmup-gate.ts`.
--
-- ─── ROW-COUNT EVIDENCE (READ THIS BEFORE APPLYING) ───────────────────────────
-- Verified READ-ONLY against PRODUCTION on 2026-08-08, immediately before the
-- code deletion:
--
--     WarmupEntitlement   0 rows   (active paid add-ons: 0)
--     WarmupTask          0 rows
--     VaWarmupTask        0 rows
--
-- Zero users, zero revenue, zero data. No migration of live data, nobody to
-- notify, no refunds owed.
--
-- ⚠️ `VaTrendAlert` WAS **NOT** IN THAT VERIFICATION. It is dropped here because
-- every row it can hold is a warmup alert — its only four `alertType` values were
-- VA_WARMUP_BACKLOG / VA_WARMUP_SLOW / VA_WARMUP_STRONG / VA_QUEUE_CLEARED, each
-- a threshold over `WarmupTask` counts (which are all zero). It is a DERIVED
-- alerts table: no user content, no money, regenerable by definition. Even so,
-- CONFIRM ITS COUNT before applying:
--
--     SELECT count(*) FROM "VaTrendAlert";
--
-- ─── WHAT IS DELIBERATELY **NOT** DROPPED ─────────────────────────────────────
--   • `VaAssignment` — the VA↔creator mapping. It is NOT warmup: ~50 non-warmup
--     modules read it (approval queue, ultra dispatch + ops panel, editor
--     assignments, campaign capacity, seat conflicts, drive import holds,
--     messaging, notifications, plan status). Deleting it would delete the VA
--     managed product, which the owner did not ask for.
--   • `VaProfile` and its shift/timezone columns — the posting-grid scheduler
--     still anchors slot spacing and capacity to them.
--   • `EngagementSession` / `EngagementAction` — the BOT'S SESSION HISTORY. Their
--     producer and consumer died in the 2026-07-12 Tier B strip, but their
--     production row counts were NOT verified, and `/posts/[id]` still renders
--     any stored recordings. Dropping them is a separate, separately-evidenced
--     change.
--   • `ConnectedAccount.browserCookies` / `cookieLinkedAt` / `cookieExpiresAt` /
--     `proxyUrl` / `fingerprintSeed` — the bot's ENCRYPTED CREDENTIALS. A dense
--     set of leak guards (.semgrep/rippleugc.yml,
--     lib/connected-account/forbidden-response-fields.ts, ~8 credential-sentinel
--     route tests) exists to prove these never reach a client; removing the
--     columns removes those guards' subject. `/api/accounts/[id]/cookies` also
--     still reads/writes them.
--
-- ─── APPLY ORDER ──────────────────────────────────────────────────────────────
-- `prisma migrate deploy` applies migrations in DIRECTORY-NAME (lexicographic)
-- order, NOT merge order. `20260808170000_...` sorts strictly AFTER every
-- existing migration (currently last: `20260808160000_user_hidden_member_blocks`)
-- and after `20260717000000_baseline`, which CREATEs all four tables, the enum
-- and the three columns dropped below. The chain therefore still replays from an
-- EMPTY database. Do not rename this directory to anything that sorts earlier.
--
-- ─── LOCKING ──────────────────────────────────────────────────────────────────
-- No `CONCURRENTLY` here, so this belongs in `prisma/migrations/` rather than
-- `prisma/manual/`. `DROP TABLE` takes an ACCESS EXCLUSIVE lock, but only on
-- tables that are empty and unreferenced by live code, so nothing queues behind
-- it. `DROP COLUMN` is a catalog-only operation on PG 11+ (no table rewrite).
-- The three `DROP COLUMN`s DO take ACCESS EXCLUSIVE on "ConnectedAccount" and
-- "ScheduledPost", which ARE hot tables — apply during a quiet window; the lock
-- is held for microseconds but a long-running query in front of it will block
-- everything behind it (lock queue), so set a short `lock_timeout` and retry
-- rather than waiting.
--
-- ─── DEPLOY ORDER vs CODE ─────────────────────────────────────────────────────
-- CODE FIRST, THEN THIS MIGRATION. The application no longer reads any of these
-- objects, so a code deploy that precedes the migration is safe. Applying the
-- migration BEFORE the code deploy would break the running app (Prisma selects
-- `autoWarmup`, `warmupScheduled` etc. until the new build ships).
-- ══════════════════════════════════════════════════════════════════════════════

-- ─── 1. Foreign keys ─────────────────────────────────────────────────────────
-- Dropped explicitly (rather than relying on the DROP TABLE cascade) so the
-- statement list is self-documenting and a partial failure is legible.
ALTER TABLE "VaWarmupTask"      DROP CONSTRAINT IF EXISTS "VaWarmupTask_scheduledPostId_fkey";
ALTER TABLE "VaWarmupTask"      DROP CONSTRAINT IF EXISTS "VaWarmupTask_vaUserId_fkey";
ALTER TABLE "WarmupTask"        DROP CONSTRAINT IF EXISTS "WarmupTask_vaUserId_fkey";
ALTER TABLE "WarmupTask"        DROP CONSTRAINT IF EXISTS "WarmupTask_creatorUserId_fkey";
ALTER TABLE "WarmupTask"        DROP CONSTRAINT IF EXISTS "WarmupTask_connectedAccountId_fkey";
ALTER TABLE "WarmupEntitlement" DROP CONSTRAINT IF EXISTS "WarmupEntitlement_brandId_fkey";
ALTER TABLE "VaTrendAlert"      DROP CONSTRAINT IF EXISTS "VaTrendAlert_brandId_fkey";
ALTER TABLE "VaTrendAlert"      DROP CONSTRAINT IF EXISTS "VaTrendAlert_vaId_fkey";

-- ─── 2. Tables ───────────────────────────────────────────────────────────────
-- Their indexes and RLS policies (the baseline enables RLS on every public table
-- via a DO-block loop) are dropped with them.
DROP TABLE IF EXISTS "VaWarmupTask";
DROP TABLE IF EXISTS "WarmupTask";
DROP TABLE IF EXISTS "WarmupEntitlement";
DROP TABLE IF EXISTS "VaTrendAlert";

-- ─── 3. Enum ─────────────────────────────────────────────────────────────────
-- `WarmupTaskStatus` (PENDING | CLAIMED | DONE | QA_PASSED | QA_FAILED) was used
-- by "WarmupTask"."status" ONLY, which is gone above. `VaWarmupTask.status` was a
-- free-form String, not this enum.
DROP TYPE IF EXISTS "WarmupTaskStatus";

-- ─── 4. Columns ──────────────────────────────────────────────────────────────
-- `ConnectedAccount.autoWarmup` — the per-account opt-in for the warmup bot; half
-- of the deleted `isWarmupEligibleAccount` predicate. Its UI toggle was already
-- removed and every remaining writer (plan downgrade, FREE self-downgrade) is
-- deleted in this commit.
ALTER TABLE "ConnectedAccount" DROP COLUMN IF EXISTS "autoWarmup";

-- `ScheduledPost.recordWarmup`  — screen-record the bot's warmup session.
-- `ScheduledPost.warmupScheduled` — the per-post warmup decision the publish
-- worker gated its (deleted) warmup enqueue on. The composer had hard-coded both
-- to false since the bot was shelved, so every live row is `false`.
ALTER TABLE "ScheduledPost" DROP COLUMN IF EXISTS "recordWarmup";
ALTER TABLE "ScheduledPost" DROP COLUMN IF EXISTS "warmupScheduled";
