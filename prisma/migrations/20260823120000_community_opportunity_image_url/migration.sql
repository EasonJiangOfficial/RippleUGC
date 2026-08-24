-- CommunityOpportunity.imageUrl — the optional poster-attached image.
--
-- STRICTLY ADDITIVE, and written for a table with a million rows even though
-- production holds three:
--
--   * ONE nullable column, NO DEFAULT. In PostgreSQL 11+ that is a catalog-only
--     change: no table rewrite, no per-row work, no long ACCESS EXCLUSIVE hold.
--     Adding it WITH a default would still avoid the rewrite on 11+, but it
--     would retro-fill the semantic: every existing opportunity would suddenly
--     claim an image nobody attached. Same reasoning as
--     `User.creatorRequireApproval`, which is a bare `Boolean?` on purpose.
--   * No column dropped, renamed, retyped or re-defaulted.
--   * No index. `imageUrl` is never a filter or a sort key — it is read only on
--     the row already being displayed, so an index would be pure write cost.
--
-- IF NOT EXISTS makes the statement re-runnable against an environment where a
-- previous partial apply already added it.

-- AlterTable
ALTER TABLE "CommunityOpportunity" ADD COLUMN IF NOT EXISTS "imageUrl" VARCHAR(2048);
