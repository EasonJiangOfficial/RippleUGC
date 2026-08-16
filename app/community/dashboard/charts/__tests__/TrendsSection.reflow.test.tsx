// @vitest-environment jsdom
/**
 * Pair-row reflow: hiding one card in a 2-up row makes the sibling full
 * width. Hiding both drops the row. All on keeps lg:grid-cols-2.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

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
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => {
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
      return React.createElement(tag, rest, children as React.ReactNode);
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
import { MemberTrendsSection } from "@/app/community-view/[communityId]/charts/MemberTrendsSection";
import type { TrendsData } from "@/lib/community/dashboard-types";

function trends(): TrendsData {
  return {
    window: "30d",
    viewsByPlatform: [],
    cadence: [{ date: "2026-06-08", posts: 2 }],
    earnings: [],
    newMembers: [{ date: "2026-06-08", joined: 1, cumulative: 1 }],
    engagementRate: [],
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        month: "2026-06",
        days: [],
        firstActivityMonth: null,
        stats: { activeDays: 0, totalPosts: 0, peakDay: 0 },
      }),
    }),
  );
});
afterEach(cleanup);

describe("TrendsSection pair-row reflow", () => {
  it("all on → original 2-col pair rows", () => {
    render(<TrendsSection trends={trends()} showEngagementRate />);
    const rows = screen.getAllByTestId("trend-pair-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].className).toContain("lg:grid-cols-2");
    expect(rows[1].className).toContain("lg:grid-cols-2");
    expect(screen.getByText("Posting cadence")).toBeTruthy();
    expect(screen.getByText("Earnings over time")).toBeTruthy();
    expect(screen.getByText("Engagement rate")).toBeTruthy();
    expect(screen.getByText("New members")).toBeTruthy();
  });

  it("hide one of a pair → sibling full width", () => {
    render(
      <TrendsSection
        trends={trends()}
        showEngagementRate
        hiddenCards={["cadence"]}
      />,
    );
    const rows = screen.getAllByTestId("trend-pair-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].className).not.toContain("lg:grid-cols-2");
    expect(screen.queryByText("Posting cadence")).toBeNull();
    expect(screen.getByText("Earnings over time")).toBeTruthy();
  });

  it("hide both in a row → that pair row is gone", () => {
    render(
      <TrendsSection
        trends={trends()}
        showEngagementRate
        hiddenCards={["cadence", "moneyTrend"]}
      />,
    );
    const rows = screen.getAllByTestId("trend-pair-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].className).toContain("lg:grid-cols-2");
    expect(screen.queryByText("Posting cadence")).toBeNull();
    expect(screen.queryByText("Earnings over time")).toBeNull();
    expect(screen.getByText("Engagement rate")).toBeTruthy();
    expect(screen.getByText("New members")).toBeTruthy();
  });
});

describe("MemberTrendsSection pair-row reflow", () => {
  it("all on → 2-col cadence | joins", () => {
    render(<MemberTrendsSection trends={trends()} />);
    const rows = screen.getAllByTestId("trend-pair-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].className).toContain("lg:grid-cols-2");
  });

  it("hide cadence → joins full width", () => {
    render(<MemberTrendsSection trends={trends()} hiddenCards={["cadence"]} />);
    const rows = screen.getAllByTestId("trend-pair-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].className).not.toContain("lg:grid-cols-2");
    expect(screen.queryByText("Posting cadence")).toBeNull();
    expect(screen.getByText("New members")).toBeTruthy();
  });

  it("hide both → pair row gone", () => {
    render(
      <MemberTrendsSection
        trends={trends()}
        hiddenCards={["cadence", "joins"]}
      />,
    );
    expect(screen.queryByTestId("trend-pair-row")).toBeNull();
  });
});
