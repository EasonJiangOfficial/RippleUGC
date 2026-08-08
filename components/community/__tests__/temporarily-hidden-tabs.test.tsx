// @vitest-environment jsdom
/**
 * REVERSIBILITY pin for the temporary To-Dos / Weekly-Goals hide (owner,
 * 2026-08-08).
 *
 * The hide is ONE switch — `HIDE_TODOS_AND_WEEKLY_GOALS` in
 * `lib/community/hidden-tabs.ts` — read by all three surfaces that list those
 * tabs. Every OTHER suite asserts the hidden state against the REAL switch
 * (CommunityMemberTabs.test.tsx · CreatorProgramNav.test.tsx ·
 * CreatorMemberOpsCard.test.tsx). This file is the mirror: it mocks the module
 * into its OFF state and proves that flipping that single constant brings the
 * tabs back on the member tab bar, the member sidebar, AND both leader
 * creator-detail lenses — i.e. nothing was deleted and re-enabling really is a
 * one-line change.
 *
 * It doubles as the surviving coverage for the leader card's prop threading
 * into the two hidden panes (apiPrefix / orgLabel / readOnly), which the
 * CreatorMemberOpsCard suite can no longer reach while the tabs are hidden.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// THE SWITCH, mocked OFF. Everything below renders as it will the moment the
// real constant flips back to `false`.
vi.mock("@/lib/community/hidden-tabs", () => ({
  HIDE_TODOS_AND_WEEKLY_GOALS: false,
  TEMPORARILY_HIDDEN_TAB_IDS: ["todos", "weekly-goals"] as const,
  isTemporarilyHiddenTab: () => false,
}));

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
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/creator/programs")) {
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
              },
            ],
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("switch OFF · member tab bar (CommunityMemberTabs)", () => {
  it("both tab buttons return", () => {
    render(<CommunityMemberTabs communityId="c-1" />);
    // role="tab", not "button": the bar renders via the shared
    // components/ui/Tabs primitive, whose explicit role REPLACES the implicit
    // button role. Same assertion, real accessible role.
    expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
  });

  it("`?tab=todos` deep-links straight into MemberTodoView again", () => {
    searchParams.tab = "todos";
    render(<CommunityMemberTabs communityId="c-1" />);
    expect(screen.getByTestId("view-todos")).toBeTruthy();
    expect(screen.queryByTestId("view-members")).toBeNull();
  });

  it("`?tab=weekly-goals` deep-links straight into MemberWeeklyGoalsView again", () => {
    searchParams.tab = "weekly-goals";
    render(<CommunityMemberTabs communityId="c-1" />);
    expect(screen.getByTestId("view-weekly-goals")).toBeTruthy();
    expect(screen.queryByTestId("view-members")).toBeNull();
  });
});

describe("switch OFF · member sidebar (CreatorProgramNav)", () => {
  it("both deep links return with their original hrefs", async () => {
    render(<CreatorProgramNav />);
    await screen.findByText("Creator Catalyst");

    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: /to-dos/i }).getAttribute("href"),
      ).toBe("/community-view/community-1?tab=todos"),
    );
    expect(
      screen.getByRole("link", { name: /weekly goals/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=weekly-goals");
  });
});

const ORGS = [
  { apiPrefix: "/api/community/creators", orgLabel: "community" },
  { apiPrefix: "/api/brand/creators", orgLabel: "brand" },
] as const;

describe.each(ORGS)(
  "switch OFF · leader member-ops card [$orgLabel]",
  ({ apiPrefix, orgLabel }: { apiPrefix: MemberOpsApiPrefix; orgLabel: string }) => {
    it("all four tabs return and the hidden panes still receive apiPrefix/orgLabel", async () => {
      const user = userEvent.setup();
      render(
        <CreatorMemberOpsCard
          memberId="m-1"
          apiPrefix={apiPrefix}
          orgLabel={orgLabel}
        />,
      );

      expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /^notes$/i })).toBeTruthy();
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

    it("read-only 'View as' still reaches both hidden panes", async () => {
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
  },
);
