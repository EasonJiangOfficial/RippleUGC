// @vitest-environment jsdom
/**
 * WorkspacePersonBreakdown — the share-of-work donut AUGMENTS the list.
 *
 * Two failure modes this pins:
 *   1. the donut replacing the counts, so a per-client number needs a hover;
 *   2. the donut rendering when there is nothing to compare — a full ring at
 *      100% (one contributor) or an empty ring (no work), both of which read
 *      as a broken chart rather than as an honest "nothing to split".
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { WorkspacePersonBreakdown } from "@/components/workspace/dashboard/WorkspacePersonBreakdown";
import type { WorkspacePersonRow } from "@/components/workspace/dashboard/types";

afterEach(cleanup);

function rows(...counts: number[]): WorkspacePersonRow[] {
  return counts.map((count, i) => ({
    id: `c${i}`,
    name: `Client ${i}`,
    email: `c${i}@x.com`,
    count,
  }));
}

/** The donut prints the set's total in its hole; nothing else on this card does. */
function donutTotal(container: HTMLElement): HTMLElement | null {
  return container.querySelector(".nums");
}

describe("WorkspacePersonBreakdown — share donut", () => {
  it("draws the donut and STILL lists every raw count", () => {
    const { container } = render(
      <WorkspacePersonBreakdown title="By client (30d)" rows={rows(7, 4, 2)} />,
    );
    expect(donutTotal(container)?.textContent).toBe("13");
    for (const [name, count] of [
      ["Client 0", "7"],
      ["Client 1", "4"],
      ["Client 2", "2"],
    ] as const) {
      expect(screen.getByText(name)).toBeInTheDocument();
      expect(screen.getByText(count)).toBeInTheDocument();
    }
  });

  it("does NOT draw a ring when a single client did all the work", () => {
    // A one-slice donut is a full ring stating 100% — a shape with no
    // comparison in it. The list already says the same thing, better.
    const { container } = render(
      <WorkspacePersonBreakdown title="By client (30d)" rows={rows(9, 0, 0)} />,
    );
    expect(donutTotal(container)).toBeNull();
    expect(screen.getByText("9")).toBeInTheDocument();
  });

  it("does NOT draw an empty ring when nobody has any work in the window", () => {
    const { container } = render(
      <WorkspacePersonBreakdown title="By client (30d)" rows={rows(0, 0)} />,
    );
    expect(donutTotal(container)).toBeNull();
    expect(screen.getByText("Client 0")).toBeInTheDocument();
  });

  it("shows the honest empty message instead of a chart when there are no rows", () => {
    render(
      <WorkspacePersonBreakdown
        title="By client (7d)"
        rows={[]}
        emptyMessage="No client activity yet"
      />,
    );
    expect(screen.getByText("No client activity yet")).toBeInTheDocument();
  });
});
