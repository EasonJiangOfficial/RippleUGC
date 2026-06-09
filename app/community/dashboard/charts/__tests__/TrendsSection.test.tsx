// @vitest-environment jsdom
/**
 * Variant-gating tests for TrendsSection's posting-cadence card.
 *
 * The cadence card's Calendar view forks by dashboard variant:
 *   - COMMUNITY (default): the existing 53-week GitHub-style heatmap strip
 *     (PostingCadenceCalendar) — PINNED here so the brand month-grid swap can
 *     never leak into the community dashboard.
 *   - BRAND: the month-grid history browser (PostingCalendarSection), which
 *     renders even when the WINDOWED cadence series is empty (it fetches its
 *     own all-history month data).
 *   - The Bars view stays the same recharts bar chart on BOTH variants.
 *
 * recharts + framer-motion are stubbed; `fetch` is mocked for the brand
 * month-calendar's own data fetch. Real toggle/gating logic runs.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "recharts" }, children);
  const names = [
    "ResponsiveContainer",
    "AreaChart",
    "Area",
    "BarChart",
    "Bar",
    "LineChart",
    "Line",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Legend",
    "PieChart",
    "Pie",
    "Cell",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({ children, ...props }: Record<string, unknown>) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileHover,
            whileTap,
            ...rest
          } = props;
          return React.createElement(
            tag as string,
            rest,
            children as React.ReactNode,
          );
        },
    },
  ),
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
}));

import { TrendsSection } from "@/app/community/dashboard/charts/TrendsSection";
import {
  currentUtcMonthKey,
  daysInUtcMonth,
} from "@/lib/brand/posting-calendar";
import type { TrendsData } from "@/lib/community/dashboard-types";

/** Minimal trends payload; cadence carries posts unless zeroed via `posts`. */
function trends(posts = 2): TrendsData {
  return {
    window: "30d",
    viewsByPlatform: [],
    cadence: [
      { date: "2026-06-08", posts },
      { date: "2026-06-09", posts: 0 },
    ],
    earnings: [],
    newMembers: [],
  };
}

/** fetch mock serving the brand month-calendar a zero-seeded current month. */
function mockCalendarFetch() {
  const month = currentUtcMonthKey();
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      month,
      days: Array.from({ length: daysInUtcMonth(month) }, (_, i) => ({
        date: `${month}-${String(i + 1).padStart(2, "0")}`,
        count: 0,
      })),
      firstActivityMonth: null,
      stats: { activeDays: 0, totalPosts: 0, peakDay: 0 },
    }),
  } as Response);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockCalendarFetch());
});
afterEach(cleanup);

describe("TrendsSection — community variant (default) keeps the heatmap", () => {
  it("renders PostingCadenceCalendar on the Calendar view, NOT the month grid", () => {
    render(<TrendsSection trends={trends()} />);
    // The 53-week heatmap strip: weekday gutter labels + per-day cells.
    expect(screen.getByText("Mon")).toBeTruthy();
    expect(
      screen.getAllByRole("gridcell").some(
        (c) => c.getAttribute("data-date") === "2026-06-08",
      ),
    ).toBe(true);
    // The brand month-grid browser must NOT leak into community.
    expect(screen.queryByText("All Creators Videos Calendar")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Previous month" }),
    ).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    // Windowed subtitle stays.
    expect(screen.getByText("Posts per day · last 30 days")).toBeTruthy();
  });

  it("shows the windowed empty state when the community cadence is empty", () => {
    render(<TrendsSection trends={trends(0)} />);
    expect(screen.getByText("No posts in this window")).toBeTruthy();
    expect(screen.queryByText("All Creators Videos Calendar")).toBeNull();
  });
});

describe("TrendsSection — brand variant swaps in the month grid", () => {
  it("renders the month-grid browser on the Calendar view instead of the heatmap", async () => {
    render(<TrendsSection trends={trends()} variant="brand" />);
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();
    expect(
      screen.getByText("Browse month-by-month across all tracked history"),
    ).toBeTruthy();
    // All-history subtitle replaces the windowed one on the cadence card.
    expect(
      screen.getByText("Month-by-month · all tracked history"),
    ).toBeTruthy();
    // The month grid fetches its own data and renders the full month.
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell")).toHaveLength(
        daysInUtcMonth(currentUtcMonthKey()),
      ),
    );
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
      `/api/brand/posting-calendar?month=${currentUtcMonthKey()}`,
    );
    // The 53-week heatmap's weekday gutter must be gone.
    expect(screen.queryByText("Mon")).toBeNull();
  });

  it("renders the month grid even when the WINDOWED cadence series is empty", async () => {
    render(<TrendsSection trends={trends(0)} variant="brand" />);
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();
    expect(screen.queryByText("No posts in this window")).toBeNull();
    // Flush the month fetch so no state lands after the test tears down.
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
  });

  it("keeps the Bars view as the windowed bar chart (no month grid)", async () => {
    render(<TrendsSection trends={trends()} variant="brand" />);
    // Let the calendar view's initial month fetch land before toggling away.
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: /Bars/i }));
    expect(screen.queryByText("All Creators Videos Calendar")).toBeNull();
    expect(screen.queryAllByRole("gridcell")).toHaveLength(0);
    // Windowed subtitle returns with the bars.
    expect(screen.getByText("Posts per day · last 30 days")).toBeTruthy();
  });
});
