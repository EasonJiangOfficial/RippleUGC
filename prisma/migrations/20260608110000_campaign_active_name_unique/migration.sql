-- Scope Campaign name-uniqueness to ACTIVE campaigns only.
--
-- The original full unique index Campaign_userId_name_key treated a
-- soft-archived (hidden) campaign as a name collision: a creator with plan
-- headroom could not create a new ACTIVE campaign reusing a name that belonged
-- to an archived campaign. Replace the full unique with a PARTIAL unique that
-- only constrains active rows (archivedAt IS NULL). Prisma cannot express
-- partial uniques, so this is raw SQL (same pattern as the Payment partial
-- unique in 20260521_pay_cycle_money_safety).
--
-- Drift-safe (IF EXISTS / IF NOT EXISTS) — roll-forward only, no data loss.

-- Defensive guard: abort with a clear message if duplicate ACTIVE (userId, name)
-- rows somehow exist, rather than failing with an opaque index-build error.
-- (Archived duplicates are fine and intentionally allowed.)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Campaign"
    WHERE "archivedAt" IS NULL
    GROUP BY "userId", "name"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate active (userId, name) Campaign rows exist — resolve before applying the partial unique constraint';
  END IF;
END $$;

-- 1. Drop the old FULL unique index (covered archived rows too).
DROP INDEX IF EXISTS "Campaign_userId_name_key";

-- 2. PARTIAL unique: only ACTIVE campaigns must have a unique (userId, name).
--    Archived campaigns keep their name and never collide with a new active one.
CREATE UNIQUE INDEX IF NOT EXISTS "Campaign_userId_name_active_key"
  ON "Campaign" ("userId", "name")
  WHERE "archivedAt" IS NULL;

-- 3. Plain (userId, name) index for the active-name lookup the create route now
--    does (findFirst scoped to archivedAt: null). The dropped unique used to
--    serve this; restore a non-unique index so the check stays cheap.
CREATE INDEX IF NOT EXISTS "Campaign_userId_name_idx"
  ON "Campaign" ("userId", "name");
