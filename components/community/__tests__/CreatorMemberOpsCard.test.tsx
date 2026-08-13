// @vitest-environment jsdom
/**
 * CreatorMemberOpsCard — tabbed shell for the leader creator-detail ops cards.
 * Verifies tab chrome switches panes, that the org `apiPrefix`/`orgLabel` are
 * threaded to EVERY pane, and that read-only "View as" reaches every pane that
 * can mutate.
 *
 * The prefix threading is the load-bearing part: this card is mounted by BOTH
 * leader creator-detail pages (community + brand), and each pane fetches
 * `${apiPrefix}/[id]/…`. A pane that ignored the prop and hardcoded
 * `/api/community/creators` would 403 for a brand leader (the community routes
 * are `requireCommunityLeader`-guarded) — invisible in a community-only test.
 * Children are stubbed (they have their own suites) but ECHO their props.
 *
 * ORG SETTING (owner, 2026-08-09): the To-dos + Weekly-goals TABS are governed
 * by `User.todosAndWeeklyGoalsEnabled`, which the card reads for its own lens
 * from that org's settings endpoint. It DEFAULTS ON, so this suite runs with
 * the endpoint stubbed enabled and now asserts all FOUR tabs. The OFF
 * direction, the fail-open path, and the per-lens endpoint choice are pinned in
 * `components/community/__tests__/todos-weekly-goals-setting.test.tsx` (which
 * replaced the old temporary-hide reversibility file); the panes' own read-only
 * behaviour stays in
 * `components/community/__tests__/member-ops-readonly.test.tsx`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** Stub pane that renders its own props so threading is observable. */
function paneStub(testid: string) {
  return (props: Record<string, unknown>) => (
    <div
      data-testid={testid}
      data-api-prefix={String(props.apiPrefix ?? "")}
      data-org-label={String(props.orgLabel ?? "")}
      data-embedded={String(props.embedded ?? "")}
      data-member-id={String(props.memberId ?? "")}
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
vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    motion: {
      div: React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
        const { initial, animate, exit, transition, whileTap, ...rest } = props;
        return React.createElement("div", { ...rest, ref });
      }),
    },
  };
});

import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";

/**
 * The card reads its lens's org settings on mount for the To-dos/Weekly-goals
 * master toggle. Stubbed ENABLED here (the requested default) so this suite
 * keeps exercising the full four-tab card; the disabled direction lives in
 * todos-weekly-goals-setting.test.tsx.
 */
const fetchMock = vi.fn(() =>
  Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ todosAndWeeklyGoalsEnabled: true }),
  }),
);
beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

const ORGS = [
  { apiPrefix: "/api/community/creators", orgLabel: "community" },
  { apiPrefix: "/api/brand/creators", orgLabel: "brand" },
] as const;

describe.each(ORGS)("CreatorMemberOpsCard [$orgLabel]", ({ apiPrefix, orgLabel }) => {
  it("defaults to Roadmap and switches panes on tab click", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );

    expect(screen.getByTestId("creator-member-ops-card")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /roadmap/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("pane-roadmap")).toBeTruthy();
    expect(screen.queryByTestId("pane-notes")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /^notes$/i }));
    expect(screen.getByTestId("pane-notes")).toBeTruthy();
    expect(screen.queryByTestId("pane-roadmap")).toBeNull();
  });

  it("renders all four tab labels on BOTH lenses (the setting defaults ON)", () => {
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );
    // INVERTED, not deleted: these four assertions previously pinned the
    // temporary 2026-08-08 hide (`toBeNull`). The owner's 2026-08-09 directive
    // is that the tabs come BACK by default on the coaching AND brand side —
    // this suite runs describe.each over both apiPrefixes.
    expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^notes$/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
  });

  it("threads this org's apiPrefix (and `embedded`) into EVERY pane", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );

    // All four panes — the setting defaults ON, so every tab is reachable here.
    const panes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of panes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      const pane = screen.getByTestId(testid);
      expect(pane.getAttribute("data-api-prefix")).toBe(apiPrefix);
      expect(pane.getAttribute("data-member-id")).toBe("m-1");
      // Every pane is a TAB PANE — the standalone card header must be stripped
      // (the brand page used to show a stray standalone "Weekly goals" header).
      expect(pane.getAttribute("data-embedded")).toBe("true");
    }
  });

  // Read-only "View as": the impersonation middleware 403s every non-GET, so
  // every mutating pane must be told — roadmap included since 2026-08-15 (the
  // leader "Mark done" check-off is itself a mutation). All four mutating
  // panes are reachable again now that the tabs default ON (their own
  // read-only behaviour stays pinned in member-ops-readonly.test.tsx).
  it("threads readOnly into the reachable MUTATING pane(s)", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
        readOnly
      />,
    );

    const mutatingPanes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of mutatingPanes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe("true");
    }
  });

  it("a normal session passes readOnly=false to those SAME panes (the guard can fail)", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );

    const mutatingPanes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of mutatingPanes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe("false");
    }
  });

  it("threads this org's apiPrefix (and `embedded`) into EVERY pane", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );

    const panes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of panes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      const pane = screen.getByTestId(testid);
      expect(pane.getAttribute("data-api-prefix")).toBe(apiPrefix);
      expect(pane.getAttribute("data-member-id")).toBe("m-1");
      // Every pane is a TAB PANE — the standalone card header must be stripped
      // (the brand page used to show a stray standalone "Weekly goals" header).
      expect(pane.getAttribute("data-embedded")).toBe("true");
    }
  });

  // Read-only "View as": the impersonation middleware 403s every non-GET, so
  // the mutating panes must be told — roadmap included since 2026-08-15 (see
  // above); the assertion below names all four mutating panes explicitly.
  it("threads readOnly into the three MUTATING panes", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
        readOnly
      />,
    );

    const mutatingPanes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of mutatingPanes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe("true");
    }
  });

  it("a normal session passes readOnly=false to those SAME panes (the guard can fail)", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );

    const mutatingPanes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
      [/to-dos/i, "pane-todos"],
      [/weekly goals/i, "pane-weekly-goals"],
      [/^notes$/i, "pane-notes"],
    ];
    for (const [tabName, testid] of mutatingPanes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe("false");
    }
  });

  it("passes this org's label to the weekly-goal composer", async () => {
    const user = userEvent.setup();
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );
    await user.click(screen.getByRole("tab", { name: /weekly goals/i }));
    expect(
      screen.getByTestId("pane-weekly-goals").getAttribute("data-org-label"),
    ).toBe(orgLabel);
  });
});
