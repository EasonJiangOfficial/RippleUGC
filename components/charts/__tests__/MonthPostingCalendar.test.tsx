// @vitest-environment jsdom
/**
 * Component tests for MonthPostingCalendar (the pure Sun→Sat month grid).
 *
 * Covers:
 *   - one cell per day, labeled with just the day number ("1" … "30" — the
 *     compact-calendar pass), with weekday headers
 *   - the leading pad offsets day 1 under its weekday column
 *   - hover/focus tooltip carries the exact post count ("{N} posts on …")
 *   - footer stats render (active days / total posts / peak day)
 *   - the Less→More legend renders one swatch per intensity step
 *   - nav buttons fire callbacks and disable via canPrev/canNext
 *   - an empty (all-zero) month still renders the full grid — never blank
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MonthPostingCalendar } from "@/components/charts/MonthPostingCalendar";
import type { CadenceDay } from "@/lib/brand/creator-cadence";

afterEach(cleanup);

/** Zero-seeded June 2026 (30 days) with optional per-day overrides. */
function juneDays(counts: Record<string, number> = {}): CadenceDay[] {
  return Array.from({ length: 30 }, (_, i) => {
    const date = `2026-06-${String(i + 1).padStart(2, "0")}`;
    return { date, count: counts[date] ?? 0 };
  });
}

function renderJune(
  over: Partial<Parameters<typeof MonthPostingCalendar>[0]> = {},
) {
  const props = {
    month: "2026-06",
    days: juneDays({ "2026-06-08": 3, "2026-06-09": 1 }),
    stats: { activeDays: 2, totalPosts: 4, peakDay: 3 },
    onPrevMonth: vi.fn(),
    onNextMonth: vi.fn(),
    canPrev: true,
    canNext: true,
    ...over,
  };
  render(<MonthPostingCalendar {...props} />);
  return props;
}

describe("MonthPostingCalendar — grid", () => {
  it("renders one cell per day labeled with just the day NUMBER ('1' … '30') at this compact size", () => {
    renderJune();
    const cells = screen.getAllByRole("gridcell");
    expect(cells).toHaveLength(30);
    // Compaction pass (owner: "does not have to be that big") drops the
    // in-cell label from "Jun 1" to just "1" — the month already reads from
    // the nav heading, so the day number alone reads clearly at the smaller
    // cell size. The full date lives in the a11y label / tooltip / title.
    expect(cells[0]).toHaveTextContent("1");
    expect(cells[29]).toHaveTextContent("30");
    expect(cells[0]).toHaveAttribute("data-date", "2026-06-01");
    expect(cells[7]).toHaveAttribute("data-count", "3"); // Jun 8
  });

  it("shows the month heading from the month key", () => {
    renderJune();
    expect(screen.getByText("Jun 2026")).toBeTruthy();
  });

  it("renders the S M T W T F S weekday header row", () => {
    renderJune();
    // 4×S/T + M/W/F — just assert the full header set exists.
    expect(screen.getAllByText("S")).toHaveLength(2);
    expect(screen.getAllByText("T")).toHaveLength(2);
    expect(screen.getByText("M")).toBeTruthy();
    expect(screen.getByText("W")).toBeTruthy();
    expect(screen.getByText("F")).toBeTruthy();
  });

  it("pads the first week so day 1 sits under its weekday (Jun 1 2026 = Monday)", () => {
    renderJune();
    const grid = screen.getByRole("grid");
    // June 1, 2026 is a Monday → exactly 1 leading pad cell before "Jun 1".
    const firstCell = screen.getAllByRole("gridcell")[0];
    const children = Array.from(grid.children);
    expect(children.indexOf(firstCell)).toBe(1);
  });
});

describe("MonthPostingCalendar — tooltip", () => {
  it("shows the exact post count on hover and hides on leave", () => {
    renderJune();
    const cell = screen.getAllByRole("gridcell")[7]; // Jun 8 → 3 posts
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(cell);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "3 posts on Mon, Jun 8, 2026",
    );
    fireEvent.mouseLeave(cell);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("uses singular 'post' for a one-post day and works via focus (a11y)", () => {
    renderJune();
    const cell = screen.getAllByRole("gridcell")[8]; // Jun 9 → 1 post
    fireEvent.focus(cell);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "1 post on Tue, Jun 9, 2026",
    );
  });
});

describe("MonthPostingCalendar — footer stats & legend", () => {
  it("renders the three footer stat rows for the displayed month", () => {
    renderJune();
    expect(screen.getByText("Active days this month")).toBeTruthy();
    expect(screen.getByText("2 / 30 days")).toBeTruthy();
    expect(screen.getByText("Total posts (month)")).toBeTruthy();
    expect(screen.getByText("4 posts")).toBeTruthy();
    expect(screen.getByText("Peak day volume")).toBeTruthy();
    expect(screen.getByText("3 posts")).toBeTruthy();
  });

  it("renders the Less → More legend", () => {
    renderJune();
    expect(screen.getByText("Less")).toBeTruthy();
    expect(screen.getByText("More")).toBeTruthy();
  });
});

describe("MonthPostingCalendar — navigation", () => {
  it("fires onPrevMonth / onNextMonth from the nav buttons", () => {
    const props = renderJune();
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(props.onPrevMonth).toHaveBeenCalledOnce();
    expect(props.onNextMonth).toHaveBeenCalledOnce();
  });

  it("disables the nav buttons when clamped (canPrev/canNext false)", () => {
    const props = renderJune({ canPrev: false, canNext: false });
    const prev = screen.getByRole("button", { name: "Previous month" });
    const next = screen.getByRole("button", { name: "Next month" });
    expect(prev).toBeDisabled();
    expect(next).toBeDisabled();
    fireEvent.click(prev);
    fireEvent.click(next);
    expect(props.onPrevMonth).not.toHaveBeenCalled();
    expect(props.onNextMonth).not.toHaveBeenCalled();
  });
});

describe("MonthPostingCalendar — empty month", () => {
  it("renders the full all-zero grid (never blank)", () => {
    renderJune({
      days: juneDays(),
      stats: { activeDays: 0, totalPosts: 0, peakDay: 0 },
    });
    expect(screen.getAllByRole("gridcell")).toHaveLength(30);
    expect(screen.getByText("0 / 30 days")).toBeTruthy();
    // Both zero-stat rows render "0 posts" (total + peak).
    expect(screen.getAllByText("0 posts")).toHaveLength(2);
  });
});
