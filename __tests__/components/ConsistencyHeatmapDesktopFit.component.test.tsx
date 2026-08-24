// @vitest-environment jsdom
/**
 * Posting-consistency heatmap — desktop column-fitting rework.
 *
 * Owner rejected the first #986 pass (cells GREW to fill the card's width,
 * verbatim: "The post consistency GitHub style component is too elongated.
 * It's too fucking long.") and redirected: "Just add more days onto the
 * post consistency thing… So then it's fully filled out. The entire row is
 * fully filled out." — fill the width with MORE WEEK-COLUMNS, cell size
 * fixed. These tests lock the rework:
 *
 *   1. Cell size stays fixed (≤12px) even at a very wide measured width —
 *      regression guard against the rejected 18px-growth behavior.
 *   2. The column count grows PAST the natural (fetched) week count to
 *      fill a wide card — but the header label reports the span the DATA
 *      covers (the payload's `windowDays`), NEVER the fitted count.
 *      CONTRACT CORRECTION (2026-08-24): this used to assert the label
 *      followed `fittedWeeks * 7`. That made the label a function of the
 *      viewer's CARD WIDTH rather than of the data, and since the extra
 *      columns are zero-state padding, a card measured at 1200px happily
 *      claimed "last 581 days" over 365 days of history. The owner met it as
 *      the SAME creator reading "last 553 days" in their own tab and "last
 *      679 days" in an org leader's wider shell minutes later, which looked
 *      like a data-scoping bug and was not one. The label must never
 *      over-claim; when the widen refetch really does return more history,
 *      the label follows the NEW payload.
 *   3. A measured width that ISN'T wide enough to add columns leaves the
 *      natural/mobile-fallback column count alone (doesn't shrink it).
 *   4. Widening beyond the loaded 365-day window re-requests
 *      `?days=` from the same endpoint; until/unless that resolves with
 *      more real history, the extra columns render as zero-state (not
 *      missing) cells — the row is still completely filled.
 *
 * Uses a fake ResizeObserver that synchronously reports a configurable
 * width (the real ResizeObserver global stub in vitest.setup.ts is a
 * no-op, which is what __tests__/components/ConsistencyHeatmapMobile.
 * component.test.tsx relies on for the natural/unmeasured fallback path —
 * unchanged, untouched by this file).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/ui/GlassCard", () => ({
  GlassCard: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
}));

vi.mock("@/components/ui/Spinner", () => ({
  Spinner: () => <div data-testid="spinner" />,
}));

import { ConsistencyHeatmap } from "@/components/dashboard/ConsistencyHeatmap";

interface DayBucket {
  date: string;
  count: number;
}

/** Build an N-day contiguous window ending 2026-06-09 (a Tuesday). */
function makeDays(count: number): DayBucket[] {
  const days: DayBucket[] = [];
  const end = new Date(2026, 5, 9); // 2026-06-09
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.push({ date: iso, count: i % 7 === 0 ? 3 : 0 });
  }
  return days;
}

function jsonResponse(body: unknown) {
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve(body),
  } as unknown as Response);
}

/** A ResizeObserver whose `observe()` synchronously fires the callback with
 *  a fixed fake content-rect width — simulates a real, already-laid-out
 *  card (unlike the global jsdom stub, which never calls back). */
function installFakeResizeObserver(width: number) {
  class FakeResizeObserver {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(target: Element) {
      this.cb(
        [
          {
            target,
            contentRect: { width } as DOMRectReadOnly,
          } as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
}

/** Find the week-columns grid (identified by its `gridAutoFlow: column` inline style). */
function findWeekGrid(container: HTMLElement): HTMLElement {
  const grids = Array.from(
    container.querySelectorAll<HTMLElement>("div[style]"),
  ).filter((el) => el.style.gridAutoFlow === "column");
  expect(grids.length).toBe(1);
  return grids[0]!;
}

function columnCount(grid: HTMLElement): number {
  const match = grid.style.gridTemplateColumns.match(/repeat\((\d+),/);
  return match ? parseInt(match[1]!, 10) : 0;
}

function cellPx(grid: HTMLElement): number {
  const match = grid.style.gridTemplateColumns.match(/repeat\(\d+,\s*(\d+)px\)/);
  return match ? parseInt(match[1]!, 10) : 0;
}

describe("ConsistencyHeatmap — desktop column fitting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the cell size fixed (≤12px) even at a very wide measured width", async () => {
    const fetchMock = vi.fn((url: string) =>
      jsonResponse({
        windowDays: 365,
        days: makeDays(365),
        totalPosts: 52,
        currentStreak: 4,
        longestStreak: 9,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    installFakeResizeObserver(1600); // very wide card

    const { container } = render(<ConsistencyHeatmap />);
    await screen.findByTestId("heatmap-scroll");

    await waitFor(() => {
      const grid = findWeekGrid(container);
      expect(columnCount(grid)).toBeGreaterThan(53); // grew past the natural ~53 weeks
    });

    const grid = findWeekGrid(container);
    // Never balloons past the hard fill ceiling — the rejected 18px growth
    // path is gone.
    expect(cellPx(grid)).toBeLessThanOrEqual(12);
    expect(cellPx(grid)).toBeGreaterThanOrEqual(11);
    expect(grid.style.gridTemplateRows).toMatch(/^repeat\(7, (11|12)px\)$/);
  });

  it("grows the column count to fill the card WITHOUT over-claiming the label", async () => {
    // The server keeps answering with 365 days however wide the card gets —
    // the realistic case for a creator with only a year of history.
    const fetchMock = vi.fn(() =>
      jsonResponse({
        windowDays: 365,
        days: makeDays(365),
        totalPosts: 52,
        currentStreak: 4,
        longestStreak: 9,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    installFakeResizeObserver(1200);

    const { container } = render(<ConsistencyHeatmap />);
    await screen.findByTestId("heatmap-scroll");

    let grid = findWeekGrid(container);
    await waitFor(() => {
      grid = findWeekGrid(container);
      expect(columnCount(grid)).toBeGreaterThan(53);
    });

    // The grid DOES fill the card — the owner's original ask is intact...
    const fittedWeeks = columnCount(grid);
    expect(fittedWeeks * 7).toBeGreaterThan(365);

    // ...but the label states only what the data covers. This is the
    // assertion that fails if the label is ever wired back to the layout.
    expect(screen.getByText("last 365 days")).toBeInTheDocument();
    expect(
      screen.queryByText(`last ${fittedWeeks * 7} days`),
    ).not.toBeInTheDocument();
  });

  it("follows the WIDENED payload once the refetch returns more real history", async () => {
    // Second call (the `?days=` widen) answers with genuinely more history, so
    // the label may — and must — grow to match it.
    const fetchMock = vi.fn((url: string) =>
      jsonResponse(
        url.includes("days=")
          ? {
              windowDays: 581,
              days: makeDays(581),
              totalPosts: 90,
              currentStreak: 4,
              longestStreak: 9,
            }
          : {
              windowDays: 365,
              days: makeDays(365),
              totalPosts: 52,
              currentStreak: 4,
              longestStreak: 9,
            },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    installFakeResizeObserver(1200);

    render(<ConsistencyHeatmap />);
    await screen.findByTestId("heatmap-scroll");

    await waitFor(() => {
      expect(screen.getByText("last 581 days")).toBeInTheDocument();
    });
    // The widen request was actually made, and asked for a real window.
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("days=")),
    ).toBe(true);
  });

  it("does NOT shrink below the natural week count on a card too narrow to add columns", async () => {
    const fetchMock = vi.fn(() =>
      jsonResponse({
        windowDays: 365,
        days: makeDays(365),
        totalPosts: 52,
        currentStreak: 4,
        longestStreak: 9,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    // Narrow enough that the fitted formula computes fewer columns than the
    // natural ~53-week grid already has.
    installFakeResizeObserver(500);

    const { container } = render(<ConsistencyHeatmap />);
    await screen.findByTestId("heatmap-scroll");

    await waitFor(() => {
      const grid = findWeekGrid(container);
      // Natural week count for 365 days is 53 or 54 depending on the
      // starting weekday's leading-null padding.
      expect(columnCount(grid)).toBeGreaterThanOrEqual(53);
      expect(columnCount(grid)).toBeLessThanOrEqual(54);
    });
    expect(screen.getByText("last 365 days")).toBeInTheDocument();
  });

  it("widens the fetch beyond 365 days when the fitted layout needs more history, and pads any still-uncovered range with zero-state cells", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn((url: string) => {
      requestedUrls.push(url);
      if (url.includes("days=")) {
        // Simulate the widened response: same total window requested, with
        // real (non-zero) history filled in for the older days too.
        const match = url.match(/days=(\d+)/);
        const days = match ? parseInt(match[1]!, 10) : 365;
        return jsonResponse({
          windowDays: days,
          days: makeDays(days),
          totalPosts: 90,
          currentStreak: 4,
          longestStreak: 9,
        });
      }
      return jsonResponse({
        windowDays: 365,
        days: makeDays(365),
        totalPosts: 52,
        currentStreak: 4,
        longestStreak: 9,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    installFakeResizeObserver(1200); // fits well over 53 weeks (>365 days)

    const { container } = render(<ConsistencyHeatmap />);
    await screen.findByTestId("heatmap-scroll");

    // The widen request must land — the endpoint's `?days=` param, additive
    // and only sent once the fitted count needs more than the loaded window.
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("days="))).toBe(true);
    });

    // The grid never has fewer cells than the fitted target — any range not
    // (yet) covered by real data still renders as a (zero-state) cell, so
    // the row stays completely filled edge-to-edge.
    await waitFor(() => {
      const grid = findWeekGrid(container);
      expect(columnCount(grid)).toBeGreaterThan(53);
    });
  });
});
