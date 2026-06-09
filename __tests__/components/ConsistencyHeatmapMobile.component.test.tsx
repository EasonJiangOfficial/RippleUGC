// @vitest-environment jsdom
/**
 * Posting-consistency heatmap — mobile responsiveness guard.
 *
 * Regression guard for the user-reported bug: on a narrow (mobile) viewport
 * the 365-day GitHub-style heatmap squished its day cells into illegible
 * dots and clipped the weekday row labels (showing "n"/"d" instead of
 * Mon/Wed/Fri).
 *
 * Root cause: the week grid used `gridTemplateColumns: repeat(N, minmax(0,
 * 1fr))` with `aspect-square` cells and `flex-1 min-w-0`, so ~52 columns
 * stretched to fill the card and collapsed on a narrow screen — the
 * `overflow-x-auto` wrapper never engaged because nothing forced a minimum
 * width. The day-label gutter was only `w-7` (28px), too narrow for the
 * 3-letter labels.
 *
 * The fix sizes cells with fixed px (CELL_PX) so the grid keeps its natural
 * width and the overflow-x-auto wrapper scrolls horizontally on mobile, and
 * widens the day-label gutter so labels never clip. These tests lock that:
 *   1. The grid is wrapped in a horizontal-scroll container (overflow-x-auto).
 *   2. Day cells use a fixed minimum px size (not aspect-square / 1fr) so
 *      they cannot shrink to dots.
 *   3. The full weekday labels (Mon/Wed/Fri) render — not clipped fragments.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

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

/** Build a full 365-day window ending today so the grid spans ~52 columns. */
function makeDays(): DayBucket[] {
  const days: DayBucket[] = [];
  const end = new Date(2026, 5, 9); // 2026-06-09
  for (let i = 364; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.push({ date: iso, count: i % 7 === 0 ? 3 : 0 });
  }
  return days;
}

function installFetch() {
  const fetchMock = vi.fn(() =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          windowDays: 365,
          days: makeDays(),
          totalPosts: 52,
          currentStreak: 4,
          longestStreak: 9,
        }),
    } as unknown as Response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("ConsistencyHeatmap — mobile responsiveness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("wraps the grid in a horizontal-scroll container", async () => {
    installFetch();
    render(<ConsistencyHeatmap />);

    const scroll = await screen.findByTestId("heatmap-scroll");
    expect(scroll.className).toContain("overflow-x-auto");
  });

  it("renders day cells with a fixed minimum px size, not collapsible 1fr / aspect-square cells", async () => {
    installFetch();
    const { container } = render(<ConsistencyHeatmap />);

    await screen.findByTestId("heatmap-scroll");

    // The week grid is identified by its inline grid-auto-flow:column style.
    const grids = Array.from(
      container.querySelectorAll<HTMLElement>("div[style]"),
    ).filter((el) => el.style.gridAutoFlow === "column");
    expect(grids.length).toBe(1);

    const grid = grids[0];
    // Columns + rows must be fixed px (e.g. "11px"), never "minmax(0, 1fr)"
    // and never relying on aspect-square to derive a height.
    expect(grid.style.gridTemplateColumns).toMatch(/\d+px/);
    expect(grid.style.gridTemplateColumns).not.toContain("1fr");
    expect(grid.style.gridTemplateColumns).not.toContain("minmax");
    expect(grid.style.gridTemplateRows).toMatch(/\d+px/);
    expect(grid.style.gridTemplateRows).not.toContain("1fr");

    // Day cells must not lean on aspect-square (which collapses with width).
    const cells = grid.querySelectorAll("div");
    expect(cells.length).toBeGreaterThan(0);
    cells.forEach((c) => {
      expect(c.className).not.toContain("aspect-square");
    });
  });

  it("shows full, unclipped weekday labels (Mon/Wed/Fri)", async () => {
    installFetch();
    render(<ConsistencyHeatmap />);

    await screen.findByTestId("heatmap-scroll");

    // The odd-index labels are the visible ones (Mon/Wed/Fri).
    expect(screen.getByText("Mon")).toBeInTheDocument();
    expect(screen.getByText("Wed")).toBeInTheDocument();
    expect(screen.getByText("Fri")).toBeInTheDocument();
  });

  it("keeps the streak / posts summary alongside the legible grid", async () => {
    installFetch();
    render(<ConsistencyHeatmap />);

    await screen.findByTestId("heatmap-scroll");

    expect(screen.getByText("Posting consistency")).toBeInTheDocument();
    expect(screen.getByText("last 365 days")).toBeInTheDocument();
    const less = screen.getByText("Less");
    expect(less).toBeInTheDocument();
    expect(screen.getByText("More")).toBeInTheDocument();
  });
});
