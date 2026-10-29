// @vitest-environment jsdom
/**
 * REACHABILITY pin for the ORG-WIDE To-Dos + Weekly Goals setting
 * (`User.todosAndWeeklyGoalsEnabled`, owner 2026-08-09: *"by default it should
 * be on, you should be able to disable it for everyone in settings"*).
 *
 * REPLACES `temporarily-hidden-tabs.test.tsx` (git-renamed, not deleted): that
 * file's SUBJECT was the hardcoded `HIDE_TODOS_AND_WEEKLY_GOALS` constant, which
 * this change removes, so pinning it verbatim was impossible. It mocked the
 * constant OFF and proved the tabs came back on four surfaces. This file pins
 * the SAME four surfaces over the SAME two tabs, but in BOTH directions against
 * the real setting — a strict superset of what it used to cover, including the
 * prop-threading coverage for the two panes that lived here.
 *
 * The four surfaces (derived from the one shared predicate in
 * lib/org/todos-weekly-goals.ts, which every one of them filters through):
 *   1. the MEMBER tab bar          CommunityMemberTabs   (SSR prop)
 *   2. the MEMBER sidebar          CreatorProgramNav     (/api/creator/programs)
 *   3. the LEADER member-ops card  CreatorMemberOpsCard  · community lens
 *   4.            "                        "             · brand lens
 * Both leader lenses are checked because the owner asked for the setting to
 * cover the coaching side AND the brand side, not only students.
 *
 * DEFAULT ON is asserted as its own case on every surface: an omitted prop, an
 * older payload with no such field, and a settings fetch that fails must all
 * SHOW the tabs. That is the deploy-day behaviour the owner asked for, and the
 * thing a regression would silently reverse.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) => (k === "tab" ? searchParams.tab : null),
  }),
  usePathname: () => "/dashboard",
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
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: stub("view-todos"),
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: stub("view-weekly-goals"),
}));
vi.mock("@/components/community/MemberResourcesView", () => ({
  MemberResourcesView: stub("view-resources"),
}));

/** Leader member-ops panes: stubs that ECHO their props (threading is observable). */
function paneStub(testid: string) {
  return (props: Record<string, unknown>) => (
    <div
      data-testid={testid}
      data-api-prefix={String(props.apiPrefix ?? "")}
      data-org-label={String(props.orgLabel ?? "")}
      data-read-only={String(props.readOnly ?? "")}
    />
  );
}
vi.mock("@/components/community/MemberRoadmapProgressCard", () => ({
  MemberRoadmapProgressCard: paneStub("pane-roadmap"),
}));
vi.mock("@/components/community/CreatorTodoEditor", () => ({
  CreatorTodoEditor: paneStub("pane-todos"),
}));
vi.mock("@/components/community/CreatorWeeklyGoalEditor", () => ({
  CreatorWeeklyGoalEditor: paneStub("pane-weekly-goals"),
}));
vi.mock("@/components/community/CreatorInfoCard", () => ({
  CreatorInfoCard: paneStub("pane-notes"),
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";
import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";
import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";
import { MEMBER_OPS_SETTINGS_ENDPOINT } from "@/components/community/member-ops-api";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

const fetchMock = vi.fn();

/**
 * Stub the two endpoints these surfaces read.
 *
 * `programField` / `settingsField` are set to `undefined` in the DEFAULT-ON
 * cases to model an OLDER payload that predates the column — the fail-open path
 * the components document. Passing `false` models a disabled org.
 */
function stubApis(opts: {
  programField?: boolean;
  settingsField?: boolean;
  settingsOk?: boolean;
} = {}) {
  const { programField, settingsField, settingsOk = true } = opts;
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/creator/programs")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            programs: [
              {
                id: "community-1",
                name: "Creator Catalyst",
                orgType: "COMMUNITY",
                roadmapEnabled: true,
                opportunitiesEnabled: true,
                relation: "MEMBER",
                ...(programField === undefined
                  ? {}
                  : { todosAndWeeklyGoalsEnabled: programField }),
              },
            ],
          }),
      });
    }
    if (href.includes("/settings")) {
      if (!settingsOk) return Promise.reject(new Error("network"));
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            settingsField === undefined
              ? {}
              : { todosAndWeeklyGoalsEnabled: settingsField },
          ),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
  stubApis();
  vi.stubGlobal("fetch", fetchMock);
});

// ── 1. MEMBER TAB BAR ───────────────────────────────────────────────────────

describe("setting · member tab bar (CommunityMemberTabs)", () => {
  it("Member dashboard ON: To-Dos and Weekly Goals render on the member tab bar", () => {
    render(<CommunityMemberTabs communityId="c-1" todosAndWeeklyGoalsEnabled />);
    expect(screen.getByRole("button", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /weekly goals/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /dashboard/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /course/i })).toBeTruthy();
  });

  it("ON: `?tab=todos` opens To-Dos", () => {
    searchParams.tab = "todos";
    render(
      <CommunityMemberTabs communityId="c-1" todosAndWeeklyGoalsEnabled />,
    );
    expect(screen.getByTestId("view-todos")).toBeTruthy();
    expect(screen.queryByTestId("view-course")).toBeNull();
  });

  it("ON: `?tab=weekly-goals` opens Weekly Goals", () => {
    searchParams.tab = "weekly-goals";
    render(
      <CommunityMemberTabs communityId="c-1" todosAndWeeklyGoalsEnabled />,
    );
    expect(screen.getByTestId("view-weekly-goals")).toBeTruthy();
    expect(screen.queryByTestId("view-course")).toBeNull();
  });

  it("OFF: neither tab button renders, and the student tabs stay", () => {
    render(
      <CommunityMemberTabs
        communityId="c-1"
        opportunitiesEnabled
        roadmapEnabled
        todosAndWeeklyGoalsEnabled={false}
      />,
    );
    expect(screen.queryByRole("button", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /weekly goals/i })).toBeNull();
    for (const label of [/dashboard/i, /course/i, /opportunities/i, /resources/i, /roadmap/i]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it.each(["todos", "weekly-goals"])(
    "OFF: `?tab=%s` falls back to Dashboard and never mounts the pane",
    (tab) => {
      searchParams.tab = tab;
      render(
        <CommunityMemberTabs
          communityId="c-1"
          todosAndWeeklyGoalsEnabled={false}
        />,
      );
      expect(screen.getByTestId("view-members")).toBeTruthy();
      expect(screen.queryByTestId("view-todos")).toBeNull();
      expect(screen.queryByTestId("view-weekly-goals")).toBeNull();
    },
  );
});

// ── 2. MEMBER SIDEBAR ───────────────────────────────────────────────────────

describe("setting · member sidebar (CreatorProgramNav)", () => {
  it("DEFAULT ON (field absent from the payload): both deep links render with their hrefs", async () => {
    render(<CreatorProgramNav />);
    // The program nav groups by ORG now, with the role as a sub-heading
    // INSIDE it (and omitted entirely when the viewer holds one relation),
    // so the org row is the readiness signal, not "Student · <org>".
    await screen.findByText("Creator Catalyst");

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy(),
    );
    expect(screen.getByRole("link", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /weekly goals/i })).toBeTruthy();
  });

  it("OFF: both deep links stay dropped, the student program links stay", async () => {
    stubApis({ programField: false });
    render(<CreatorProgramNav />);
    // The program nav groups by ORG now, with the role as a sub-heading
    // INSIDE it (and omitted entirely when the viewer holds one relation),
    // so the org row is the readiness signal, not "Student · <org>".
    await screen.findByText("Creator Catalyst");

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /weekly goals/i })).toBeNull();
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
  });
});

// ── 3 + 4. LEADER MEMBER-OPS CARD, BOTH LENSES ──────────────────────────────

const ORGS = [
  { apiPrefix: "/api/community/creators", orgLabel: "community" },
  { apiPrefix: "/api/brand/creators", orgLabel: "brand" },
] as const;

describe.each(ORGS)(
  "setting · leader member-ops card [$orgLabel]",
  ({ apiPrefix, orgLabel }: { apiPrefix: MemberOpsApiPrefix; orgLabel: string }) => {
    it("reads the flag from THIS lens's own settings endpoint", async () => {
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
        />,
      );
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(
            (c: unknown[]) =>
              String(c[0]) === MEMBER_OPS_SETTINGS_ENDPOINT[apiPrefix],
          ),
        ).toBe(true),
      );
    });

    it("DEFAULT ON: all four tabs render and both panes receive apiPrefix/orgLabel", async () => {
      const user = userEvent.setup();
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
        />,
      );

      expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
      // 2026-10-23 ruling: the "Notes" tab is labelled "Info" (tab id stays "notes").
      expect(screen.getByRole("tab", { name: /^info$/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();

      await user.click(screen.getByRole("tab", { name: /to-dos/i }));
      expect(
        screen.getByTestId("pane-todos").getAttribute("data-api-prefix"),
      ).toBe(apiPrefix);

      await user.click(screen.getByRole("tab", { name: /weekly goals/i }));
      const goals = screen.getByTestId("pane-weekly-goals");
      expect(goals.getAttribute("data-api-prefix")).toBe(apiPrefix);
      // The weekly-goal composer's "assigns to the week of … (community|brand)"
      // wording comes from this prop.
      expect(goals.getAttribute("data-org-label")).toBe(orgLabel);
    });

    it("ON: read-only 'View as' still reaches both panes", async () => {
      const user = userEvent.setup();
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
          readOnly
        />,
      );

      for (const [tabName, testid] of [
        [/to-dos/i, "pane-todos"],
        [/weekly goals/i, "pane-weekly-goals"],
      ] as const) {
        await user.click(screen.getByRole("tab", { name: tabName }));
        expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe(
          "true",
        );
      }
    });

    it("OFF: both tabs disappear on THIS lens, Roadmap + Info stay", async () => {
      stubApis({ settingsField: false });
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
        />,
      );

      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: /to-dos/i })).toBeNull(),
      );
      expect(screen.queryByRole("tab", { name: /weekly goals/i })).toBeNull();
      expect(screen.queryByTestId("pane-todos")).toBeNull();
      expect(screen.queryByTestId("pane-weekly-goals")).toBeNull();
      // Scoped: the tabs this setting does NOT govern are untouched.
      expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
      // 2026-10-23 ruling: the "Notes" tab is labelled "Info" (tab id stays "notes").
      expect(screen.getByRole("tab", { name: /^info$/i })).toBeTruthy();
    });

    it("a FAILED settings read leaves the tabs SHOWING (fail open, never flash-hide)", async () => {
      stubApis({ settingsOk: false });
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
        />,
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
    });
  },
);
