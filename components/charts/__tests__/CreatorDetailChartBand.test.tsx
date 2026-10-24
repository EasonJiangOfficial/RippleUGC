// @vitest-environment jsdom
/**
 * CreatorDetailChartBand.tsx — the brand creator page's monthly earnings card.
 *
 * Caller: app/brand/creators/[id]/page.tsx (below the matching library).
 * API: none — `earningsPerMonth` mirrors GET /api/brand/creators/[id].
 * The views-over-time, views-by-platform and posting-cadence cards (and the
 * band that held all three) were removed by the 2026-10-23 coach-page ruling.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("recharts", () => {
  const React = require("react");
  const Stub = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="recharts-stub">{children}</div>
  );
  return {
    ResponsiveContainer: Stub,
    AreaChart: Stub,
    Area: () => null,
    BarChart: Stub,
    Bar: () => null,
    PieChart: Stub,
    Pie: Stub,
    Cell: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
  };
});

import * as band from "@/components/charts/CreatorDetailChartBand";
import { MonthlyEarningsCard } from "@/components/charts/CreatorDetailChartBand";

describe("MonthlyEarningsCard", () => {
  it("renders the brand earnings chart", () => {
    render(<MonthlyEarningsCard earningsPerMonth={[{ month: "2026-07", earnings: 250 }]} />);
    expect(screen.getByText("Earnings over time")).toBeTruthy();
    expect(screen.queryByText("No earnings in the last 12 months")).toBeNull();
  });

  it("shows the empty state for a year with no earnings", () => {
    render(<MonthlyEarningsCard earningsPerMonth={[{ month: "2026-07", earnings: 0 }]} />);
    expect(screen.getByText("No earnings in the last 12 months")).toBeTruthy();
  });

  // 2026-10-23 coach-page ruling: the views charts and posting cadence are
  // gone from both creator twins (the daily target calendar replaces cadence),
  // and the three-card band went with them.
  it("exports nothing but the earnings card", () => {
    expect(Object.keys(band).sort()).toEqual(["MonthlyEarningsCard"]);
  });
});
