// @vitest-environment jsdom
/**
 * DashboardCharts composition tests — pins the Campaigns-band variant gate.
 *
 * Owner (2026-07-17): "This section shouldn't be on the community page
 * because there are multiple campaigns that a creator in the community is
 * linked to. Not just one campaign." → the community "Program performance" /
 * "Campaign performance — Views per campaign across all members (top 8)"
 * band is REMOVED from the community dashboard. The brand dashboard's
 * single-campaign band ("Your campaign") is untouched — it reuses the same
 * `<DashboardCharts variant="brand">` composition and must keep rendering.
 *
 * TrendsSection/CreatorsSection/ContentSection are stubbed (self-fetching,
 * recharts-heavy, covered by their own suites) so this test isolates the
 * Campaigns-band gating logic only.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("../TrendsSection", () => ({
  TrendsSection: () => React.createElement("div", { "data-testid": "trends" }),
  SectionHeading: ({ title }: { title: string }) =>
    React.createElement("h2", null, title),
}));
vi.mock("../CreatorsSection", () => ({
  CreatorsSection: () =>
    React.createElement("div", { "data-testid": "creators" }),
}));
vi.mock("../ContentSection", () => ({
  ContentSection: () =>
    React.createElement("div", { "data-testid": "content" }),
}));

// CampaignsSection is the REAL component (this test pins its gating), so
// chart-kit stays real too (ChartCard/ChartEmpty/RankedBarList/etc. — pure
// presentational, safe in jsdom). Only its recharts + framer-motion
// dependencies are stubbed.
vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "recharts" }, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});
vi.mock("framer-motion", () => {
  const make =
    (tag: string) =>
    ({ children, ...props }: Record<string, unknown>) => {
      const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
        props;
      return React.createElement(tag, rest, children as React.ReactNode);
    };
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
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
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
  };
});

import DashboardCharts from "@/app/community/dashboard/charts/DashboardCharts";
import type {
  TrendsData,
  CreatorsHealthData,
  CampaignsData,
  ContentData,
} from "@/lib/community/dashboard-types";

const emptyTrends = {} as TrendsData;
const emptyCreators = {} as CreatorsHealthData;
const emptyContent = {} as ContentData;

function campaignsPayload(): CampaignsData {
  return {
    performance: [
      { campaign: "Summer Launch", views: 1200, videos: 4, earnings: 80, creatorCount: 2 },
    ],
    creatorsPerCampaign: [{ campaign: "Summer Launch", creatorCount: 2 }],
    brands: [{ brand: "Glow Co", views: 900, earnings: 60, creatorCount: 2 }],
    leaderboard: [
      { rank: 1, campaign: "Summer Launch", views: 1200, earnings: 80, videos: 4 },
    ],
    brandCampaign: {
      campaignName: "Summer Launch",
      totalViews: 1200,
      totalVideos: 4,
      byCreator: [],
    },
  };
}

afterEach(cleanup);

describe("DashboardCharts — Campaigns band variant gate", () => {
  it("community (default variant): renders NO Campaigns band at all", () => {
    render(
      <DashboardCharts
        trends={emptyTrends}
        creators={emptyCreators}
        campaigns={campaignsPayload()}
        content={emptyContent}
        window="30d"
        onWindowChange={() => {}}
      />,
    );
    expect(screen.queryByText("Program performance")).not.toBeInTheDocument();
    expect(screen.queryByText("Campaign performance")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Views per campaign across all members (top 8)"),
    ).not.toBeInTheDocument();
    // The other bands are untouched.
    expect(screen.getByTestId("trends")).toBeInTheDocument();
    expect(screen.getByTestId("creators")).toBeInTheDocument();
    expect(screen.getByTestId("content")).toBeInTheDocument();
  });

  it("brand variant: STILL renders the single-campaign band", () => {
    render(
      <DashboardCharts
        trends={emptyTrends}
        creators={emptyCreators}
        campaigns={campaignsPayload()}
        content={emptyContent}
        window="30d"
        onWindowChange={() => {}}
        variant="brand"
      />,
    );
    expect(screen.getByText("Your campaign")).toBeInTheDocument();
    expect(screen.queryByText("Program performance")).not.toBeInTheDocument();
  });

  it("omits TrendsSection when the trends group is hidden", () => {
    render(
      <DashboardCharts
        trends={emptyTrends}
        creators={emptyCreators}
        content={emptyContent}
        window="30d"
        onWindowChange={() => {}}
        hiddenCards={["trends"]}
      />,
    );
    expect(screen.queryByTestId("trends")).not.toBeInTheDocument();
    expect(screen.getByTestId("creators")).toBeInTheDocument();
  });
});
