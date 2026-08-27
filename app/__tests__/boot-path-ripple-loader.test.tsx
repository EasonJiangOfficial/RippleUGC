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
 * Deliberately NOT banned outright — three explicit, commented allowlists:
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
 *  - OUT_OF_SCOPE_CONCURRENT_EDIT: app/review/[token]/page.tsx was being
 *    actively edited by a second, concurrent agent session (unrelated
 *    BrandHeader/status-copy work) in this same shared working directory
 *    while this migration ran. Deferred to avoid clobbering in-flight work.
 *
 * extension/popup/popup.css (a hand-rolled CSS spinner in the browser
 * extension) is OUT of scope for a different reason: it's outside app/,
 * components/, and lib/ entirely (no React/Tailwind/CSS vars there), so this
 * scan never reaches it — no allowlist entry needed.
 */
describe("Repo-wide guard — the retired loading idioms never come back", () => {
  const SCAN_ROOTS = ["app", "components", "lib"];
  const REPO_ROOT = path.resolve(process.cwd());

  // V2.1 redesign (2026-08-04): 14 entries removed because those files no longer
// render <Spinner — they moved to RippleLoader, which is the WHOLE POINT of this
// allowlist shrinking over time. It is a frozen ceiling, never a floor: entries
// come off as surfaces migrate and must never be re-added.
const SPINNER_RENDER_ALLOWLIST = [
    "app/(dashboard)/referrals/page.tsx",
    "app/brand/balance/page.tsx",
    "app/brand/creators/[id]/page.tsx",
    "app/brand/payments/page.tsx",
    "app/campaigns/join/page.tsx",
    // REMOVED 2026-08-26 (the list may only shrink, and this is it shrinking):
    // app/community-view/[communityId]/MemberLeaderboardClient.tsx and
    // components/editor/DriveFoldersCard.tsx both call RippleLoader directly
    // now — `origin/main` had already migrated them — so neither renders
    // <Spinner at all and an entry here would be the stale allowlist this
    // guard's last test exists to catch.
    "app/community/creators/[id]/page.tsx",
    "app/community/view/[creatorId]/page.tsx",
    "app/community/view/[creatorId]/ViewAsCreatorClient.tsx",
    "app/enable-creator/page.tsx",
    "app/reconcile/page.tsx",
    "app/va/[creatorId]/page.tsx",
    "components/access/ImpersonationGuardStates.tsx",
    "components/brand/approval/ApprovalModeCard.tsx",
    "components/brand/approvals/ApprovalQueue.tsx",
    "components/brand/ConnectBankCard.tsx",
    "components/brand/CreatorPaymentCustomizeCard.tsx",
    "components/brand/messaging/MessagingIntegrationCard.tsx",
    "components/brand/PaymentIntegrationsCard.tsx",
    "components/brand/PaymentsCreatorRoster.tsx",
    "components/brand/RequiredPlatformsCard.tsx",
    // Auto Poster redesign: the Drive block that owned the <Spinner /> in
    // app/posts/create/page.tsx became components/posts/DriveAutoPostSettings
    // .tsx, so the allowlist followed it and keeps covering the same render
    // site.
    //
    // RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md): the other
    // half of that pair, components/accounts/AccountsContent.tsx, is GONE from
    // this list because it no longer renders <Spinner> at all — it calls
    // RippleLoader directly, which is what the deprecation on
    // components/ui/Spinner.tsx asks new code to do. Removed rather than kept
    // "just in case": this guard fails on a stale entry precisely so the list
    // cannot drift away from the truth.
    "components/posts/DriveAutoPostSettings.tsx",
    "components/campaigns/wizard/JoinStepConnect.tsx",
    "components/charts/CreatorCadenceSection.tsx",
    "components/community/CommunityOpportunitiesBoard.tsx",
    "components/community/MemberOpportunitiesView.tsx",
    "components/community/OpportunityApplicationsPanel.tsx",
    "components/creator/ConnectPayoutsCard.tsx",
    "components/creator/PayoutInfoCard.tsx",
    "components/editor/EditorManager.tsx",
    "components/inspiration/AddToPlannerSlideout.tsx",
    "components/marketplace/InboxClient.tsx",
    "components/marketplace/ProfileEditor.tsx",
    "components/posts/InspirationPickerPanel.tsx",
    "components/posts/ReferenceVideoViewer.tsx",
    "components/settings/BrandSettingsSections.tsx",
    "components/settings/CommunitySettingsSections.tsx",
    "components/settings/CreatorSettingsSections.tsx",
    "components/va/VaApprovalQueue.tsx",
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
   * app/review/[token]/page.tsx: was deferred here while a concurrent agent
   * session held the file (see git history around 2026-07-31). It has since
   * been migrated — its loading spinner and inline button spinner both use
   * RippleLoader now (branch feat/review-page-ui) — so this allowlist is
   * intentionally empty. Left as a named, documented array (rather than
   * deleted outright) so a future deferral has an obvious place to land.
   */
  const OUT_OF_SCOPE_CONCURRENT_EDIT: string[] = [];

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


/**
 * Strip comments before applying a BAN regex.
 *
 * ⚠️ WHY THIS EXISTS. The ban tests below match a raw string against whole file
 * source, so a docblock saying "`animate-spin` is banned — use RippleLoader"
 * counted as a VIOLATION. That is backwards: writing down the rule is the
 * behaviour we want, and it made the guard punish good documentation. Two files
 * tripped it during the V2.1 redesign, both explaining the ban they were obeying.
 *
 * Deliberately crude (block + line comments, no string-literal awareness). A
 * class name lives in JSX/TSX attributes, never inside a comment, so removing
 * comments cannot hide a real offender — it can only stop false ones.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

  it("no file contains the retired animate-spin idiom, outside the pending-merge allowlist", () => {
    const offenders = allFiles
      .map((full) => ({ rel: relPathOf(full), source: readFileSync(full, "utf8") }))
      .filter(
        ({ rel, source }) =>
          /animate-spin/.test(codeOnly(source)) &&
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel) &&
          !OUT_OF_SCOPE_CONCURRENT_EDIT.includes(rel)
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("no file contains a hardcoded border-t-blue-* arc idiom, outside the pending-merge allowlist", () => {
    const offenders = allFiles
      .map((full) => ({ rel: relPathOf(full), source: readFileSync(full, "utf8") }))
      .filter(
        ({ rel, source }) =>
          /border-t-blue-\d/.test(codeOnly(source)) &&
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel) &&
          !OUT_OF_SCOPE_CONCURRENT_EDIT.includes(rel)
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
          !OUT_OF_SCOPE_PENDING_MERGE.includes(rel) &&
          !OUT_OF_SCOPE_CONCURRENT_EDIT.includes(rel)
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
