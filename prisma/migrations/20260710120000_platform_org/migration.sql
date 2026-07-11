-- Ripple platform org — one canonical org that ULTRA in-house staff work under.
--
-- Ultra is a done-for-you tier Ripple operates directly (high-ticket managed
-- clients), NOT a per-brand feature. So admin-provisioned editors/VAs must NOT
-- have to be attached to some external brand org — they staff "Ripple" itself.
-- This adds a single-winner platform-org flag on User (the org rows live in the
-- "User" table, role=BRAND). See lib/platform-org.ts for the resolver.
--
-- ADDITIVE + IDEMPOTENT:
--   1. A new NOT NULL BOOLEAN column defaulting to false — every existing row
--      backfills to false, so no org is the platform org until stamped/created.
--   2. A PARTIAL UNIQUE index that permits at most ONE row with
--      isPlatformOrg = true (many false rows are unconstrained — the standard
--      "single flagged row" pattern, mirroring the partial unique indexes in
--      20260705220000_referral_program and 20260708170000_ultra_inc9_slot_unique).
--   3. A backfill that stamps the OLDEST existing org literally named "Ripple"
--      (role=BRAND, orgType=BRAND, case-insensitive brandName) as the platform
--      org, when one exists — a no-op when none does. Selecting exactly one row
--      keeps the partial unique index satisfied even if duplicate "Ripple" orgs
--      somehow exist.
--
-- No DROP / RENAME / destructive change. RLS grants on "User" are table-scoped
-- and already cover the new column.

-- 1. Column (defaults false for every existing row).
ALTER TABLE "User" ADD COLUMN "isPlatformOrg" BOOLEAN NOT NULL DEFAULT false;

-- 2. At most one platform org (partial unique index over the true rows only).
CREATE UNIQUE INDEX "User_one_platform_org_key"
    ON "User"("isPlatformOrg")
    WHERE "isPlatformOrg" = true;

-- 3. Backfill: stamp the OLDEST existing "Ripple" org as the platform org, if
--    any. Idempotent — matches zero rows (and writes nothing) when absent.
UPDATE "User"
SET "isPlatformOrg" = true
WHERE "id" = (
    SELECT "id"
    FROM "User"
    WHERE "role" = 'BRAND'
      AND "orgType" = 'BRAND'
      AND lower("brandName") = 'ripple'
    ORDER BY "createdAt" ASC, "id" ASC
    LIMIT 1
);
