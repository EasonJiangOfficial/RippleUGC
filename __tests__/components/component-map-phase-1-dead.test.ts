/**
 * COMPONENT_MAP PHASE 1 dead files must stay gone.
 *
 * docs/COMPONENT_MAP.md §3B / PHASE 1 listed files with zero real importers
 * (no static import, no next/dynamic, no middleware.ts / next.config hit).
 * sapient/BrainViz + TimelineChart went in #1497; BrandSidebar, the Wise
 * wizard, and BatchDriveModal were already deleted on earlier PRs. This
 * guard covers the rest, plus those already-gone paths, so a revert or
 * copy-paste cannot bring a decoy back unnoticed.
 *
 * CARVE-OUT: app/api/communities/[id]/route.ts is LIVE — CommunityLeaderboard
 * passes it as apiPath. The page was dead; the route is not.
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

const GONE = [
  "components/layout/BrandSidebar.tsx",
  "components/brand/Leaderboard.tsx",
  "components/brand/WiseOnboardingWizard.tsx",
  "components/workspace/PerformanceStrip.tsx",
  "components/posts/PostPlanner.tsx",
  "components/posts/VideoUploadSection.tsx",
  "components/posts/BatchDriveModal.tsx",
  "components/campaigns/UnifiedVideoCard.tsx",
  "app/communities/[id]/page.tsx",
  "components/sapient/BrainViz.tsx",
  "components/sapient/TimelineChart.tsx",
] as const;

const LIVE_COMMUNITIES_API = "app/api/communities/[id]/route.ts";

describe("COMPONENT_MAP PHASE 1 dead files stay gone", () => {
  it.each(GONE)("%s does not exist", (rel) => {
    expect(existsSync(join(ROOT, rel))).toBe(false);
  });

  it("keeps the live GET /api/communities/[id] route", () => {
    expect(existsSync(join(ROOT, LIVE_COMMUNITIES_API))).toBe(true);
  });
});
