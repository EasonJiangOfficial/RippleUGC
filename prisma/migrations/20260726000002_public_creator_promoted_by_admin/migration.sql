-- Manual popular-creator promotion (owner ask 2026-07-26):
--   "Also allow me to just promote someone to popular creator. I just add a
--    button there that overrides the 10k requirement."
--
-- `isPopular` is a DERIVED column — recomputeAutoPopularity rewrites it from
-- (maxVideoViews, source, flags) on every sync and on the new DB-only
-- popularity reconcile pass. So a manual promotion cannot live in isPopular
-- alone; it needs a durable INPUT the derivation reads. This is the positive
-- twin of the existing `excludedByAdmin` column.
--
-- Additive and defaulted — no backfill, no downtime. Every existing row keeps
-- exactly the popularity it has today at the moment this lands; the reconcile
-- pass is what subsequently promotes the >=10k external creators.
-- No index: nothing filters on this column in isolation. The reconcile pass
-- scans the whole PublicCreator table (630 rows in prod on 2026-07-26) and
-- the admin listing is already capped at 200 rows, so an index here would be
-- pure write overhead. Deliberately left out so schema.prisma and this
-- migration stay diff-clean (Prisma cannot express a partial index anyway).
ALTER TABLE "PublicCreator"
  ADD COLUMN "promotedByAdmin" BOOLEAN NOT NULL DEFAULT false;
