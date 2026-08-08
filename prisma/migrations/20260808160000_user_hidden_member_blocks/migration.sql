-- Per-block member-visibility list (owner, 2026-08-08: "allow managers to turn
-- off or on what blocks students see").
--
-- Additive and behaviour-preserving: DEFAULT '{}' means every existing org
-- starts with NOTHING hidden, i.e. exactly today's member view. The coarse
-- `showMemberCommunityAnalytics` column is deliberately LEFT IN PLACE and keeps
-- its exact meaning — it is the master for the five analytics blocks and this
-- array is the per-block refinement under it (see lib/org/member-blocks.ts
-- resolveHiddenMemberBlocks). No backfill is needed or wanted: folding the
-- legacy flag in at READ time is what keeps the two mechanisms from drifting.
--
-- WRITTEN, NOT APPLIED (no database is reachable from this worktree).
ALTER TABLE "User"
  ADD COLUMN "hiddenMemberBlocks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
