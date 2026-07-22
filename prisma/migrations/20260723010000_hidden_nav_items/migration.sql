-- Hideable sidebar items (leader-UX item 3).
--
-- Org-level (role=BRAND, orgType BRAND|COMMUNITY) preference: stable nav-item
-- keys the org has opted to hide from its own + its members' sidebar. Purely
-- additive — defaults to an empty array (nothing hidden, current behavior
-- preserved), so no backfill is needed. Distinct from roadmapEnabled/
-- alertsEnabled/opportunitiesEnabled (MASTER feature switches that ALSO take
-- the feature out of effect server-side) — this is VISIBILITY ONLY, the
-- underlying page/route stays reachable by direct URL; only the nav entry is
-- suppressed. See prisma/schema.prisma User.hiddenNavItems,
-- lib/org/hideable-nav-items.ts, components/layout/Sidebar.tsx
-- filterOrgNavByFeatureFlags.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "hiddenNavItems" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
