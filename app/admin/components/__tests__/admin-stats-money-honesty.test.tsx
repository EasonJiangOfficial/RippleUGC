// @vitest-environment jsdom
/**
 * ═══ THE STATS TAB'S MONEY CAPTIONS ═══════════════════════════════════════
 *
 * Two of them were confidently wrong:
 *
 *  · "N active PRO subscriber(s)" — the number behind it is
 *    `stripe.subscriptions.list({status:"active"})`, which filters on STATUS
 *    and never on tier. It counts LITE, PRO, MAX and every other subscription
 *    billed on the account.
 *  · That call takes Stripe's per-page maximum of 100 and has never paged, so
 *    at 101 active subscriptions the card silently reported the first 100 —
 *    and it UNDER-reports, so nothing looks wrong.
 */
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

function usage(stripeOver: Record<string, unknown>): UsageData {
  return {
    range: 30,
    services: {
      s3: { videoCount: 0, estimatedStorageGB: 0, estimatedCost: 0 },
      stripe: { proUsers: 0, estimatedRevenue: 0, ...stripeOver },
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
    platformBreakdown: [],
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

describe("the Stripe card no longer calls every subscription a PRO one", () => {
  it("does not print 'PRO subscriber'", () => {
    const { container } = renderTab(usage({ proUsers: 42 }));
    expect(container.textContent).toContain("42");
    expect(container.textContent).not.toMatch(/PRO subscriber/i);
  });

  it("says the count spans all tiers", () => {
    renderTab(usage({ proUsers: 42, truncated: false }));
    expect(screen.getByText(/42 active subscriptions \(all tiers\)/i)).toBeTruthy();
  });
});

describe("the Stripe card stops printing a truncated page as a total", () => {
  it("⛔ SAYS 100+ AND NAMES IT A FLOOR when Stripe reported has_more", () => {
    renderTab(usage({ proUsers: 100, estimatedRevenue: 4900, truncated: true }));
    const caption = screen.getByText(/100\+/);
    expect(caption.textContent).toMatch(/FLOOR/i);
    expect(caption.textContent).toMatch(/more than one page/i);
  });

  it("prints the plain count when Stripe returned everything", () => {
    renderTab(usage({ proUsers: 7, truncated: false }));
    expect(screen.queryByText(/100\+/)).toBeNull();
    expect(screen.getByText(/7 active subscriptions/i)).toBeTruthy();
  });
});
