// @vitest-environment jsdom
/**
 * CreatorAnalyticsBands / EarningsOverTimeCard — the brand/community chart
 * PRIMITIVES reused (not the `ContentSection` wrapper), split into two
 * independently-mounted, independently-fetching pieces so
 * `app/dashboard/page.tsx` can place them in different rows (layout
 * restructure, owner: "there are still these weird gaps" — pairing a card of
 * very different natural height with a tall stack kept leaving gaps no
 * matter which card got moved where).
 *
 * Pinned:
 *  - `CreatorAnalyticsBands` fetches GET /api/dashboard/analytics-bands
 *    ?window=30d and renders "Views by platform" sharing a row with "Videos
 *    by platform" and "View distribution" — three cards, all the shared
 *    `ChartCard` at the same fixed height (the pattern already proven
 *    gap-free elsewhere in this app). NO "Earnings over time" here (it lives
 *    in `EarningsOverTimeCard`, mounted next to the Engagement stat card
 *    instead) and NO Posting-cadence card (owner correction, 2026-07-23:
 *    "posting cadence and posting consistency are basically the same
 *    thing… get rid of [cadence] on the creator side" — it duplicated the
 *    existing ConsistencyHeatmap widget).
 *  - `EarningsOverTimeCard` independently fetches the SAME endpoint and
 *    renders only the Earnings-over-time chart.
 *  - A failed payload load shows the error + Retry recovers, for both.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";

vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children);
  const names = [
    "ResponsiveContainer",
    "BarChart",
    "Bar",
    "XAxis",
    "YAxis",
    "CartesianGrid",
    "Tooltip",
    "Cell",
    "PieChart",
    "Pie",
    "AreaChart",
    "Area",
    "LineChart",
    "Line",
    "Legend",
  ];
  return Object.fromEntries(names.map((n) => [n, Passthrough]));
});

vi.mock("framer-motion", () => {
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileHover, whileTap, ...rest } =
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

import {
  CreatorAnalyticsBands,
  EarningsOverTimeCard,
} from "@/app/dashboard/CreatorAnalyticsBands";

/** Zero-seeded 3-day series stubs (shape-faithful, minimal). */
const bandsPayload = {
  trends: {
    window: "30d",
    viewsByPlatform: [],
    cadence: [
      { date: "2026-07-19", posts: 1 },
      { date: "2026-07-20", posts: 0 },
      { date: "2026-07-21", posts: 2 },
    ],
    earnings: [
      { date: "2026-07-19", earnings: 12 },
      { date: "2026-07-20", earnings: 0 },
      { date: "2026-07-21", earnings: 30 },
    ],
    engagementRate: [],
    newMembers: [],
  },
  content: {
    topVideos: [],
    platformViews: [
      { platform: "INSTAGRAM", views: 1000, videos: 2, pct: 67 },
      { platform: "TIKTOK", views: 500, videos: 1, pct: 33 },
      { platform: "YOUTUBE", views: 0, videos: 0, pct: 0 },
      { platform: "FACEBOOK", views: 0, videos: 0, pct: 0 },
    ],
    viewDistribution: [
      { label: "0", min: 0, max: 1, count: 0 },
      { label: "1-100", min: 1, max: 100, count: 1 },
    ],
    platformVideos: [
      { platform: "INSTAGRAM", videos: 2, pct: 67 },
      { platform: "TIKTOK", videos: 1, pct: 33 },
      { platform: "YOUTUBE", videos: 0, pct: 0 },
      { platform: "FACEBOOK", videos: 0, pct: 0 },
    ],
    totalVideosDeduped: 3,
  },
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/dashboard/analytics-bands")) {
      return new Response(JSON.stringify(bandsPayload), { status: 200 });
    }
    // NOT /api/dashboard/posting-calendar — the creator dashboard has no
    // Posting-cadence card anymore, so nothing should ever request it. A
    // stray request here fails loudly instead of being silently served.
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CreatorAnalyticsBands", () => {
  it("fetches the analytics-bands payload and renders Views-by-platform sharing a row with Videos-by-platform + View distribution — NO Earnings, NO Posting-cadence card", async () => {
    render(<CreatorAnalyticsBands />);

    // No Posting-cadence card, no month-calendar browser (owner: the creator
    // already has ConsistencyHeatmap — the ported Cadence card was a dupe).
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
    expect(screen.queryByText("Posting cadence")).toBeNull();
    expect(screen.queryByText("Your Videos Calendar")).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Cadence view" }),
    ).toBeNull();

    // The platform-mix trio shares its row under a "Platform mix" heading.
    // "Earnings over time" moved OUT of this band entirely — it's
    // EarningsOverTimeCard's job now (below), next to Engagement.
    expect(screen.getByText("Platform mix")).toBeInTheDocument();
    expect(screen.queryByText("Earnings over time")).toBeNull();
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
    expect(screen.getByText("View distribution")).toBeInTheDocument();
    expect(screen.queryByText("Top videos")).toBeNull();

    // Wiring: exactly ONE fetch, the bands payload — no calendar endpoint,
    // no brand/community leakage.
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/dashboard/analytics-bands?window=30d"]);
  });

  it("a failed payload load shows the error and Retry recovers", async () => {
    const failing = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
      )
      .mockImplementation(mockFetch());
    vi.stubGlobal("fetch", failing);

    render(<CreatorAnalyticsBands />);
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Views by platform")).toBeInTheDocument();
  });
});

describe("EarningsOverTimeCard", () => {
  it("independently fetches the analytics-bands payload and renders ONLY the Earnings-over-time chart", async () => {
    render(<EarningsOverTimeCard />);

    expect(await screen.findByText("Earnings over time")).toBeInTheDocument();
    expect(screen.getByText("Accrued per day · last 30 days")).toBeInTheDocument();
    // Nothing from the band this card no longer belongs to.
    expect(screen.queryByText("Views by platform")).toBeNull();
    expect(screen.queryByText("Videos by platform")).toBeNull();
    expect(screen.queryByText("View distribution")).toBeNull();

    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0),
    );
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual(["/api/dashboard/analytics-bands?window=30d"]);
  });

  it("a failed payload load shows the error and Retry recovers", async () => {
    const failing = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
      )
      .mockImplementation(mockFetch());
    vi.stubGlobal("fetch", failing);

    render(<EarningsOverTimeCard />);
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Earnings over time")).toBeInTheDocument();
  });
});
