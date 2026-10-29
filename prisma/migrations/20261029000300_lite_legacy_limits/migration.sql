-- The existing Lite subscribers keep their price and old limits (owner,
-- 2026-10-23: "there should be a lite plan for $29 they get 1 ugc deal 5 posts
-- a day"; asked whether the existing Lite subscribers keep 3 UGC deals and 40
-- posts a day or move to the new limits, answered "1. A").
--
-- One additive column and one flag write:
--   1. User.liteLegacyLimits BOOLEAN NOT NULL DEFAULT false. The DEFAULT fills
--      every existing row with false, so nobody is grandfathered by the DDL.
--   2. true for every user on LITE with a subscription id. That is the real
--      Stripe subscribers (on an old Lite price, the only Lite price sold
--      before this change) AND the admin-comped rows ('admin-override'): the
--      owner's "1. A" answered for the 22 users on LITE with a subscription id, and that
--      2026-10-23 count included the comped rows. Read-only production count,
--      2026-10-28: 3 real 'sub_' rows + 16 'admin-override' rows (1 of them has
--      2 UGC deals, 1 posted 6 in a day, so the new 1 / 5 caps would bite).
--      After this file the flag follows the price
--      (lib/stripe/lite-legacy.ts): the app clears it when a subscriber leaves
--      the old Lite price and never sets it for a new Lite price, so a Lite
--      subscriber who joins later never has it.
--
-- lib/plan.ts `planLimitsFor` reads it, only while the user is on LITE:
-- 3 UGC deals and 40 posts a day (LEGACY_LITE_LIMITS) instead of 1 and 5.
--
-- IDEMPOTENT. ADD COLUMN IF NOT EXISTS, and the UPDATE only touches rows that
-- are still false, so a second run changes 0 rows. No row is deleted, no other
-- column is written, and no existing flag is cleared.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "liteLegacyLimits" BOOLEAN NOT NULL DEFAULT false;

UPDATE "User"
   SET "liteLegacyLimits" = true
 WHERE "plan" = 'LITE'
   AND "stripeSubscriptionId" IS NOT NULL
   AND "liteLegacyLimits" = false;
