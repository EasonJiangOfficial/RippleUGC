-- Public review link — an anonymous, no-login review surface for ONE video.
--
-- Purely ADDITIVE: new NULLABLE columns on two EXISTING tables, one new unique
-- index, and two boolean columns with a safe default. No table is created, no
-- column is dropped or retyped, and no data is backfilled or rewritten.
--
-- NO RLS BLOCK IS NEEDED HERE, and that is deliberate rather than an omission.
-- The RLS sentinel (prisma/__tests__/rls-new-table-guard.test.ts) covers tables
-- CREATEd after the 20260717000000 baseline, because the baseline's
-- catalog-driven scan ran at ITS apply time and cannot reach a later table.
-- "ScheduledPost" and "User" both predate the baseline and were swept by it, so
-- they already have RLS enabled; adding a column to an RLS-enabled table
-- inherits that protection. This migration CREATEs no table.
--
-- FAIL-CLOSED BY CONSTRUCTION. Every column lands in the state that means "no
-- public link exists and none is permitted":
--   * reviewPublicId NULL          -> no token, so nothing is reachable
--   * autoFeedbackEnabled FALSE    -> both parties default to "off", and the
--                                     gate requires BOTH to allow
-- so this migration cannot retroactively expose a single existing post. Turning
-- the surface on is an explicit, per-party opt-in taken after deploy.

-- ─── ScheduledPost: the per-video link ───────────────────────────────────────
-- All nullable; an existing row is untouched and reads back as "never shared".
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewPublicId" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewLinkCreatedAt" TIMESTAMP(3);
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewLinkExpiresAt" TIMESTAMP(3);
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewLinkRevokedAt" TIMESTAMP(3);
ALTER TABLE "ScheduledPost" ADD COLUMN "autoFeedbackOverride" BOOLEAN;
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewDecidedVia" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN "reviewDecidedAt" TIMESTAMP(3);

-- The token is the ONLY key to the public surface, so uniqueness is a
-- correctness requirement, not a nicety: without it a duplicate token would
-- make one URL resolve to two videos. Postgres treats NULLs as DISTINCT, so
-- every un-shared post (reviewPublicId NULL) coexists freely under this index.
-- It doubles as the lookup index for the public GET — that endpoint's only
-- query is an equality match on this column.
CREATE UNIQUE INDEX "ScheduledPost_reviewPublicId_key"
  ON "ScheduledPost"("reviewPublicId");

-- ─── User: the per-party auto-feedback default ───────────────────────────────
-- One column serves BOTH parties because a brand IS a User row (campaigns join
-- to their brand via User.id). Read off the post's creator it is the creator
-- default; read off campaign.brandId it is the brand default.
--
-- DEFAULT FALSE is the security decision. This gates an unauthenticated surface
-- whose approve action publishes to a live social account; defaulting it TRUE
-- would arm a public capability URL for every post in the database at deploy
-- time. Opt-in is the only safe direction.
ALTER TABLE "User" ADD COLUMN "autoFeedbackEnabled" BOOLEAN NOT NULL DEFAULT false;
