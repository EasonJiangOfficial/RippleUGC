// @vitest-environment jsdom
/**
 * WorkspaceQueueBars — the queue-state donut (owner: "all these things
 * should be represented in pie charts and graphs, similar to the student
 * analytics page"). Reuses the SAME `Donut` primitive that page
 * (app/community/dashboard/charts/chart-kit.tsx) uses.
 *
 * Two things must hold:
 *   - the chart AUGMENTS the existing raw-number list, never replaces it;
 *   - an empty queue renders an explicit "no data" message, never a
 *     zero-value pie (a full/empty circle would be a lie about the data).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { WorkspaceQueueBars } from "@/components/workspace/dashboard/WorkspaceQueueBars";

// recharts → inert stubs: jsdom has no layout, so ResponsiveContainer would
// render nothing anyway. Same stub shape as
// app/brand/dashboard/__tests__/CreatorShareSection.test.tsx.
vi.mock("recharts", () => {
  const React = require("react");
  const stub = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const empty = () => null;
  return {
    ResponsiveContainer: stub,
    PieChart: stub,
    Pie: stub,
    Cell: empty,
    Tooltip: empty,
  };
});

describe("WorkspaceQueueBars", () => {
  it("shows the donut center total AND keeps the raw per-state numbers (augment, not evict)", () => {
    render(
      <WorkspaceQueueBars
        title="Queue snapshot"
        bars={[
          { label: "Not started editing", count: 3 },
          { label: "Editing", count: 2 },
        ]}
      />,
    );

    // Donut center readout — the composition view.
    expect(screen.getByText("5")).toBeInTheDocument(); // total
    expect(screen.getByText("Queue total")).toBeInTheDocument();
    // The pre-existing raw-number list is UNTOUCHED — still there, still
    // legible on its own.
    expect(screen.getByText("Not started editing")).toBeInTheDocument();
    expect(screen.getByText("Editing")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it('an empty queue renders an explicit "no data" message, never a zero-value pie', () => {
    const { container } = render(
      <WorkspaceQueueBars
        title="Queue snapshot"
        bars={[]}
        emptyMessage="No data for this period"
      />,
    );

    expect(screen.getByText("No data for this period")).toBeInTheDocument();
    // No chart, no legend list — the empty branch renders NOTHING else.
    expect(container.querySelector("ul")).toBeNull();
    expect(screen.queryByText("Queue total")).toBeNull();
  });

  it("also treats all-zero bars (present rows, zero counts) as empty — not a full/empty-lying pie", () => {
    render(
      <WorkspaceQueueBars
        title="Queue snapshot"
        bars={[
          { label: "Not started editing", count: 0 },
          { label: "Editing", count: 0 },
        ]}
        emptyMessage="No data for this period"
      />,
    );

    expect(screen.getByText("No data for this period")).toBeInTheDocument();
    expect(screen.queryByText("Queue total")).toBeNull();
  });
});
