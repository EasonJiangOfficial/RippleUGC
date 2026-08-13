-- DURABLE PER-VIDEO PAY CLAIMS — owner ruling 2026-08-13: "once a pay cycle
-- closes the vid linking and pay gets locked in, no matter if the vid and
-- accounts are unlinked in the future, there shouldnt be double counting".
--
-- One row per identity token a closing cycle locked in, written in the SAME
-- transaction as the payout. PayCycleEntry holds per-CREATOR aggregates only
-- (videoCount / totalViews / the pay decimals) and records no video identity at
-- all, so it can never answer "was THIS video already paid" — this table is
-- that record, and for the same reason HISTORICAL cycles closed before this
-- migration CANNOT be back-filled into it. The coarse fail-closed cutover guard
-- in lib/pay-cycle-service.ts (assertNoCutoverDoublePayForClose) remains the
-- only cover for those; it is deliberately untouched by this change.
--
-- NO FOREIGN KEYS, ON PURPOSE. "identityKey" is a plain durable string
-- ('u:<unifiedVideoId>' | 's:<scheduledPostId>' | 'p:<platformPostId>'), not a
-- reference. An FK to UnifiedVideo / ScheduledPost / PlatformPost would cascade
-- on delete, so unlinking or deleting the video would delete its claim and make
-- the video payable again — exactly the double count this table prevents.
-- "brandId"/"payCycleId" are plain strings for the same reason (PayCycle
-- cascades from Campaign).
--
-- The UNIQUE index is the guard, and it lives here rather than only in
-- application code: a close that tries to claim an identity this brand already
-- paid raises a unique violation inside the close transaction, which rolls the
-- whole close back before any Payment row is minted.
--
-- Additive only: a new empty table, no column touched, no row rewritten.
CREATE TABLE "PayCycleVideoClaim" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "payCycleId" TEXT NOT NULL,
    "identityKey" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayCycleVideoClaim_pkey" PRIMARY KEY ("id")
);

-- THE money guard: one claim per (brand, video identity), enforced by Postgres.
CREATE UNIQUE INDEX "PayCycleVideoClaim_brandId_identityKey_key" ON "PayCycleVideoClaim"("brandId", "identityKey");

-- Audit / self-exclusion lookups ("which identities did THIS cycle lock in").
CREATE INDEX "PayCycleVideoClaim_payCycleId_idx" ON "PayCycleVideoClaim"("payCycleId");

-- RLS (post-baseline tables must enable in the same migration — see docs/SECURITY.md).
-- The baseline's catalog re-scan already ran; a table created later is not covered
-- by it and would deploy exposed through the Supabase anon PostgREST API.
DO $$
DECLARE
  has_anon boolean;
  has_auth boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth;

  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', 'PayCycleVideoClaim');
  IF has_anon THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM anon', 'public', 'PayCycleVideoClaim');
  END IF;
  IF has_auth THEN
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM authenticated', 'public', 'PayCycleVideoClaim');
  END IF;
END $$;
