-- Dashboard-blocks visibility (2026-07-17): org-level + creator-level
-- controls for the Roadmap block and the combined To-dos/Weekly-goals block
-- on the creator dashboard. Purely additive booleans on "User", each with a
-- default matching CURRENT behavior (org flags default true = shown;
-- creator flags default false = not self-hidden), so this migration changes
-- no runtime behavior on its own.
ALTER TABLE "User"
  ADD COLUMN "showMemberDashboardRoadmap" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "showMemberDashboardTodos" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "hideDashboardRoadmap" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hideDashboardTodos" BOOLEAN NOT NULL DEFAULT false;
