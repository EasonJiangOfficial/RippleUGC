// @vitest-environment jsdom
/**
 * Component tests for PostingCadenceCalendar (the reusable heatmap).
 *
 * Covers:
 *   - renders one cell per day with the correct count + accessible label
 *   - hover tooltip text "{N} posts on {date}" (singular/plural)
 *   - the date label matches the UTC bucket day (no off-by-one TZ drift)
 *   - week/month rollups render their totals
 *   - empty-days state
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { PostingCadenceCalendar } from "@/components/charts/PostingCadenceCalendar";
import type { CadenceDay } from "@/lib/brand/creator-cadence";

afterEach(cleanup);

function days(...entries: [string, number][]): CadenceDay[] {
  return entries.map(([date, count]) => ({ date, count }));
}

describe("PostingCadenceCalendar — cells & labels", () => {
  it("renders a gridcell per day with the count in data + aria-label", () => {
    render(
      <PostingCadenceCalendar
        days={days(["2026-06-08", 3], ["2026-06-09", 0], ["2026-06-10", 1])}
      />,
    );
    const cells = screen.getAllByRole("gridcell");
    expect(cells).toHaveLength(3);
    expect(cells[0]).toHaveAttribute("data-count", "3");
    expect(cells[0]).toHaveAttribute("data-date", "2026-06-08");
  });

  it("labels a busy day with the plural 'posts' and the UTC date (no drift)", () => {
    render(<PostingCadenceCalendar days={days(["2026-06-08", 3])} />);
    const cell = screen.getByRole("gridcell");
    // Monday June 8, 2026 — must reflect the UTC bucket day exactly.
    expect(cell.getAttribute("aria-label")).toBe(
      "3 posts on Mon, Jun 8, 2026",
    );
  });

  it("uses singular 'post' for a single-post day", () => {
    render(<PostingCadenceCalendar days={days(["2026-06-08", 1])} />);
    expect(screen.getByRole("gridcell").getAttribute("aria-label")).toBe(
      "1 post on Mon, Jun 8, 2026",
    );
  });

  it("shows a hover tooltip with the day's label on mouse-enter", () => {
    render(<PostingCadenceCalendar days={days(["2026-06-08", 2])} />);
    const cell = screen.getByRole("gridcell");
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(cell);
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe("2 posts on Mon, Jun 8, 2026");
    fireEvent.mouseLeave(cell);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows the tooltip on keyboard focus (a11y)", () => {
    render(<PostingCadenceCalendar days={days(["2026-06-08", 1])} />);
    fireEvent.focus(screen.getByRole("gridcell"));
    expect(screen.getByRole("tooltip").textContent).toBe(
      "1 post on Mon, Jun 8, 2026",
    );
  });
});

describe("PostingCadenceCalendar — rollups", () => {
  it("renders posts-per-week and posts-per-month rollup totals", () => {
    render(
      <PostingCadenceCalendar
        days={days(["2026-06-08", 2])}
        weeks={[{ weekStart: "2026-06-08", count: 5 }]}
        months={[{ month: "2026-06", count: 12 }]}
        totalPosts={12}
      />,
    );
    expect(screen.getByText("Posts per week")).toBeTruthy();
    expect(screen.getByText("Posts per month")).toBeTruthy();
    // Rollup counts render.
    expect(screen.getByText("5")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
  });
});

describe("PostingCadenceCalendar — empty", () => {
  it("renders an empty-state message when there are no days", () => {
    render(<PostingCadenceCalendar days={[]} />);
    expect(screen.getByText(/No posting activity/i)).toBeTruthy();
    expect(screen.queryAllByRole("gridcell")).toHaveLength(0);
  });
});
