-- View-freshness watermark for the payments-page snapshot flow.
--
-- Adds PlatformPost.viewsSyncedAt: the wall-clock instant a row's viewCount was
-- last WRITTEN FROM A PROVIDER fetch (IG/TikTok/YouTube direct sync, or the Post
-- for Me feed sync incl. reconcile + phantom-promotion). Stamped ONLY when view
-- data was actually pulled for that post; the frozen update branch (which never
-- touches viewCount) and the initial publish mint (viewCount 0, no fetch) leave
-- it null. Powers the "views last refreshed ~X ago" freshness warning so a brand
-- can refresh before snapshotting a pay cycle.
--
-- ADDITIVE-ONLY: a new NULLABLE column, no DEFAULT, no backfill. Existing rows
-- read null (the UI falls back to updatedAt) and heal to a real timestamp on
-- their next provider sync. NO destructive change, NO DROP, NO RENAME, NO data
-- precondition — no pre-deploy scan required. RLS grants are table-scoped and
-- already cover the new column. Drift-safe (IF NOT EXISTS) — roll-forward only.

ALTER TABLE "PlatformPost"
  ADD COLUMN IF NOT EXISTS "viewsSyncedAt" TIMESTAMP(3);
