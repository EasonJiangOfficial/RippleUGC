// @vitest-environment jsdom
/**
 * The ONE "UGC Deal performance" card (owner 2026-10-22: "combine these
 * graphs into one on the ugc deals page").
 *
 * Pins: the tiles are the metric selector and drive the chart; every tile
 * equals the sum of what the chart draws for it; one range and one platform
 * control apply to every metric; no fake zeros without accounts / synced data;
 * an API error stays inline while Posts keeps working.
 *
 * recharts is replaced by a recorder that writes the rows and the drawn
 * series onto the DOM, so "what the chart draws" is read, not assumed.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { subDays } from "date-fns";

vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: ({ data, children }: { data: unknown[]; children?: React.ReactNode }) => (
      <div data-testid="area-chart" data-rows={JSON.stringify(data)}>
        {children}
      </div>
    ),
    Area: ({ dataKey }: { dataKey: string }) => <i data-testid="area" data-key={dataKey} />,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});

import {
  CampaignStatsCard,
  buildEngagementRows,
  type PostActivityEntry,
} from "@/components/campaigns/CampaignStatsCard";

const now = new Date();
const iso = (daysAgo: number) => subDays(now, daysAgo).toISOString();

// 7d: 4 · 30d: 5 · 90d: 6 (a post to two platforms counts once on each).
// Instagram 30d: 3 · TikTok 30d: 2.
const POSTS: PostActivityEntry[] = [
  { date: iso(0), platforms: ["instagram"] },
  { date: iso(0), platforms: ["tiktok"] },
  { date: iso(2), platforms: ["instagram", "tiktok"] },
  { date: iso(20), platforms: ["instagram"] },
  { date: iso(60), platforms: ["tiktok"] },
];

const zero = { views: 0, likes: 0, comments: 0, shares: 0, saved: 0 };
const m = (views: number) => ({ ...zero, views, likes: views / 10 });

/** 90 UTC-day points like the API; values placed by position from the end.
 *  Views — 7d: 150 · 30d: 450 · 90d: 950 · TikTok 30d: 50 · TikTok 90d: 550. */
function timeseries() {
  return Array.from({ length: 90 }, (_, i) => {
    const daysAgo = 89 - i;
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - daysAgo);
    const byPlatform: Record<string, typeof zero> = {};
    if (daysAgo === 0) {
      byPlatform.INSTAGRAM = m(100);
      byPlatform.TIKTOK = m(50);
    }
    if (daysAgo === 10) byPlatform.INSTAGRAM = m(300);
    if (daysAgo === 40) byPlatform.TIKTOK = m(500);
    const total = Object.values(byPlatform).reduce((a, x) => a + x.views, 0);
    return { date: d.toISOString().slice(0, 10), ...m(total), byPlatform };
  });
}

function stats(over: Record<string, unknown> = {}) {
  return {
    postCount: 4,
    viewCount: 950,
    likeCount: 95,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    rangeDays: 90,
    timeseries: timeseries(),
    connectedAccounts: [
      { id: "a1", platform: "INSTAGRAM", username: "glowlab", profilePictureUrl: null, followersCount: 12400, mediaCount: 3 },
      { id: "a2", platform: "TIKTOK", username: "glowtok", profilePictureUrl: null, followersCount: null, mediaCount: null },
    ],
    ...over,
  };
}

function mockStats(body: unknown, ok = true) {
  const f = vi.fn(() =>
    Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => body } as Response),
  );
  global.fetch = f as unknown as typeof fetch;
  return f;
}

const tile = (k: string) => screen.getByTestId(`metric-tile-${k}`);
const value = (k: string) => screen.getByTestId(`metric-value-${k}`).textContent;

/** Sum of every value the chart draws: rows x drawn series. */
function charted(): number {
  const rows = JSON.parse(screen.getByTestId("area-chart").getAttribute("data-rows")!) as Array<
    Record<string, number | string>
  >;
  const keys = screen.getAllByTestId("area").map((a) => a.getAttribute("data-key")!);
  return rows.reduce((t, r) => t + keys.reduce((s, k) => s + Number(r[k] ?? 0), 0), 0);
}
const drawnKeys = () => screen.getAllByTestId("area").map((a) => a.getAttribute("data-key"));

async function renderReady(body: unknown = stats(), posts = POSTS) {
  const f = mockStats(body);
  render(<CampaignStatsCard campaignId="camp-1" postEntries={posts} />);
  await waitFor(() => expect(screen.queryAllByTestId(/^metric-value-/)).toHaveLength(6));
  return f;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("Deal performance card — tiles select the chart", () => {
  it("defaults to Posts: Posts tile pressed, chart shows posts, tile equals the charted total", async () => {
    await renderReady();
    expect(screen.getAllByTestId("deal-performance-card")).toHaveLength(1);
    expect(tile("posts").getAttribute("aria-pressed")).toBe("true");
    for (const k of ["views", "likes", "comments", "shares", "saved"]) {
      expect(tile(k).getAttribute("aria-pressed")).toBe("false");
    }
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("posts");
    expect(value("posts")).toBe("5");
    expect(charted()).toBe(5);
    expect(screen.getByTestId("performance-range-caption").textContent).toBe("Last 30 days");
  });

  it("clicking a tile selects it and the chart follows", async () => {
    await renderReady();
    fireEvent.click(tile("views"));
    expect(tile("views").getAttribute("aria-pressed")).toBe("true");
    expect(tile("posts").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("views");
    expect(value("views")).toBe("450");
    expect(charted()).toBe(450);

    fireEvent.click(tile("likes"));
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("likes");
    expect(value("likes")).toBe("45");
    expect(charted()).toBe(45);
  });

  it("tiles are real buttons (keyboard-operable, aria-pressed)", async () => {
    await renderReady();
    for (const k of ["posts", "views", "likes", "comments", "shares", "saved"]) {
      expect(tile(k).tagName).toBe("BUTTON");
      expect(tile(k).getAttribute("type")).toBe("button");
    }
  });
});

describe("Deal performance card — one range + one platform control for every metric", () => {
  it("the range applies to Posts and to engagement alike, and each tile still equals its chart", async () => {
    await renderReady();
    fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: "7d" }));
    expect(screen.getByTestId("performance-range-caption").textContent).toBe("Last 7 days");
    expect(value("posts")).toBe("4");
    expect(charted()).toBe(4);
    expect(value("views")).toBe("150");
    fireEvent.click(tile("views"));
    expect(charted()).toBe(150);

    fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: "90d" }));
    expect(value("views")).toBe("950");
    expect(charted()).toBe(950);
    expect(value("posts")).toBe("6");
  });

  it("the platform filter applies to Posts and to engagement alike", async () => {
    await renderReady();
    const group = screen.getByRole("group", { name: "Performance platform" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "All",
      "Instagram",
      "TikTok",
    ]);
    expect(drawnKeys()).toEqual(["instagram", "tiktok"]);

    fireEvent.click(within(group).getByRole("button", { name: "TikTok" }));
    expect(screen.getByTestId("performance-range-caption").textContent).toBe("Last 30 days · TikTok");
    expect(drawnKeys()).toEqual(["tiktok"]);
    expect(value("posts")).toBe("2");
    expect(charted()).toBe(2);
    expect(value("views")).toBe("50");
    fireEvent.click(tile("views"));
    expect(charted()).toBe(50);

    fireEvent.click(within(group).getByRole("button", { name: "Instagram" }));
    expect(value("views")).toBe("400");
    expect(charted()).toBe(400);
    expect(value("posts")).toBe("3");
  });

  it("every drawn series has a number on every day — a missing key is a gap in a stacked area", async () => {
    await renderReady();
    for (const k of ["posts", "views"]) {
      fireEvent.click(tile(k));
      const rows = JSON.parse(screen.getByTestId("area-chart").getAttribute("data-rows")!) as Array<
        Record<string, unknown>
      >;
      expect(rows).toHaveLength(30);
      for (const r of rows) for (const key of drawnKeys()) expect(typeof r[key!]).toBe("number");
    }
  });

  it("Posts and engagement share one x-axis (same day buckets)", async () => {
    await renderReady();
    const labels = () =>
      (JSON.parse(screen.getByTestId("area-chart").getAttribute("data-rows")!) as Array<{ date: string }>).map(
        (r) => r.date,
      );
    const posts = labels();
    fireEvent.click(tile("views"));
    expect(labels()).toEqual(posts);
  });

  it("hides the platform filter when only one platform has data", async () => {
    await renderReady(stats({ timeseries: timeseries().map((p) => ({ ...p, byPlatform: {} })) }), [
      { date: iso(1), platforms: ["instagram"] },
    ]);
    expect(screen.queryByRole("group", { name: "Performance platform" })).toBeNull();
  });

  it("lets the controls wrap instead of overflowing a phone (review UI-7)", async () => {
    await renderReady();
    expect(screen.getByTestId("performance-controls").className).toContain("flex-wrap");
  });

  it("fetches the stats once; changing the range never refetches", async () => {
    const f = await renderReady();
    fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: "7d" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: "90d" }));
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("/api/campaigns/camp-1/stats?range=90");
  });
});

describe("Deal performance card — no fake zeros", () => {
  it("no connected accounts: engagement tiles read — with a hint, and the chart a quiet empty state", async () => {
    await renderReady(stats({ connectedAccounts: [], postCount: 0, timeseries: timeseries().map((p) => ({ ...p, ...zero, byPlatform: {} })) }));
    for (const k of ["views", "likes", "comments", "shares", "saved"]) {
      expect(value(k)).toBe("—");
    }
    expect(value("posts")).toBe("5");
    expect(screen.getByTestId("engagement-hint").textContent).toMatch(/connect an account/i);

    fireEvent.click(tile("views"));
    const empty = screen.getByTestId("performance-chart-empty");
    expect(empty.textContent).toMatch(/connect an account/i);
    expect(screen.queryByTestId("area-chart")).toBeNull();
  });

  it("accounts connected but nothing synced yet: — , not 0", async () => {
    await renderReady(stats({ postCount: 0, timeseries: timeseries().map((p) => ({ ...p, ...zero, byPlatform: {} })) }));
    expect(value("views")).toBe("—");
    expect(screen.getByTestId("engagement-hint").textContent).toMatch(/first sync/i);
  });

  it("no posts at all: Posts reads 0 and the chart says so, with the schedule link", async () => {
    await renderReady(stats(), []);
    expect(value("posts")).toBe("0");
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts yet/i);
    expect(screen.getByRole("link", { name: /schedule your first post/i })).toBeTruthy();
  });
});

describe("Deal performance card — API error stays inline", () => {
  it("engagement shows — and the error, Posts keeps working, Try again refetches", async () => {
    const f = mockStats({ error: "Stats are down." }, false);
    render(<CampaignStatsCard campaignId="camp-1" postEntries={POSTS} />);
    await waitFor(() => expect(value("views")).toBe("—"));
    expect(value("posts")).toBe("5");
    expect(screen.getByTestId("engagement-hint").textContent).toBe("Stats are down.");
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("posts");

    fireEvent.click(tile("views"));
    expect(screen.getByTestId("performance-chart-empty").textContent).toContain("Stats are down.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
  });
});

describe("Deal performance card — one home per figure", () => {
  it("drops the duplicated Connected accounts list, keeps follower counts the accounts section lacks", async () => {
    await renderReady();
    expect(screen.queryByText(/connected accounts/i)).toBeNull();
    const followers = screen.getByTestId("performance-followers");
    expect(followers.textContent).toContain("12.4K");
    // A null follower count (PFM accounts) is omitted, never shown as 0.
    expect(followers.textContent).not.toContain("glowtok");
  });
});

describe("buildEngagementRows", () => {
  it("labels a date-only key on its own calendar day (no UTC-midnight shift)", () => {
    const rows = buildEngagementRows(
      [{ date: "2026-05-18", ...zero, byPlatform: { INSTAGRAM: m(10) } }],
      "views",
      7,
    );
    expect(rows).toEqual([{ date: "May 18", instagram: 10 }]);
  });
});
