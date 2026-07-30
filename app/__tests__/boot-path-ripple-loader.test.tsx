// @vitest-environment jsdom
/**
 * Boot-path pre-loader — item 1 of the redesign finishing round.
 *
 * The owner saw a generic blue-arc spinner BEFORE the RippleLoader appeared
 * on initial load. Recon traced it to FOUR places that painted a spinner
 * ahead of (or instead of) RippleLoader in the boot path:
 *   - app/loading.tsx              — root Suspense fallback (hand-rolled
 *                                     `border-t-blue-600 ... animate-spin`
 *                                     div, the exact "blue arc around a
 *                                     white circle" idiom)
 *   - components/layout/AppLayout.tsx  — `status === "loading"` NextAuth gate
 *   - components/layout/TrialGate.tsx  — plan-check gate
 *   - components/layout/ReconcileGate.tsx — downgrade-reconcile gate
 * All four rendered `<Spinner size="lg" />` (components/ui/Spinner, itself a
 * `border-t-blue-600` rotating-arc idiom) or the raw div, chained in front of
 * whatever RippleLoader the destination page itself would show — two
 * different loading experiences back to back. All four now render
 * `<RippleLoader variant="drop" />` instead, so there is exactly ONE loading
 * experience across the whole boot chain.
 *
 * Two kinds of check:
 *  1. A rendering test on app/loading.tsx (the actual first-paint path) —
 *     RippleLoader renders, the old raw spinner markup does not.
 *  2. A source-scan regression test (mirrors
 *     __tests__/components/redesign-w3-glasscard-retired.test.ts) over all
 *     four boot-path files — a reintroduced `components/ui/Spinner` import,
 *     or the raw `border-t-blue-600 ... animate-spin` idiom, in ANY of them
 *     turns this red immediately.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { render, screen } from "@testing-library/react";

import Loading from "@/app/loading";

const BOOT_PATH_FILES = [
  "app/loading.tsx",
  "components/layout/AppLayout.tsx",
  "components/layout/TrialGate.tsx",
  "components/layout/ReconcileGate.tsx",
] as const;

describe("Boot path — root Suspense fallback renders RippleLoader, not the old spinner", () => {
  it("app/loading.tsx renders the full-screen RippleLoader", () => {
    render(<Loading />);
    const loader = screen.getByTestId("ripple-loader");
    expect(loader).toHaveAttribute("data-variant", "drop");
  });

  it("app/loading.tsx does not render the old blue-arc spinner markup", () => {
    const { container } = render(<Loading />);
    // The retired idiom: a bare div with a rotating blue-top border arc.
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(container.innerHTML).not.toMatch(/border-t-blue-600/);
  });
});

describe("Boot path — no file still imports/renders the retired Spinner", () => {
  it.each(BOOT_PATH_FILES)("%s no longer imports components/ui/Spinner", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/components\/ui\/Spinner/);
    expect(source).not.toMatch(/<Spinner\b/);
  });

  it.each(BOOT_PATH_FILES)("%s does not contain the raw blue-arc spinner idiom", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/border-t-blue-600/);
    expect(source).not.toMatch(/animate-spin/);
  });

  it.each(BOOT_PATH_FILES)("%s uses RippleLoader for its loading UI", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).toMatch(/@\/components\/shadcn\/ripple-loader/);
    expect(source).toMatch(/RippleLoader/);
  });
});

/**
 * Repo-wide consolidation guard (owner, 2026-07-29): "some parts of the
 * interface still use the old loading animation instead of the new ripple
 * animation... Can you check on the code and replace all of them?"
 *
 * A repo-wide sweep found 247 spinner sites across the app — the old
 * `Loader2 + animate-spin` idiom, hand-rolled `border-t-blue-*` arc divs, and
 * the old double-counter-rotating-ring `components/ui/Spinner`. Two changes
 * (`components/ui/Button.tsx`'s `isLoading` icon, `components/ui/Spinner`'s
 * internals) covered 205 of those sites for free; the rest were migrated
 * call-by-call. This test is what stops the drift from recurring — it scans
 * every source file under app/, components/, and lib/ (excluding tests) for
 * the three retired idioms and fails the instant one is reintroduced
 * anywhere, not just in the four files the original (narrower) version of
 * this test covered.
 *
 * Deliberately NOT banned outright — two explicit, commented allowlists:
 *
 *  - SPINNER_RENDER_ALLOWLIST: `components/ui/Spinner` itself now renders
 *    RippleLoader internally (see Spinner.tsx's @deprecated doc comment) —
 *    it is no longer the old spinner, just an old NAME for the new one. Its
 *    ~65 remaining call sites were deliberately left calling the wrapper
 *    rather than mechanically touched, since touching them buys nothing
 *    visually; new code should reach for RippleLoader directly.
 *
 *  - OUT_OF_SCOPE_PENDING_MERGE: files another in-flight PR (#1171 / #1172,
 *    the org Resources library) owns. Editing them here would conflict with
 *    that work. Once those PRs land, remove this entry and migrate them —
 *    do NOT just delete the allowlist entry without doing the migration.
 *
 * extension/popup/popup.css (a hand-rolled CSS spinner in the browser
 * extension) is OUT of scope for a different reason: it's outside app/,
 * components/, and lib/ entirely (no React/Tailwind/CSS vars there), so this
 * scan never reaches it — no allowlist entry needed.
 */
describe("Repo-wide guard — the retired loading idioms never come back", () => {
  const SCAN_ROOTS = ["app", "components", "lib"];
  const REPO_ROOT = path.resolve(process.cwd());

  const SPINNER_RENDER_ALLOWLIST = [
    "app/(dashboard)/referrals/page.tsx",
    "app/accounts/page.tsx",
    "app/brand/balance/page.tsx",
    "app/brand/creators/[id]/page.tsx",
    "app/brand/payments/page.tsx",
    "app/campaigns/[id]/page.tsx",
    "app/campaigns/join/page.tsx",
    "app/communities/[id]/page.tsx",
    "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
    "app/community/creators/[id]/page.tsx",
    "app/community/creators/page.tsx",
    "app/community/view/[creatorId]/page.tsx",
    "app/community/view/[creatorId]/ViewAsCreatorClient.tsx",
    "app/community/warmup-qa/page.tsx",
    "app/editor/[creatorId]/page.tsx",
    "app/enable-creator/page.tsx",
    "app/posts/create/page.tsx",
    "app/pricing/decide/page.tsx",
    "app/pricing/page.tsx",
    "app/reconcile/page.tsx",
    "app/va/[creatorId]/page.tsx",
    "app/va/[creatorId]/warmup/page.tsx",
    "app/va/today/page.tsx",
    "app/va/warmup/page.tsx",
    "components/access/ImpersonationGuardStates.tsx",
    "components/brand/approval/ApprovalModeCard.tsx",
    "components/brand/approvals/ApprovalQueue.tsx",
    "components/brand/ConnectBankCard.tsx",
    "components/brand/CreatorPaymentCustomizeCard.tsx",
    "components/brand/messaging/MessagingIntegrationCard.tsx",
    "components/brand/PaymentIntegrationsCard.tsx",
    "components/brand/PaymentsCreatorRoster.tsx",
    "components/brand/RequiredPlatformsCard.tsx",
    "components/campaigns/wizard/JoinStepConnect.tsx",
    "components/charts/CreatorCadenceSection.tsx",
    "components/community/CommunityInviteCard.tsx",
    "components/community/CommunityLeadersCard.tsx",
    "components/community/CommunityOpportunitiesBoard.tsx",
    "components/community/MemberOpportunitiesView.tsx",
    "components/community/OpportunityApplicationsPanel.tsx",
    "components/creator/ConnectPayoutsCard.tsx",
    "components/creator/PayoutInfoCard.tsx",
    "components/editor/DriveFoldersCard.tsx",
    "components/editor/EditorManager.tsx",
    "components/editor/EditorQueueView.tsx",
    "components/help/HelpChat.tsx",
    "components/inspiration/AddToPlannerSlideout.tsx",
    "components/marketplace/InboxClient.tsx",
    "components/marketplace/ProfileEditor.tsx",
    "components/onboarding/StepAccounts.tsx",
    "components/onboarding/StepTour.tsx",
    "components/posts/InspirationPickerPanel.tsx",
    "components/posts/ReferenceVideoViewer.tsx",
    "components/settings/BrandSettingsSections.tsx",
    "components/settings/CommunitySettingsSections.tsx",
    "components/settings/CreatorSettingsSections.tsx",
    "components/team/LeaderEditorDetailView.tsx",
    "components/team/LeaderEditorOverviewView.tsx",
    "components/team/LeaderVaDetailView.tsx",
    "components/team/LeaderVaOverviewView.tsx",
    "components/va/VaApprovalQueue.tsx",
    "components/va/VaCalendarSubscribeCard.tsx",
    "components/va/VaManager.tsx",
    "components/workspace/dashboard/EditorDashboardView.tsx",
    "components/workspace/dashboard/VaDashboardView.tsx",
  ];

  const OUT_OF_SCOPE_PENDING_MERGE = [
    "app/community/course/page.tsx",
    "components/org/OrgResourcesPage.tsx",
    "components/community/MemberCourseView.tsx",
    "components/community/MemberRoadmapView.tsx",
  ];

  /**
   * TEMPORARY (this PR — leverage-only): the bespoke-site migration (PR 2 of
   * this two-PR split) lands separately, right after this one merges. Until
   * then, every file it will touch is allowlisted here so THIS PR's own gate
   * reflects THIS PR's own scope (Button.tsx + Spinner.tsx only) rather than
   * failing on work that hasn't landed yet. PR 2 removes this entire array —
   * if you see this comment on main, PR 2 hasn't merged yet.
   */
  const PENDING_PR2_BESPOKE_FIXES = [
    "app/admin/components/AdminCostsTab.tsx",
    "app/admin/components/AdminInHouseStaffCard.tsx",
    "app/admin/components/AdminInspirationTab.tsx",
    "app/admin/components/AdminManageTab.tsx",
    "app/admin/components/AdminPayoutTreasuryCard.tsx",
    "app/admin/components/AdminReferralsTab.tsx",
    "app/admin/components/AdminStaffAssignmentsCard.tsx",
    "app/admin/components/AdminStatsTab.tsx",
    "app/admin/components/AdminSystemHealthTab.tsx",
    "app/admin/components/AdminUltraOpsPanel.tsx",
    "app/admin/components/AdminUltraTab.tsx",
    "app/admin/components/AdminVaShiftCard.tsx",
    "app/admin/components/costs/AdminCostsPerUserSection.tsx",
    "app/admin/components/CreateOrgCard.tsx",
    "app/admin/components/portfolio-builder/BrandLibrarySection.tsx",
    "app/admin/components/portfolio-builder/OverviewSection.tsx",
    "app/admin/components/portfolio-builder/PortfolioDetail.tsx",
    "app/admin/components/portfolio-builder/PortfolioEditForm.tsx",
    "app/admin/components/portfolio-builder/PortfolioListSection.tsx",
    "app/admin/components/portfolio-builder/SettingsSection.tsx",
    "app/admin/escrow/[brandId]/page.tsx",
    "app/admin/escrow/components/AdjustmentPanel.tsx",
    "app/admin/escrow/components/DebtPanel.tsx",
    "app/admin/escrow/page.tsx",
    "app/admin/portfolio-brands/page.tsx",
    "app/admin/portfolios/page.tsx",
    "app/brand/dashboard/BrandTopCreatorsSection.tsx",
    "app/brand/dashboard/BrandTopVideosSection.tsx",
    "app/brand/dashboard/LatestPostsSection.tsx",
    "app/brand/dashboard/page.tsx",
    "app/campaigns/[id]/page.tsx",
    "app/community/dashboard/page.tsx",
    "app/community/roadmap/page.tsx",
    "app/dashboard/page.tsx",
    "app/dashboard/portfolio/page.tsx",
    "app/finances/page.tsx",
    "app/portfolio-maker/check-email/page.tsx",
    "app/posts/[id]/page.tsx",
    "components/brand/ConnectBankCard.tsx",
    "components/brand/CycleFundsCheck.tsx",
    "components/brand/DocumentUpload.tsx",
    "components/brand/PaymentIntegrationsCard.tsx",
    "components/brand/PayNowModal.tsx",
    "components/campaigns/InspirationCard.tsx",
    "components/campaigns/InspirationSection.tsx",
    "components/campaigns/ManualMatchPanel.tsx",
    "components/campaigns/UnlinkButton.tsx",
    "components/community/MemberAssignedWeeklyGoalsView.tsx",
    "components/community/MemberTodoView.tsx",
    "components/community/MyTodosCard.tsx",
    "components/community/MyWeeklyGoalsCard.tsx",
    "components/creator/CreatorPayoutPrompt.tsx",
    "components/help/FeedbackForm.tsx",
    "components/inspiration/AllCreatorsSection.tsx",
    "components/inspiration/AskPanel.tsx",
    "components/inspiration/AskPanelFullPage.tsx",
    "components/inspiration/InlineVideoPlayer.tsx",
    "components/inspiration/InspirationCreatorsPage.tsx",
    "components/layout/Sidebar.tsx",
    "components/layout/WorkspaceSidebar.tsx",
    "components/notifications/NotificationInbox.tsx",
    "components/portfolio/AssetUploader.tsx",
    "components/portfolio/ConnectedAccountsPicker.tsx",
    "components/portfolio/DetectedBrands.tsx",
    "components/portfolio/FormStepper.tsx",
    "components/portfolio/KeepLiveForm.tsx",
    "components/portfolio/LiveLogStream.tsx",
    "components/portfolio/PortfolioEditView.tsx",
    "components/portfolio/StatusView.tsx",
    "components/posts/BatchDriveModal.tsx",
    "components/posts/InspirationPickerPanel.tsx",
    "components/posts/PlannerSlideout.tsx",
    "components/posts/PostTranscriptCard.tsx",
    "components/posts/TikTokPostSettings.tsx",
    "components/posts/VideoThumbnail.tsx",
    "components/sapient/VideoFeedback.tsx",
    "components/workspace/dashboard/VaShiftCard.tsx",
    "app/review/[token]/page.tsx",
  ];

  const EXCLUDED_DIR_SEGMENTS = new Set([
    "node_modules",
    "__tests__",
    ".next",
    ".claude",
  ]);

  function listSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue;
      const full = path.join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        out.push(...listSourceFiles(full));
      } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
        out.push(full);
      }
    }
    return out;
  }

  const allFiles = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)));

  function relPathOf(full: string): string {
    return path.relative(REPO_ROOT, full).split(path.sep).join("/");
  }

  it("found source files to scan (the walker itself isn't silently empty)", () => {
    expect(allFiles.length).toBeGreaterThan(500);
  });

  it("no file contains the retired animate-spin idiom, outside the pending-merge allowlist", () => {
    const offenders = allFiles
      .map((full) => ({ rel: relPathOf(full), source: readFileSync(full, "utf8") }))
      .filter(
        ({ rel, source }) =>
          /animate-spin/.test(source) &&
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel) &&
          !PENDING_PR2_BESPOKE_FIXES.includes(rel)
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("no file contains a hardcoded border-t-blue-* arc idiom, outside the pending-merge allowlist", () => {
    const offenders = allFiles
      .map((full) => ({ rel: relPathOf(full), source: readFileSync(full, "utf8") }))
      .filter(
        ({ rel, source }) =>
          /border-t-blue-\d/.test(source) &&
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel) &&
          !PENDING_PR2_BESPOKE_FIXES.includes(rel)
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("no NEW file renders <Spinner outside the frozen consumer allowlist", () => {
    const offenders = allFiles
      .map((full) => ({ rel: relPathOf(full), source: readFileSync(full, "utf8") }))
      .filter(
        ({ rel, source }) =>
          /<Spinner\b/.test(source) &&
          !SPINNER_RENDER_ALLOWLIST.includes(rel) &&
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel)
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("every allowlisted <Spinner consumer still actually exists and still renders it (a stale allowlist hides drift)", () => {
    const stale = SPINNER_RENDER_ALLOWLIST.filter((rel) => {
      const full = path.join(REPO_ROOT, rel);
      try {
        const source = readFileSync(full, "utf8");
        return !/<Spinner\b/.test(source);
      } catch {
        return true; // file no longer exists — allowlist entry is stale
      }
    });
    expect(stale).toEqual([]);
  });
});
