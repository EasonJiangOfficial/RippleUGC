// @vitest-environment jsdom
/**
 * Component tests for TrendsSection — prop gating for the "Engagement rate"
 * over-time card.
 *
 * Pinned:
 *  - With NO flags the card is opt-in: "Earnings over time" present, NO
 *    "Engagement rate" card. (DashboardCharts passes `showEngagementRate` for
 *    BOTH leader dashboards since the brand-parity pass; the member-facing
 *    trends variant is a separate component that never opts in.)
 *  - `hideEarnings` + `showEngagementRate` (as DashboardCharts threads for
 *    variant="brand") renders the Engagement-rate card in the slot the
 *    removed Earnings card freed, and NO Earnings card.
 *  - Community leader combination (`showEngagementRate` WITHOUT hideEarnings)
 *    renders BOTH Earnings and Engagement rate.
 *  - The engagement card shows its empty state when the window saw no reach
 *    and no interactions, and never crashes when the (optional) series is
 *    absent from an older payload.
 *
 * recharts + framer-motion + the month-grid posting calendar are mocked to
 * plain elements so the real gating/render logic runs without an SVG layout
 * engine or network.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TrendsSection } from "@/app/community/dashboard/charts/TrendsSection";
import type {
  TrendsData,
  EngagementRatePoint,
} from "@/lib/community/dashboard-types";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("recharts", () => {
  const React = require("react");
  const block =
    (name: string) =>
    ({ children }: { children?: React.ReactNode }) =>
      React.createElement("div", { "data-testid": `recharts-${name}` }, children);
  return {
    ResponsiveContainer: block("container"),
    AreaChart: block("area-chart"),
    Area: block("area"),
    BarChart: block("bar-chart"),
    Bar: block("bar"),
    LineChart: block("line-chart"),
    Line: block("line"),
    XAxis: block("x-axis"),
    YAxis: block("y-axis"),
    CartesianGrid: block("grid"),
    Tooltip: block("tooltip"),
    Legend: block("legend"),
    PieChart: block("pie-chart"),
    Pie: block("pie"),
    Cell: block("cell"),
  };
});

// The cadence card's Calendar view mounts the month-grid browser (it owns a
// network fetch) — stub it so these gating tests stay offline and focused.
vi.mock("@/app/brand/dashboard/PostingCalendarSection", () => ({
  PostingCalendarSection: () => <div data-testid="month-calendar" />,
}));

/** One engagement-rate point. */
function ratePoint(
  date: string,
  views: number,
  interactions: number,
): EngagementRatePoint {
  return {
    date,
    views,
    interactions,
    rate: views > 0 ? interactions / views : 0,
  };
}

function trends(over: Partial<TrendsData> = {}): TrendsData {
  return {
    window: "30d",
    viewsByPlatform: [
      {
        date: "2026-06-01",
        INSTAGRAM: 10,
        TIKTOK: 5,
        YOUTUBE: 0,
        FACEBOOK: 0,
        total: 15,
      },
    ],
    cadence: [{ date: "2026-06-01", posts: 2 }],
    earnings: [{ date: "2026-06-01", earnings: 12 }],
    engagementRate: [ratePoint("2026-06-01", 100, 7)],
    newMembers: [{ date: "2026-06-01", joined: 1, cumulative: 4 }],
    ...over,
  };
}

describe("TrendsSection · prop gating", () => {
  it("with no flags keeps Earnings and does not render Engagement rate (opt-in)", () => {
    render(<TrendsSection trends={trends()} />);
    expect(screen.getByText("Earnings over time")).toBeInTheDocument();
    expect(screen.queryByText("Engagement rate")).toBeNull();
  });

  it("brand combination (hideEarnings + showEngagementRate) swaps Earnings for Engagement rate", () => {
    render(
      <TrendsSection trends={trends()} hideEarnings showEngagementRate />,
    );
    expect(screen.queryByText("Earnings over time")).toBeNull();
    expect(screen.getByText("Engagement rate")).toBeInTheDocument();
    expect(
      screen.getByText(/\(Likes \+ comments\) ÷ views, per day/),
    ).toBeInTheDocument();
  });

  it("community leader combination (showEngagementRate, earnings kept) renders BOTH", () => {
    render(<TrendsSection trends={trends()} showEngagementRate />);
    expect(screen.getByText("Earnings over time")).toBeInTheDocument();
    expect(screen.getByText("Engagement rate")).toBeInTheDocument();
  });

  it("shows the empty state when the window has no reach and no interactions", () => {
    render(
      <TrendsSection
        trends={trends({ engagementRate: [ratePoint("2026-06-01", 0, 0)] })}
        hideEarnings
        showEngagementRate
      />,
    );
    expect(screen.getByText("No engagement in the last 30 days")).toBeInTheDocument();
  });

  it("a flat 0% rate over real reach still renders the chart (meaningful zero)", () => {
    render(
      <TrendsSection
        trends={trends({ engagementRate: [ratePoint("2026-06-01", 500, 0)] })}
        hideEarnings
        showEngagementRate
      />,
    );
    expect(screen.queryByText("No engagement in the last 30 days")).toBeNull();
  });

  it("tolerates an older payload with no engagementRate series (no crash → empty state)", () => {
    render(
      <TrendsSection
        trends={trends({ engagementRate: undefined })}
        hideEarnings
        showEngagementRate
      />,
    );
    expect(screen.getByText("Engagement rate")).toBeInTheDocument();
    expect(screen.getByText("No engagement in the last 30 days")).toBeInTheDocument();
  });
});
