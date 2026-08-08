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
 * TEMPORARY OWNER HIDE (2026-08-08): the To-dos + Weekly-goals TABS are
 * withheld by the one switch in `lib/community/hidden-tabs.ts`, so this suite
 * exercises the two tabs that remain (Roadmap · Notes) and asserts the hidden
 * two are gone. The threading/read-only coverage for the hidden panes is NOT
 * lost — it moved to
 * `components/community/__tests__/temporarily-hidden-tabs.test.tsx` (same card,
 * switch mocked OFF) and `components/community/__tests__/member-ops-readonly.test.tsx`
 * (the panes rendered directly). Restore the assertions here when the switch
 * flips back.
 */
import { describe, it, expect, vi } from "vitest";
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

  it("renders the VISIBLE tab labels — To-dos + Weekly goals are hidden on BOTH lenses", () => {
    render(
      <CreatorMemberOpsCard
        memberId="m-1"
        apiPrefix={apiPrefix}
        orgLabel={orgLabel}
      />,
    );
    expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^notes$/i })).toBeTruthy();
    // Temporary owner hide — applied to the community AND brand lens (this
    // suite runs describe.each over both apiPrefixes), and the panes are never
    // mounted either.
    expect(screen.queryByRole("tab", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("tab", { name: /weekly goals/i })).toBeNull();
    expect(screen.queryByTestId("pane-todos")).toBeNull();
    expect(screen.queryByTestId("pane-weekly-goals")).toBeNull();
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

    // Only the VISIBLE tabs (the hidden two are covered with the switch mocked
    // off in temporarily-hidden-tabs.test.tsx).
    const panes: [RegExp, string][] = [
      [/roadmap/i, "pane-roadmap"],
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
  // the mutating panes must be told. The roadmap pane is deliberately excluded
  // — it has no write path at all. While the temporary owner hide is on, Notes
  // is the only REACHABLE mutating pane here; the to-dos/weekly-goals threading
  // is pinned with the switch mocked off in temporarily-hidden-tabs.test.tsx
  // (and those panes' own read-only behavior in member-ops-readonly.test.tsx).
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

    const mutatingPanes: [RegExp, string][] = [[/^notes$/i, "pane-notes"]];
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

    const mutatingPanes: [RegExp, string][] = [[/^notes$/i, "pane-notes"]];
    for (const [tabName, testid] of mutatingPanes) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      expect(screen.getByTestId(testid).getAttribute("data-read-only")).toBe("false");
    }
  });
});
