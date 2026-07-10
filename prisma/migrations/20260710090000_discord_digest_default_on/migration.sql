-- Flip the Daily Discord digest to ON by default for every creator.
--
-- Owner directive (2026-07-10): "this option should be on the discord section
-- on the alerts page also mark it on to all creators by default."
--
-- Two-part change (mirrors 20260523_pro_refresh_cap_3):
--   1) Schema default for new BrandMembership rows flips false -> true (see
--      prisma/schema.prisma).
--   2) Every EXISTING BrandMembership row is backfilled to true, so brands and
--      communities that already have creators see the digest turn on for them
--      too, not just future joins.
--
-- NOTE (concern, not a defect in this migration): this intentionally
-- overrides any brand/community that had previously and deliberately turned
-- the digest OFF for a creator via the per-creator toggle
-- (CreatorDigestToggleCard / PATCH /api/brand/creators/[id]/digest) or the new
-- bulk alerts-page control. There is no way to distinguish "never touched,
-- default false" from "explicitly set false" in the current column — both
-- read as `false` before this migration. The next daily-discord-digest worker
-- run will DM every creator whose Discord approval channel resolves.
--
-- Drift-safe: `ALTER TABLE ... SET DEFAULT` only changes the column default
-- (no row rewrite). The `UPDATE` touches every BrandMembership row.
ALTER TABLE "BrandMembership"
  ALTER COLUMN "discordDigestEnabled" SET DEFAULT true;

UPDATE "BrandMembership"
  SET "discordDigestEnabled" = true;
