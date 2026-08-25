// @vitest-environment jsdom
/**
 * Pair-row reflow: hiding one card in a 2-up row makes the sibling full
 * width. Hiding both drops the row. All on keeps lg:grid-cols-2.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup , within } from "@testing-library/react";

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
    "Cell",
    "PieChart",
    "Pie",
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
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import { MemberHeroKpiRow } from "@/app/community-view/[communityId]/charts/MemberHeroKpiRow";
import type { TrendsData, ContentData } from "@/lib/community/dashboard-types";
import type { MemberHeroKpis } from "@/lib/community/member-view/dashboard-types";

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

  it("hide viewsTrend only → lead chart gone, pair stays", () => {
    render(<MemberTrendsSection trends={trends()} hiddenCards={["viewsTrend"]} />);
    expect(screen.queryByText("Views by platform")).toBeNull();
    expect(screen.getByText("Posting cadence")).toBeTruthy();
    expect(screen.getByText("New members")).toBeTruthy();
  });
});

function content(): ContentData {
  return {
    topVideos: [],
    platformViews: [{ platform: "INSTAGRAM", views: 10, videos: 2, pct: 100 }],
    platformVideos: [{ platform: "INSTAGRAM", videos: 2, pct: 100 }],
    totalVideosDeduped: 2,
    viewDistribution: [{ label: "0-100", min: 0, max: 100, count: 1 }],
  };
}

const flat = { current: 0, previous: 0, deltaPct: null, direction: "flat" as const };
function hero(): MemberHeroKpis {
  return {
    totalMembers: 14,
    totalVideos: 20,
    totalViews: 1000,
    deltas: { members: flat, videos: flat, views: flat },
  };
}

describe("ContentSection per-card hide", () => {
  it("hide views donut only → other mix cards stay and reflow", () => {
    render(
      <ContentSection content={content()} platformMixOnly hiddenCards={["viewsByPlatform"]} />,
    );
    expect(screen.queryByText("Views by platform")).toBeNull();
    expect(screen.getByText("Videos by platform")).toBeTruthy();
    expect(screen.getByText("View distribution")).toBeTruthy();
    expect(screen.getByTestId("platform-mix-row").className).toContain("lg:grid-cols-2");
  });

  it("hide videos donut only → views + distribution stay", () => {
    render(
      <ContentSection
        content={content()}
        platformMixOnly
        hiddenCards={["videosByPlatform"]}
      />,
    );
    expect(screen.getByText("Views by platform")).toBeTruthy();
    expect(screen.queryByText("Videos by platform")).toBeNull();
    expect(screen.getByText("View distribution")).toBeTruthy();
  });

  it("hide distribution only → donuts stay", () => {
    render(
      <ContentSection
        content={content()}
        platformMixOnly
        hiddenCards={["viewDistribution"]}
      />,
    );
    expect(screen.getByText("Views by platform")).toBeTruthy();
    expect(
      within(screen.getByRole("group", { name: "Platform mix" })).getByRole("button", { name: "Videos" }),
    ).toBeTruthy();
    expect(screen.queryByText("View distribution")).toBeNull();
  });
});

describe("MemberHeroKpiRow per-card hide", () => {
  it("hide Members only → Videos and Views stay", () => {
    render(<MemberHeroKpiRow hero={hero()} hiddenCards={["heroMembers"]} />);
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.getByText("Videos")).toBeTruthy();
    expect(screen.getByText("Views")).toBeTruthy();
  });

  it("hide Videos only → Members and Views stay", () => {
    render(<MemberHeroKpiRow hero={hero()} hiddenCards={["heroVideos"]} />);
    expect(screen.getByText("Members")).toBeTruthy();
    expect(screen.queryByText("Videos")).toBeNull();
    expect(screen.getByText("Views")).toBeTruthy();
  });

  it("hide Views only → Members and Videos stay", () => {
    render(<MemberHeroKpiRow hero={hero()} hiddenCards={["heroViews"]} />);
    expect(screen.getByText("Members")).toBeTruthy();
    expect(screen.getByText("Videos")).toBeTruthy();
    expect(screen.queryByText(/^Views$/)).toBeNull();
  });
});
