// @vitest-environment jsdom
/**
 * Removal/reflow tests for the community Campaigns band.
 *
 * Owner: "on the community page this doesn't make sense — get rid of this" →
 * the Brand-breakdown card ("Brand breakdown / Views by brand members work
 * with") is REMOVED from the community variant, and the two remaining small
 * cards (Creators per UGC deal · UGC Deal leaderboard) reflow to a 2-up row
 * so NO empty grid cell is left behind.
 *
 * recharts + framer-motion are stubbed; the real gating/render logic runs.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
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
    "PieChart",
    "Pie",
    "Cell",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const make =
    (tag: string) =>
    ({ children, ...props }: Record<string, unknown>) => {
      const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
        props;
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
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
  };
});

import { CampaignsSection } from "@/app/community/dashboard/charts/CampaignsSection";
import type { CampaignsData } from "@/lib/community/dashboard-types";

/** A populated community campaigns payload (brands still ride the payload —
 *  the API keeps the aggregation; only the card consumer was removed). */
function campaigns(): CampaignsData {
  return {
    performance: [
      {
        campaign: "Summer Launch",
        views: 1200,
        videos: 4,
        earnings: 80,
        creatorCount: 2,
      },
    ],
    creatorsPerCampaign: [{ campaign: "Summer Launch", creatorCount: 2 }],
    brands: [
      { brand: "Glow Co", views: 900, earnings: 60, creatorCount: 2 },
    ],
    leaderboard: [
      {
        rank: 1,
        campaign: "Summer Launch",
        views: 1200,
        earnings: 80,
        videos: 4,
      },
    ],
  };
}

afterEach(cleanup);

describe("CampaignsSection — community variant after the Brand-breakdown removal", () => {
  it("never renders the Brand-breakdown card, even when brands data is present", () => {
    render(<CampaignsSection campaigns={campaigns()} />);
    expect(screen.queryByText("Brand breakdown")).toBeNull();
    expect(
      screen.queryByText("Views by brand members work with"),
    ).toBeNull();
    // The brand rollup's label must not leak in through any other card.
    expect(screen.queryByText("Glow Co")).toBeNull();
  });

  it("keeps the remaining cards and reflows them to a 2-up row (no empty cell)", () => {
    render(<CampaignsSection campaigns={campaigns()} />);
    expect(screen.getByText("UGC Deal performance")).toBeTruthy();
    const creatorsCard = screen.getByText("Creators per UGC deal");
    expect(creatorsCard).toBeTruthy();
    expect(screen.getByText("UGC Deal leaderboard")).toBeTruthy();

    // The small-cards grid is a deliberate 2-up — a 3-up with two cards would
    // leave the removed card's cell as an empty gap (owner report).
    const grid = creatorsCard.closest(".grid");
    expect(grid).not.toBeNull();
    expect(grid!.className).toContain("lg:grid-cols-2");
    expect(grid!.className).not.toContain("lg:grid-cols-3");
  });

  it("still renders the lead Campaign-performance chart and empty states sanely", () => {
    render(
      <CampaignsSection
        campaigns={{
          performance: [],
          creatorsPerCampaign: [],
          brands: [],
          leaderboard: [],
        }}
      />,
    );
    expect(screen.getByText("No UGC deal activity yet")).toBeTruthy();
    expect(screen.getByText("No UGC deals yet")).toBeTruthy();
    expect(screen.getByText("No ranked UGC deals yet")).toBeTruthy();
    expect(screen.queryByText("Brand breakdown")).toBeNull();
  });
});
