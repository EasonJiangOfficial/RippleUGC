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

/**
 * Files that must never contain the string `GlassCard`.
 *
 * The Auto Poster redesign split `app/posts/create/page.tsx` apart, so this
 * list grew rather than shrank: the page's card-bearing bodies now live in
 * their own components, and each is scanned in its own right. That includes
 * `components/accounts/AccountsContent.tsx` — the file this wave did NOT
 * migrate, which still imports GlassCard — being deliberately kept OUT of the
 * list, and, more importantly, being kept out of `app/posts/create/page.tsx`:
 * inlining that body into the page is precisely what this guard exists to
 * catch.
 */
// Wave 1 (2026-08-04) removed VideoUploadSection, BatchDriveModal and PostPlanner
// from this list because the FILES were deleted as dead code — a deleted file
// satisfies "no longer imports GlassCard" trivially, and readFileSync ENOENTs.
const MIGRATED_FILES = [
  // UI cleanup batch 2: app/campaigns/page.tsx became a thin redirect; its
  // migrated body (the surface this wave actually edited) now lives in
  // components/campaigns/CampaignsPageContent.tsx — scan that file instead.
  // (It later stopped being a redirect and renders that same component.)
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
  "components/posts/PostPlannerTable.tsx",
  "components/posts/PlannerViewerBoard.tsx",
  "components/posts/PostPlanner.tsx",
  "components/posts/PostCalendar.tsx",
  "components/posts/PostCommentThread.tsx",
  // Auto Poster redesign — the page's card-bearing bodies moved into these,
  // so the scan follows them. Adding them here is what stops the split from
  // being a way to smuggle GlassCard back onto this surface.
  "components/posts/DriveAutoPostSettings.tsx",
  "components/posts/AccountsModal.tsx",
  "components/posts/PlannerEmptyState.tsx",
  "components/posts/composer/NewVideoComposer.tsx",
] as const;

/**
 * Files scanned for GlassCard that do NOT render a card of their own, so the
 * "imports shadcn/card instead" half of the guard does not apply to them.
 *
 * Requiring the import of a primitive a file never uses would force a dead
 * import purely to satisfy a test. The half of the guard that catches real
 * regressions — "the string GlassCard must not appear" — still covers every
 * one of them.
 *
 *   - `app/posts/create/page.tsx` is now a two-tab shell; every card it used
 *     to draw moved into one of the components above.
 *   - `DriveAutoPostSettings` deliberately has no card chrome: it renders
 *     inside a modal, and the modal owns the frame.
 *   - `AccountsModal` is the modal frame.
 */
const CARD_EXEMPT = new Set<string>([
  "app/posts/create/page.tsx",
  "components/posts/DriveAutoPostSettings.tsx",
  "components/posts/AccountsModal.tsx",
]);

const CARD_RENDERING_FILES = MIGRATED_FILES.filter((f) => !CARD_EXEMPT.has(f));

describe("R3-W2 — GlassCard retired from campaigns/posts/calendar surface", () => {
  it.each(MIGRATED_FILES)("%s no longer imports or renders GlassCard", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/GlassCard/);
  });

  /**
   * The ASSERTION IS UNCHANGED IN INTENT — "this file draws its card with the
   * design system, not with GlassCard" — only in what the design system's card
   * IS. Ripple V2.1 (docs/design/ripple-v2-visual-spec.md § Components) makes
   * the card "raised bg + hairline, 20px padding, FLAT ... no lift, no shadow",
   * which is `app/globals.css`'s `.surface-card`; shadcn's `Card` still ships a
   * `rounded-xl ... shadow`, i.e. exactly the blur shadow the spec kills. So a
   * V2.1-restyled file legitimately drops the shadcn import for `surface-card`.
   * Either one satisfies the guard; GlassCard still satisfies neither.
   */
  it.each(CARD_RENDERING_FILES)(
    "%s renders a design-system card surface (shadcn Card or V2.1 .surface-card)",
    (relPath) => {
      const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      expect(source).toMatch(/@\/components\/shadcn\/card|surface-card|bg-\[var\(--surface|bg-\[var\(--elevated/);
    },
  );
});
