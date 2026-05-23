-- Lower the Pro daily view-refresh cap from 5/10 → 3.
--
-- Two-part change:
--   1) Schema default for new SiteSettings rows drops to 3 (see prisma/schema.prisma).
--   2) Existing `default` row is updated unconditionally to 3, so the single
--      configuration row that every environment already has reflects the new
--      cap. The admin panel can still override it later; this is just the
--      new baseline.
--
-- Drift-safe: `ALTER TABLE ... SET DEFAULT` only changes the column default
-- (no row rewrite). The `UPDATE` touches the one configuration row.

ALTER TABLE "SiteSettings"
  ALTER COLUMN "maxProRefreshes" SET DEFAULT 3;

UPDATE "SiteSettings"
  SET "maxProRefreshes" = 3
  WHERE "id" = 'default';
