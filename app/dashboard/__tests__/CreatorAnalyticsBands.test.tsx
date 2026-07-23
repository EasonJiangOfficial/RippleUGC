// @vitest-environment jsdom
/**
 * CreatorAnalyticsBands — the brand/community bands PORTED to the creator
 * dashboard (owner: "bring them over… only for the creator and their metrics
 * instead").
 *
 * Pinned:
 *  - ONE payload fetch: GET /api/dashboard/analytics-bands?window=30d.
 *  - The SHARED CadenceCard renders with the CREATOR calendar wiring: the
 *    month browser titled "Your Videos Calendar" fetching
 *    /api/dashboard/posting-calendar (never a brand/community endpoint), with
 *    the same Calendar|Bars toggle the leader dashboards have.
 *  - The SHARED EarningsCard renders ("Earnings over time · accrued per day").
 *  - The SHARED ContentSection platform-mix trio renders (Views by platform ·
 *    Videos by platform · View distribution) with NO static top-videos grid
 *    (the interactive card owns that surface).
 *  - A failed payload load shows the error + Retry recovers.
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

import { CreatorAnalyticsBands } from "@/app/dashboard/CreatorAnalyticsBands";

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

const calendarPayload = {
  month: "2026-07",
  days: [{ date: "2026-07-01", count: 0 }],
  firstActivityMonth: "2026-01",
  stats: { activeDays: 0, totalPosts: 0, peakDay: null },
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/dashboard/analytics-bands")) {
      return new Response(JSON.stringify(bandsPayload), { status: 200 });
    }
    if (url.startsWith("/api/dashboard/posting-calendar")) {
      return new Response(JSON.stringify(calendarPayload), { status: 200 });
    }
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
  it("fetches ONE analytics-bands payload and renders the three ported bands, creator-wired", async () => {
    render(<CreatorAnalyticsBands />);

    // Cadence card — the shared component with the CREATOR calendar copy.
    expect(await screen.findByText("Posting cadence")).toBeInTheDocument();
    expect(screen.getByText("Your Videos Calendar")).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Cadence view" }),
    ).toBeInTheDocument();

    // Earnings card.
    expect(screen.getByText("Earnings over time")).toBeInTheDocument();

    // Platform-mix trio (ContentSection platformMixOnly) — no static grid.
    expect(screen.getByText("Platform mix")).toBeInTheDocument();
    expect(screen.getByText("Views by platform")).toBeInTheDocument();
    expect(screen.getByText("Videos by platform")).toBeInTheDocument();
    expect(screen.getByText("View distribution")).toBeInTheDocument();
    expect(screen.queryByText("Top videos")).toBeNull();

    // Wiring: ONE bands payload fetch + the CREATOR calendar endpoint only.
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(
      urls.filter((u) => u.startsWith("/api/dashboard/analytics-bands")),
    ).toEqual(["/api/dashboard/analytics-bands?window=30d"]);
    await waitFor(() =>
      expect(
        urls.concat(vi.mocked(fetch).mock.calls.map((c) => String(c[0])))
          .some((u) => u.startsWith("/api/dashboard/posting-calendar?month=")),
      ).toBe(true),
    );
    for (const u of vi.mocked(fetch).mock.calls.map((c) => String(c[0]))) {
      expect(u).not.toContain("/api/brand/");
      expect(u).not.toContain("/api/community/");
    }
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
    expect(await screen.findByText("Posting cadence")).toBeInTheDocument();
  });
});
