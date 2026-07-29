// @vitest-environment jsdom
/**
 * CreatorMemberOpsCard — tabbed shell for leader community creator-detail ops.
 * Verifies tab chrome switches panes; children are stubbed (own suites).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/community/MemberRoadmapProgressCard", () => ({
  MemberRoadmapProgressCard: () => <div data-testid="pane-roadmap" />,
}));
vi.mock("@/components/community/CreatorTodoEditor", () => ({
  CreatorTodoEditor: () => <div data-testid="pane-todos" />,
}));
vi.mock("@/components/community/CreatorWeeklyGoalEditor", () => ({
  CreatorWeeklyGoalEditor: () => <div data-testid="pane-weekly-goals" />,
}));
vi.mock("@/components/community/CreatorInfoCard", () => ({
  CreatorInfoCard: () => <div data-testid="pane-notes" />,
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

describe("CreatorMemberOpsCard", () => {
  it("defaults to Roadmap and switches panes on tab click", async () => {
    const user = userEvent.setup();
    render(<CreatorMemberOpsCard memberId="m-1" />);

    expect(screen.getByTestId("creator-member-ops-card")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /roadmap/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("pane-roadmap")).toBeTruthy();
    expect(screen.queryByTestId("pane-todos")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /to-dos/i }));
    expect(screen.getByTestId("pane-todos")).toBeTruthy();
    expect(screen.queryByTestId("pane-roadmap")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /weekly goals/i }));
    expect(screen.getByTestId("pane-weekly-goals")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /^notes$/i }));
    expect(screen.getByTestId("pane-notes")).toBeTruthy();
    expect(screen.queryByTestId("pane-weekly-goals")).toBeNull();
  });

  it("renders all four tab labels", () => {
    render(<CreatorMemberOpsCard memberId="m-1" />);
    expect(screen.getByRole("tab", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /weekly goals/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^notes$/i })).toBeTruthy();
  });
});
