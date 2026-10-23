// @vitest-environment jsdom
// F1: a range with only Snapchat or Facebook posts still shows the Platform
// Breakdown, and every platform in it gets a tile (Snapchat included).
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("ioredis", () => ({
  default: class {
    hgetall = async () => ({});
  },
}));
vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag) =>
        (props: Record<string, unknown>) => {
          const { children, initial, animate, exit, transition, ...rest } =
            props;
          return createElement(String(tag), rest, children as ReactNode);
        },
    },
  ),
}));
vi.mock("recharts", () => {
  const Box = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    AreaChart: Box,
    LineChart: Box,
    BarChart: Box,
    Area: Nothing,
    Line: Nothing,
    Bar: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
  };
});

import AdminStatsTab from "../AdminStatsTab";
import type { UsageData } from "../AdminUI";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function usage(platformBreakdown: { platform: string; posts: number }[]): UsageData {
  return {
    range: 30,
    services: {
      s3: { videoCount: 0, estimatedStorageGB: 0, estimatedCost: 0 },
      stripe: { proUsers: 0, estimatedRevenue: 0 },
      database: {
        totalRows: 0,
        breakdown: {
          users: 0,
          posts: 0,
          videos: 0,
          campaigns: 0,
          connectedAccounts: 0,
        },
        estimatedTier: "Free",
        estimatedCost: 0,
      },
      redis: { queuedJobs: 0, estimatedCost: 0 },
      email: { usersWithFailedPosts: 0, estimatedCost: 0 },
    },
    apiCalls: { instagram: 0, tiktok: 0, total: 0 },
    activeUsers: { last7d: 0, last30d: 0 },
    totalMonthlyCost: 0,
    stripeRevenue: 0,
    usageOverTime: [],
    platformBreakdown,
    userGrowth: [],
  } as unknown as UsageData;
}

function renderTab(usageData: UsageData) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ known: [] }) }),
  );
  return render(
    <AdminStatsTab
      stats={null}
      usageData={usageData}
      usageRange="30"
      usageLoading={false}
      deletingId={null}
      togglingPlanId={null}
      togglingAdminRoleId={null}
      togglingOnboardingId={null}
      currentUserId={null}
      onSetUsageRange={() => {}}
      onDeleteBrand={() => {}}
      onSetPlan={() => {}}
      onToggleAdminRole={() => {}}
      onToggleOnboarding={() => {}}
    />,
  );
}


const rows = (snapchat: number, facebook = 0) => [
  { platform: "Instagram", posts: 0 }, { platform: "TikTok", posts: 0 },
  { platform: "Facebook", posts: facebook }, { platform: "Snapchat", posts: snapchat },
];

describe("Admin Stats platform breakdown", () => {
  it("shows the chart and a Snapchat tile when only Snapchat posted", () => {
    renderTab(usage(rows(3)));
    expect(screen.queryByText("No platform posts in this range")).toBeNull();
    const tile = screen.getByText("Snapchat").parentElement!.parentElement!;
    expect(tile.textContent).toContain("3");
    expect(screen.getByText("Facebook")).toBeTruthy();
  });
  it("shows the chart when only Facebook posted", () => {
    renderTab(usage(rows(0, 2)));
    expect(screen.queryByText("No platform posts in this range")).toBeNull();
  });
  it("shows the empty state when nothing posted", () => {
    renderTab(usage(rows(0)));
    expect(screen.getByText("No platform posts in this range")).toBeTruthy();
  });
});
