/**
 * R3-W2 redesign wave: `GlassCard` (components/ui/GlassCard.tsx) is retired
 * from the campaigns + posts + calendar route/component surface, per plan
 * §1 ("GlassCard retired ... flat paper card") and §5.4 ("GlassCard →
 * shadcn primitives with our tokens") — the same swap R3-W1 already applied
 * to the dashboard routes.
 *
 * This is a source-scan regression test (see `__tests__/components/
 * portfolio-example-ugc-grid.test.ts` for the same pattern in this repo):
 * it reads every file this wave touched directly off disk and asserts the
 * retired import/tag is GONE. A future edit that reintroduces `GlassCard`
 * in any of these files (e.g. a careless revert, or a copy-paste from an
 * un-migrated file) turns this red immediately, rather than only being
 * caught by an eyeball review.
 *
 * Deliberately NOT exhaustive over the whole `app/campaigns` + `app/posts`
 * + `components/campaigns` + `components/posts` trees — only the files this
 * wave actually edited (see docs/DESIGN_SYSTEM.md's "R3-W2" note for the
 * full list and the files explicitly deferred, e.g. native `<select>`
 * elements and the two hand-rolled modal shells that kept their overlay but
 * swapped the inner GlassCard for Card).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const MIGRATED_FILES = [
  // UI cleanup batch 2: app/campaigns/page.tsx became a thin redirect; its
  // migrated body (the surface this wave actually edited) now lives in
  // components/campaigns/CampaignsPageContent.tsx — scan that file instead.
  "components/campaigns/CampaignsPageContent.tsx",
  "app/campaigns/new/page.tsx",
  "app/campaigns/[id]/page.tsx",
  "app/campaigns/[id]/videos/[videoId]/page.tsx",
  "app/posts/[id]/page.tsx",
  "app/posts/create/page.tsx",
  "components/campaigns/SponsoredClickStats.tsx",
  "components/campaigns/CampaignStatsCard.tsx",
  "components/campaigns/InspirationSection.tsx",
  "components/campaigns/ManualMatchPanel.tsx",
  "components/campaigns/wizard/StepBasics.tsx",
  "components/campaigns/wizard/StepReview.tsx",
  "components/posts/PostTranscriptCard.tsx",
  "components/posts/PerformanceGraph.tsx",
  "components/posts/VideoUploadSection.tsx",
  "components/posts/PostPlannerTable.tsx",
  "components/posts/PlannerViewerBoard.tsx",
  "components/posts/BatchDriveModal.tsx",
  "components/posts/PostPlanner.tsx",
  "components/posts/PostCalendar.tsx",
  "components/posts/PostCommentThread.tsx",
] as const;

describe("R3-W2 — GlassCard retired from campaigns/posts/calendar surface", () => {
  it.each(MIGRATED_FILES)("%s no longer imports or renders GlassCard", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/GlassCard/);
  });

  it.each(MIGRATED_FILES)("%s imports the shadcn Card primitive instead", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).toMatch(/@\/components\/shadcn\/card/);
  });
});
