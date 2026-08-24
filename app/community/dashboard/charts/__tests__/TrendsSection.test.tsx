// @vitest-environment jsdom
/**
 * Variant tests for TrendsSection's posting-cadence card.
 *
 * The cadence card's Calendar view is the MONTH-GRID history browser
 * (PostingCalendarSection) on BOTH variants — the brand-parity pass replaced
 * the community's old 53-week heatmap with the same calendar UI the brand
 * got first (owner: "the posting cadence calendar should've been changed on
 * the community side as well as the brand side"). The variant only picks the
 * endpoint the browser fetches:
 *   - COMMUNITY (default): /api/community/posting-calendar
 *   - BRAND:               /api/brand/posting-calendar
 * The Bars view stays the same windowed recharts bar chart on both, and the
 * month grid renders even when the WINDOWED cadence series is empty (it
 * fetches its own all-history month data).
 *
 * recharts + framer-motion are stubbed; `fetch` is mocked for the month
 * calendar's own data fetch. Real toggle/gating logic runs.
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

vi.mock("framer-motion", () => {
  // Cache per tag — real framer-motion's motion.div is a STABLE component
  // type. An uncached proxy would mint a new type per render, remounting the
  // whole card subtree on every parent re-render (e.g. the cadence toggle)
  // and silently destroying child state the real library preserves.
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const make =
    (tag: string) =>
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
        tag,
        rest,
        children as React.ReactNode,
      );
    };
  return {
    motion: new Proxy(
      {},
      {
        get: (_t, tag: string) => {
          if (!cache.has(tag)) cache.set(tag, make(tag));
          return cache.get(tag);
        },
      },
    ),
    AnimatePresence: ({ children }: { children?: React.ReactNode }) =>
      children,
  };
});

import { TrendsSection } from "@/app/community/dashboard/charts/TrendsSection";
import {
  currentUtcMonthKey,
  daysInUtcMonth,
  formatMonthHeading,
  prevMonthKey,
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

/** fetch mock serving the month calendar a zero-seeded current month. */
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

describe("TrendsSection — community variant (default) renders the month grid", () => {
  it("mounts the month-grid browser on the Calendar view, fetching the COMMUNITY endpoint", async () => {
    render(<TrendsSection trends={trends()} />);
    // ONE title line for the month-browser block (the repeated "all tracked
    // history" subtitle line was dropped in the calendar-compaction pass —
    // the ChartCard's own subtitle below already says this).
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();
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
      `/api/community/posting-calendar?month=${currentUtcMonthKey()}`,
    );
    // The old 53-week heatmap's weekday gutter must be gone.
    expect(screen.queryByText("Mon")).toBeNull();
  });

  it("renders the month grid even when the WINDOWED cadence series is empty", async () => {
    render(<TrendsSection trends={trends(0)} />);
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();
    expect(screen.queryByText("No posts in the last 30 days")).toBeNull();
    // Flush the month fetch so no state lands after the test tears down.
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
  });

  it("keeps the Bars view as the windowed bar chart (month grid hidden, not unmounted)", async () => {
    render(<TrendsSection trends={trends()} />);
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: /Bars/i }));
    // The month browser stays MOUNTED (so its opened month survives the
    // toggle) but must not be visible behind the bars.
    expect(screen.getByText("All Creators Videos Calendar")).not.toBeVisible();
    // Windowed subtitle returns with the bars.
    expect(screen.getByText("Posts per day · last 30 days")).toBeTruthy();
  });

  it("shows the windowed empty state on the BARS view when the cadence is empty", async () => {
    render(<TrendsSection trends={trends(0)} />);
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: /Bars/i }));
    expect(screen.getByText("No posts in the last 30 days")).toBeTruthy();
  });

  it("toggling Calendar→Bars→Calendar PRESERVES the opened month (no reset, no refetch)", async () => {
    // Serve every month so ‹ prev can open last month; track call count.
    const month = currentUtcMonthKey();
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const m = new URL(String(url), "http://localhost").searchParams.get(
        "month",
      )!;
      return {
        ok: true,
        json: async () => ({
          month: m,
          days: Array.from({ length: daysInUtcMonth(m) }, (_, i) => ({
            date: `${m}-${String(i + 1).padStart(2, "0")}`,
            count: 0,
          })),
          firstActivityMonth: "2020-01",
          stats: { activeDays: 0, totalPosts: 0, peakDay: 0 },
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TrendsSection trends={trends()} />);
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(0),
    );

    // Open a historical month.
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    const prev = prevMonthKey(month);
    await waitFor(() =>
      expect(screen.getByText(formatMonthHeading(prev))).toBeTruthy(),
    );
    const callsAfterNav = fetchMock.mock.calls.length;

    // Bars and back: the opened month survives, with NO extra fetch.
    fireEvent.click(screen.getByRole("button", { name: /Bars/i }));
    expect(screen.getByText(formatMonthHeading(prev))).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Calendar/i }));
    expect(screen.getByText(formatMonthHeading(prev))).toBeVisible();
    expect(fetchMock.mock.calls.length).toBe(callsAfterNav);
  });
});

describe("TrendsSection — brand variant fetches the BRAND endpoint", () => {
  it("renders the same month-grid browser against /api/brand/posting-calendar", async () => {
    render(<TrendsSection trends={trends()} variant="brand" />);
    expect(screen.getByText("All Creators Videos Calendar")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByRole("gridcell")).toHaveLength(
        daysInUtcMonth(currentUtcMonthKey()),
      ),
    );
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
      `/api/brand/posting-calendar?month=${currentUtcMonthKey()}`,
    );
  });
});
