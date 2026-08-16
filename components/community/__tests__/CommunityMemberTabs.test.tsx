// @vitest-environment jsdom
/**
 * CommunityMemberTabs · two independent tab-gating flags, each filtering
 * `ALL_TABS` down to what's actually rendered:
 *
 *   - opportunitiesEnabled (SSR-validated, plan §3.5 / CR-14): the
 *     Opportunities tab is present ONLY when true. A disabled
 *     `?tab=opportunities` deep-link falls back to the FIRST VISIBLE tab
 *     (never renders a disabled tab, never mounts MemberOpportunitiesView).
 *     Defaults false (fail closed).
 *   - roadmapEnabled (Settings → Features master toggle, piggybacked on the
 *     community-view page's existing prisma read — see
 *     app/community-view/[communityId]/page.tsx): the Roadmap tab is present
 *     ONLY when true (or the prop omitted — defaults true, fail open). A
 *     disabled `?tab=roadmap` deep-link falls back to the first visible tab
 *     the same way.
 *   - todosAndWeeklyGoalsEnabled (Settings → Features master toggle, owner
 *     2026-08-09): the To-Dos AND Weekly Goals tabs are present unless the org
 *     switched that ONE setting off. Defaults true (fail open — the owner asked
 *     for these ON by default). See the dedicated describe at the bottom.
 *
 * The "Members" tab (community-wide stats) is GONE (owner, 2026-08-14 — see
 * CommunityMemberTabs.tsx's docblock), so the deep-link fallback below is
 * always "the first tab still in `tabs`", never a fixed named tab. Every
 * OTHER tab view is mocked to a lightweight stand-in — this suite verifies
 * tab-bar composition and routing, not the tab contents.
 *
 * The role queries below are `"tab"`, not `"button"`: the bar now renders via
 * the shared `components/ui/Tabs` primitive (plan unit 0.5), which carries the
 * `role="tablist"` / `role="tab"` / `aria-selected` contract WorkspacePeriodTabs
 * already had. An explicit `role="tab"` REPLACES the implicit `button` role, so
 * every assertion here still asserts exactly what it did before — presence,
 * absence and click behaviour — under the tab's real accessible role.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: (k: string) => (k === "tab" ? searchParams.tab : null) }),
}));

function stub(testId: string) {
  return () => <div data-testid={testId} />;
}
vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: stub("view-members"),
}));
vi.mock("@/components/community/MemberCourseView", () => ({
  MemberCourseView: stub("view-course"),
}));
vi.mock("@/components/community/MemberRoadmapView", () => ({
  MemberRoadmapView: stub("view-roadmap"),
}));
vi.mock("@/components/community/MemberOpportunitiesView", () => ({
  MemberOpportunitiesView: stub("view-opportunities"),
}));
vi.mock("@/components/community/MemberResourcesView", () => ({
  MemberResourcesView: stub("view-resources"),
}));
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: stub("view-todos"),
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: stub("view-weekly-goals"),
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
});

describe("CommunityMemberTabs · Opportunities tab gating", () => {
  it("flag OFF: no Opportunities tab button is rendered", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.queryByRole("tab", { name: /opportunities/i })).toBeNull();
    // Course is the first (and default) visible tab with Opportunities off.
    expect(screen.getByTestId("view-course")).toBeTruthy();
  });

  it("flag OFF + `?tab=opportunities` deep-link: falls back to the first visible tab (Course) — no disabled tab, no MemberOpportunitiesView", () => {
    searchParams.tab = "opportunities";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-opportunities")).toBeNull();
    expect(screen.queryByRole("tab", { name: /opportunities/i })).toBeNull();
  });

  it("flag ON: the Opportunities tab button is present", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={true} />);
    expect(screen.getByRole("tab", { name: /opportunities/i })).toBeTruthy();
    // Still defaults to the first visible tab (Course) with no tab param.
    expect(screen.getByTestId("view-course")).toBeTruthy();
  });

  it("flag ON + `?tab=opportunities` deep-link: opens MemberOpportunitiesView", () => {
    searchParams.tab = "opportunities";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={true} />);
    expect(screen.getByTestId("view-opportunities")).toBeTruthy();
    expect(screen.queryByTestId("view-course")).toBeNull();
  });

  it("a normal `?tab=roadmap` deep-link still works regardless of the Opportunities flag", () => {
    searchParams.tab = "roadmap";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
  });
});

describe("CommunityMemberTabs · roadmapEnabled gating", () => {
  it("roadmapEnabled=false: the Roadmap tab button does not render", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={false} />);

    expect(screen.queryByRole("tab", { name: /roadmap/i })).toBeNull();
    // The other tabs are unaffected — INVERTED (not deleted) for the second
    // time on these two lines: they were `toBeTruthy` before the temporary
    // 2026-08-08 hide, `toBeNull` during it, and are `toBeTruthy` again now
    // that the org setting replaced it and defaults ON (owner, 2026-08-09).
    // This case passes no `todosAndWeeklyGoalsEnabled`, so it also pins the
    // prop default.
    expect(screen.getByRole("tab", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
  });

  it("roadmapEnabled=false + ?tab=roadmap deep-link: falls back to the first visible tab (Course), not a disabled Roadmap pane", () => {
    searchParams.tab = "roadmap";
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={false} />);

    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-roadmap")).toBeNull();
    expect(screen.queryByRole("tab", { name: /roadmap/i })).toBeNull();
  });

  it("roadmapEnabled=true: Roadmap tab is present and opens the roadmap view (regression)", async () => {
    searchParams.tab = null;
    const user = userEvent.setup();
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={true} />);

    const roadmapTab = screen.getByRole("tab", { name: /roadmap/i });
    expect(roadmapTab).toBeTruthy();
    await user.click(roadmapTab);
    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
  });

  it("roadmapEnabled omitted (prop default): behaves as enabled — Roadmap tab present (regression for existing callers)", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c1" />);

    expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
  });

  it("roadmapEnabled=true + ?tab=roadmap deep-link: opens the Roadmap tab directly (regression for the existing deep-link)", () => {
    searchParams.tab = "roadmap";
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={true} />);

    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
  });
});

// ────────── COURSE member BLOCK (owner, 2026-08-08) ───────────────────────
// The fourth tab gate: "allow managers to turn off or on what blocks students
// see". Unlike the To-Dos/Weekly-Goals hide below (a global constant), this one
// is PER ORG and resolved SSR from User.hiddenMemberBlocks through the shared
// list in lib/org/member-blocks.ts. Dropping the tab is only the visible half —
// every member-facing course route also 404s (see
// lib/community/__tests__/member-blocks-course-gate.test.ts).
describe("CommunityMemberTabs · courseEnabled (member block) gating", () => {
  it("courseEnabled=false: the Course tab button does not render", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c1" courseEnabled={false} />);

    expect(screen.queryByRole("tab", { name: /course/i })).toBeNull();
    // Every other visible tab is unaffected — this is a PER-BLOCK toggle.
    expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
  });

  it("courseEnabled=false + ?tab=course deep-link: falls back to the first visible tab (Roadmap), never mounts MemberCourseView", () => {
    searchParams.tab = "course";
    render(<CommunityMemberTabs communityId="c1" courseEnabled={false} />);

    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
    expect(screen.queryByTestId("view-course")).toBeNull();
    expect(screen.queryByRole("tab", { name: /course/i })).toBeNull();
  });

  it("courseEnabled omitted (prop default): behaves as enabled (regression for existing callers)", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c1" />);

    expect(screen.getByRole("tab", { name: /course/i })).toBeTruthy();
  });

  it("courseEnabled=true + ?tab=course deep-link: opens the Course view (regression)", () => {
    searchParams.tab = "course";
    render(<CommunityMemberTabs communityId="c1" courseEnabled={true} />);

    expect(screen.getByTestId("view-course")).toBeTruthy();
  });

  it("a ?tab=course deep-link arriving AFTER mount is refused too", () => {
    searchParams.tab = null;
    const { rerender } = render(
      <CommunityMemberTabs communityId="c1" courseEnabled={false} />,
    );
    searchParams.tab = "course";
    rerender(<CommunityMemberTabs communityId="c1" courseEnabled={false} />);

    // First visible tab (Roadmap) stays mounted throughout — never Course.
    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
    expect(screen.queryByTestId("view-course")).toBeNull();
  });
});

// ────────── To-Dos / Weekly Goals ORG SETTING (owner, 2026-08-09) ──────────
// The fourth tab gate, alongside opportunitiesEnabled / roadmapEnabled /
// courseEnabled: the org-wide MASTER toggle `User.todosAndWeeklyGoalsEnabled`,
// resolved SSR and threaded in as `todosAndWeeklyGoalsEnabled`. Same mechanism
// (drop the entry, don't disable it), so a deep-link to a withheld tab falls
// back to the first visible tab exactly like a disabled `?tab=opportunities`.
//
// INVERTED, not deleted: these cases previously pinned the TEMPORARY hardcoded
// hide (2026-08-08), which had no "on" state to test at all — the prop is now
// passed explicitly in both directions. The DEFAULT (prop omitted → tabs
// present) and the leader/sidebar surfaces are pinned in
// components/community/__tests__/todos-weekly-goals-setting.test.tsx, which
// replaced the old reversibility file.
describe("CommunityMemberTabs · To-Dos / Weekly Goals org setting", () => {
  it("ON (the default): both tab buttons render", () => {
    searchParams.tab = null;
    render(
      <CommunityMemberTabs
        communityId="c-1"
        opportunitiesEnabled
        roadmapEnabled
      />,
    );

    expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
  });

  it("OFF: neither tab button renders (both are withheld by the one setting)", () => {
    searchParams.tab = null;
    render(
      <CommunityMemberTabs
        communityId="c-1"
        opportunitiesEnabled
        roadmapEnabled
        todosAndWeeklyGoalsEnabled={false}
      />,
    );

    expect(screen.queryByRole("tab", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("tab", { name: /weekly goals/i })).toBeNull();
    // The tabs that are NOT governed by it all still render (the gate is scoped).
    for (const label of [/course/i, /roadmap/i, /opportunities/i]) {
      expect(screen.getByRole("tab", { name: label })).toBeTruthy();
    }
  });

  it("OFF: `?tab=todos` deep-link falls back to the first visible tab (Course) — no tab, no MemberTodoView", () => {
    searchParams.tab = "todos";
    render(
      <CommunityMemberTabs
        communityId="c-1"
        todosAndWeeklyGoalsEnabled={false}
      />,
    );

    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-todos")).toBeNull();
    expect(screen.queryByRole("tab", { name: /to-dos/i })).toBeNull();
  });

  it("OFF: `?tab=weekly-goals` deep-link falls back to the first visible tab (Course) — no tab, no MemberWeeklyGoalsView", () => {
    searchParams.tab = "weekly-goals";
    render(
      <CommunityMemberTabs
        communityId="c-1"
        todosAndWeeklyGoalsEnabled={false}
      />,
    );

    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-weekly-goals")).toBeNull();
    expect(screen.queryByRole("tab", { name: /weekly goals/i })).toBeNull();
  });

  it("OFF: a deep-link that arrives AFTER mount is refused too (the effect uses the same visible-tab list)", () => {
    // Mount on the first visible tab (Course), then re-render as if
    // `?tab=todos` was pushed (the roadmap-lesson deep-link pattern). The
    // sync effect must not honor it.
    searchParams.tab = null;
    const { rerender } = render(
      <CommunityMemberTabs
        communityId="c-1"
        todosAndWeeklyGoalsEnabled={false}
      />,
    );
    expect(screen.getByTestId("view-course")).toBeTruthy();

    searchParams.tab = "todos";
    rerender(
      <CommunityMemberTabs
        communityId="c-1"
        todosAndWeeklyGoalsEnabled={false}
      />,
    );

    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-todos")).toBeNull();
  });

  it("ON: a deep-link that arrives AFTER mount IS honoured", () => {
    searchParams.tab = null;
    const { rerender } = render(
      <CommunityMemberTabs communityId="c-1" todosAndWeeklyGoalsEnabled />,
    );
    expect(screen.getByTestId("view-course")).toBeTruthy();

    searchParams.tab = "todos";
    rerender(
      <CommunityMemberTabs communityId="c-1" todosAndWeeklyGoalsEnabled />,
    );

    expect(screen.getByTestId("view-todos")).toBeTruthy();
  });
});

describe("CommunityMemberTabs · Resources tab", () => {
  it("Resources is always present (no master toggle)", () => {
    searchParams.tab = null;
    render(
      <CommunityMemberTabs
        communityId="c-1"
        opportunitiesEnabled={false}
        roadmapEnabled={false}
        courseEnabled={false}
        todosAndWeeklyGoalsEnabled={false}
      />,
    );
    expect(screen.getByRole("tab", { name: /resources/i })).toBeTruthy();
  });

  it("`?tab=resources` opens MemberResourcesView", () => {
    searchParams.tab = "resources";
    render(<CommunityMemberTabs communityId="c-1" />);
    expect(screen.getByTestId("view-resources")).toBeTruthy();
  });
});
