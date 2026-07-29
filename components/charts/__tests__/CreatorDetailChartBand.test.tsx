// @vitest-environment jsdom
/**
 * CreatorDetailChartBand — compact ChartCard trio for leader creator-detail.
 *
 * Callers: brand/community creator-detail pages (vitest only for this file).
 * API: none — props mirror GET /api/{brand|community}/creators/[id] chart fields.
 * Schema: viewsOverTime[{date,views}], viewsPerPlatform{instagram,tiktok,...},
 * earningsPerMonth[{month,earnings}] | postFrequency[{date,posts}].
 * User: "Replace these current components with the other ones."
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

import { CreatorDetailChartBand } from "@/components/charts/CreatorDetailChartBand";

describe("CreatorDetailChartBand", () => {
  it("renders the brand trio: views, platform donut, earnings", () => {
    render(
      <CreatorDetailChartBand
        variant="brand"
        viewsOverTime={[{ date: "2026-07-01", views: 1200 }]}
        viewsPerPlatform={{
          instagram: 800,
          tiktok: 400,
          youtube: 0,
          facebook: 0,
        }}
        earningsPerMonth={[{ month: "2026-07", earnings: 250 }]}
      />,
    );
    expect(screen.getByText("Views over time")).toBeTruthy();
    expect(screen.getByText("Views by platform")).toBeTruthy();
    expect(screen.getByText("Earnings over time")).toBeTruthy();
    expect(screen.queryByText("Posting cadence")).toBeNull();
  });

  it("renders posting cadence instead of earnings for community", () => {
    render(
      <CreatorDetailChartBand
        variant="community"
        viewsOverTime={[{ date: "2026-07-01", views: 50 }]}
        viewsPerPlatform={{ instagram: 50, tiktok: 0 }}
        postFrequency={[{ date: "2026-07-01", posts: 2 }]}
      />,
    );
    expect(screen.getByText("Posting cadence")).toBeTruthy();
    expect(screen.queryByText("Earnings over time")).toBeNull();
  });
});
