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
import { format, subDays } from "date-fns";

const impersonation = vi.hoisted(() => ({ readOnly: false }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: impersonation.readOnly, viewingName: null }),
}));

vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: ({ data, children }: { data: unknown[]; children?: React.ReactNode }) => (
      <div data-testid="area-chart" data-rows={JSON.stringify(data)}>
        {children}
      </div>
    ),
    Area: ({ dataKey, stackId }: { dataKey: string; stackId?: string }) => (
      <i data-testid="area" data-key={dataKey} data-stack={stackId ?? ""} />
    ),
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
  buildPostRows,
  type PostActivityEntry,
} from "@/components/campaigns/CampaignStatsCard";

const now = new Date();
const iso = (daysAgo: number) => subDays(now, daysAgo).toISOString();

// Posts (each post ONCE) — 7d: 3 · 30d: 4 · 90d: 5. Per platform a post to
// two platforms counts on each: Instagram 30d: 3 · TikTok 30d: 2.
// The failed and cancelled posts never count (review F2).
const POSTS: PostActivityEntry[] = [
  { date: iso(0), platforms: ["instagram"] },
  { date: iso(0), platforms: ["tiktok"] },
  { date: iso(2), platforms: ["instagram", "tiktok"] },
  { date: iso(20), platforms: ["instagram"] },
  { date: iso(60), platforms: ["tiktok"] },
  { date: iso(1), platforms: ["instagram"], status: "FAILED" },
  { date: iso(3), platforms: ["tiktok"], status: "CANCELLED" },
];

const zero = { views: 0, likes: 0, comments: 0, shares: 0, saved: 0 };
const m = (views: number) => ({ ...zero, views, likes: views / 10 });

/** 90 day points like the API returns for ?tz=<the viewer's zone>, keyed by
 *  the LOCAL day; values placed by position from the end.
 *  Views — 7d: 150 · 30d: 450 · 90d: 950 · TikTok 30d: 50 · TikTok 90d: 550. */
function timeseries() {
  return Array.from({ length: 90 }, (_, i) => {
    const daysAgo = 89 - i;
    const byPlatform: Record<string, typeof zero> = {};
    if (daysAgo === 0) {
      byPlatform.INSTAGRAM = m(100);
      byPlatform.TIKTOK = m(50);
    }
    if (daysAgo === 10) byPlatform.INSTAGRAM = m(300);
    if (daysAgo === 40) byPlatform.TIKTOK = m(500);
    const total = Object.values(byPlatform).reduce((a, x) => a + x.views, 0);
    return { date: format(subDays(new Date(), daysAgo), "yyyy-MM-dd"), ...m(total), byPlatform };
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

const chartRows = () =>
  JSON.parse(screen.getByTestId("area-chart").getAttribute("data-rows")!) as Array<
    Record<string, number | string>
  >;
const sumLine = (k: string) => chartRows().reduce((t, r) => t + Number(r[k] ?? 0), 0);
/** The drawn line a tile sums: the Total line when drawn, else the one line. */
function charted(): number {
  const keys = screen.getAllByTestId("area").map((a) => a.getAttribute("data-key")!);
  if (keys.includes("total")) return sumLine("total");
  expect(keys).toHaveLength(1);
  return sumLine(keys[0]);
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
    expect(value("posts")).toBe("4");
    expect(charted()).toBe(4);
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
    expect(value("posts")).toBe("3");
    expect(charted()).toBe(3);
    expect(value("views")).toBe("150");
    fireEvent.click(tile("views"));
    expect(charted()).toBe(150);

    fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: "90d" }));
    expect(value("views")).toBe("950");
    expect(charted()).toBe(950);
    expect(value("posts")).toBe("5");
  });

  it("the platform filter applies to Posts and to engagement alike", async () => {
    await renderReady();
    const group = screen.getByRole("group", { name: "Performance platform" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "All",
      "Instagram",
      "TikTok",
    ]);
    expect(drawnKeys()).toEqual(["instagram", "tiktok", "total"]);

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

  it("every drawn series has a number on every day — a missing key is a gap in the area", async () => {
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
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe(
      `/api/campaigns/camp-1/stats?range=90&tz=${encodeURIComponent(tz)}`,
    );
  });
});

describe("Deal performance card — no fake zeros", () => {
  it("no connected accounts: engagement tiles read — with a hint, and the chart a quiet empty state", async () => {
    await renderReady(stats({ connectedAccounts: [], postCount: 0, timeseries: timeseries().map((p) => ({ ...p, ...zero, byPlatform: {} })) }));
    for (const k of ["views", "likes", "comments", "shares", "saved"]) {
      expect(value(k)).toBe("—");
    }
    expect(value("posts")).toBe("4");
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

  it("no posts at all: Posts reads 0 and the chart says so for the range, with a schedule link for THIS deal", async () => {
    await renderReady(stats(), []);
    expect(value("posts")).toBe("0");
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts in the last 30 days/i);
    expect(screen.queryByText(/no posts yet/i)).toBeNull();
    expect(
      screen.getByRole("link", { name: /schedule a post/i }).getAttribute("href"),
    ).toBe("/posts/create?campaignId=camp-1");
    expect(screen.queryByText(/schedule your first post/i)).toBeNull();
  });

  it("the empty copy names the selected range: 7, 30 and 90 days", async () => {
    await renderReady(stats(), []);
    const range = (r: string) =>
      fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: r }));
    for (const [r, n] of [["7d", 7], ["30d", 30], ["90d", 90]] as const) {
      range(r);
      expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(
        new RegExp(`^no posts in the last ${n} days`, "i"),
      );
      expect(screen.getByRole("link", { name: /schedule a post/i })).toBeInTheDocument();
    }
  });

  it("videos older than the range: the range reads empty (not a flat chart), and the range that holds them draws", async () => {
    // Owner report 2026-10-22: every video was posted months ago, so 7d and
    // 30d hold none. The posts exist; the range is what is empty.
    await renderReady(stats(), [
      { date: iso(60), platforms: ["youtube"] },
      { date: iso(400), platforms: ["youtube"] },
    ]);
    const range = (r: string) =>
      fireEvent.click(within(screen.getByRole("group", { name: "Performance range" })).getByRole("button", { name: r }));
    expect(value("posts")).toBe("0");
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts in the last 30 days/i);
    expect(screen.queryByTestId("area-chart")).toBeNull();
    range("7d");
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts in the last 7 days/i);
    range("90d");
    expect(value("posts")).toBe("1");
    expect(screen.queryByTestId("performance-chart-empty")).toBeNull();
    expect(charted()).toBe(1);
  });

  it("a platform filter with no posts in range names the platform (review V2)", async () => {
    await renderReady(stats(), [
      { date: iso(1), platforms: ["tiktok"] },
      { date: iso(60), platforms: ["instagram"] },
    ]);
    const group = screen.getByRole("group", { name: "Performance platform" });
    fireEvent.click(within(group).getByRole("button", { name: "Instagram" }));
    expect(value("posts")).toBe("0");
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(
      /^no instagram posts in the last 30 days/i,
    );
    fireEvent.click(within(group).getByRole("button", { name: "All" }));
    expect(screen.queryByTestId("performance-chart-empty")).toBeNull();
  });

  it("no schedule link on a deactivated deal or in read-only view-as (review F8)", async () => {
    mockStats(stats());
    const { unmount } = render(<CampaignStatsCard campaignId="camp-1" postEntries={[]} canSchedule={false} />);
    await waitFor(() => expect(screen.queryAllByTestId(/^metric-value-/)).toHaveLength(6));
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts in the last 30 days/i);
    expect(screen.queryByRole("link")).toBeNull();
    unmount();

    impersonation.readOnly = true;
    try {
      await renderReady(stats(), []);
      expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/no posts in the last 30 days/i);
      expect(screen.queryByRole("link")).toBeNull();
    } finally {
      impersonation.readOnly = false;
    }
  });

  it("graph-data failed: Posts reads — with an inline retry, never a fake 0 (review F6)", async () => {
    mockStats(stats());
    const retry = vi.fn();
    render(<CampaignStatsCard campaignId="camp-1" postEntries={[]} postsError onRetryPosts={retry} />);
    await waitFor(() => expect(value("views")).toBe("450"));
    expect(value("posts")).toBe("—");
    const empty = screen.getByTestId("performance-chart-empty");
    expect(empty.textContent).toMatch(/couldn't load this deal's posts/i);
    expect(empty.textContent).not.toMatch(/no posts/i);
    fireEvent.click(within(empty).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    // Engagement keeps working beside it.
    fireEvent.click(tile("views"));
    expect(charted()).toBe(450);
  });
});

describe("Deal performance card — API error stays inline", () => {
  it("engagement shows — and a friendly error (never the server's raw string), Posts keeps working, Try again refetches", async () => {
    const f = mockStats({ error: "Not found" }, false);
    render(<CampaignStatsCard campaignId="camp-1" postEntries={POSTS} />);
    await waitFor(() => expect(value("views")).toBe("—"));
    expect(value("posts")).toBe("4");
    expect(screen.getByTestId("engagement-hint").textContent).toBe("Couldn't load views and engagement.");
    expect(screen.getByTestId("performance-chart").getAttribute("data-metric")).toBe("posts");

    fireEvent.click(tile("views"));
    const empty = screen.getByTestId("performance-chart-empty");
    expect(empty.textContent).toContain("Couldn't load views and engagement.");
    // Review F4: a 404 from the tenant guard must not read "Not found".
    expect(screen.queryByText(/not found/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
  });
});

describe("Deal performance card — refetches when the page re-reads the deal (review F1)", () => {
  it("a new refreshKey refetches the stats, and the old figures stay up meanwhile", async () => {
    const empty = stats({ connectedAccounts: [], postCount: 0, timeseries: timeseries().map((p) => ({ ...p, ...zero, byPlatform: {} })) });
    let body: unknown = empty;
    const f = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => body } as Response));
    global.fetch = f as unknown as typeof fetch;
    const { rerender } = render(<CampaignStatsCard campaignId="camp-1" postEntries={POSTS} refreshKey={1} />);
    await waitFor(() => expect(value("views")).toBe("—"));
    expect(screen.getByTestId("engagement-hint").textContent).toMatch(/connect an account/i);

    // The creator connects an account; the page's poll re-reads the deal.
    body = stats();
    rerender(<CampaignStatsCard campaignId="camp-1" postEntries={POSTS} refreshKey={2} />);
    // No skeleton flash while the refetch is in flight.
    expect(screen.queryAllByTestId(/^metric-value-/)).toHaveLength(6);
    await waitFor(() => expect(value("views")).toBe("450"));
    expect(f).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("engagement-hint")).toBeNull();
  });
});

describe("Deal performance card — no per-platform fake zeros (review F3)", () => {
  const noTikTok = () =>
    timeseries().map((p) => {
      const { TIKTOK: _drop, ...rest } = p.byPlatform;
      return { ...p, byPlatform: rest };
    });
  const pick = (name: string) =>
    fireEvent.click(within(screen.getByRole("group", { name: "Performance platform" })).getByRole("button", { name }));

  it("a platform with Ripple posts but no connected account reads — with a per-platform hint", async () => {
    const ig = stats().connectedAccounts[0];
    await renderReady(stats({ connectedAccounts: [ig], timeseries: noTikTok() }));
    pick("TikTok");
    expect(value("posts")).toBe("2");
    for (const k of ["views", "likes", "comments", "shares", "saved"]) expect(value(k)).toBe("—");
    expect(screen.getByTestId("engagement-hint").textContent).toMatch(/connect a tiktok account/i);
    fireEvent.click(tile("views"));
    expect(screen.getByTestId("performance-chart-empty").textContent).toMatch(/connect a tiktok account/i);

    // Instagram still has real figures.
    pick("Instagram");
    expect(value("views")).toBe("400");
  });

  it("a connected platform with nothing synced yet reads — (first sync), not 0", async () => {
    const [ig, tt] = stats().connectedAccounts;
    await renderReady(
      stats({ connectedAccounts: [{ ...ig, syncedPostCount: 3 }, { ...tt, syncedPostCount: 0 }], timeseries: noTikTok() }),
    );
    pick("TikTok");
    expect(value("views")).toBe("—");
    expect(screen.getByTestId("engagement-hint").textContent).toMatch(/tiktok views and engagement appear after the account's first sync/i);
  });
});

describe("Deal performance card — what a figure means (review F2/F3/F4/F5)", () => {
  it("a post to two platforms is ONE post in the tile and on Total, and on each platform line", async () => {
    await renderReady(stats(), [{ date: iso(1), platforms: ["instagram", "tiktok"] }]);
    expect(value("posts")).toBe("1");
    expect(sumLine("total")).toBe(1);
    expect(sumLine("instagram")).toBe(1);
    expect(sumLine("tiktok")).toBe(1);
  });

  it("failed, cancelled and rejected posts are not counted", async () => {
    await renderReady(stats(), [
      { date: iso(1), platforms: ["instagram"], status: "PUBLISHED" },
      { date: iso(1), platforms: ["instagram"], status: "SCHEDULED" },
      { date: iso(1), platforms: ["instagram"], status: "FAILED" },
      { date: iso(1), platforms: ["instagram"], status: "CANCELLED" },
      { date: iso(1), platforms: ["instagram"], status: "REJECTED" },
    ]);
    expect(value("posts")).toBe("2");
  });

  it("platform lines are overlaid, not stacked", async () => {
    await renderReady();
    for (const k of ["posts", "views"]) {
      fireEvent.click(tile(k));
      for (const a of screen.getAllByTestId("area")) expect(a.getAttribute("data-stack")).toBe("");
    }
  });

  it("an engagement metric's caption says it is posts PUBLISHED in the range", async () => {
    await renderReady();
    fireEvent.click(tile("views"));
    expect(screen.getByTestId("performance-range-caption").textContent).toBe(
      "Views on posts published in the last 30 days",
    );
  });

  it("the platform filter applies to the followers line too", async () => {
    await renderReady();
    const group = screen.getByRole("group", { name: "Performance platform" });
    fireEvent.click(within(group).getByRole("button", { name: "TikTok" }));
    // The only TikTok account has no follower count, and IG's is not shown.
    expect(screen.queryByTestId("performance-followers")).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Instagram" }));
    expect(screen.getByTestId("performance-followers").textContent).toContain("12.4K");
  });
});

describe("buildPostRows — the viewer's calendar day (review F1)", () => {
  it("an evening post in Los Angeles lands on today, and today is the last bucket", () => {
    const prev = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      // Thu Oct 22 18:38 PDT = Fri Oct 23 01:38 UTC.
      const now = new Date("2026-10-23T01:38:00.000Z");
      const rows = buildPostRows([{ date: "2026-10-23T01:00:00.000Z", platforms: ["instagram"] }], 7, now);
      expect(rows.map((r) => r.date)).toEqual([
        "Oct 16", "Oct 17", "Oct 18", "Oct 19", "Oct 20", "Oct 21", "Oct 22",
      ]);
      expect(rows[6]).toMatchObject({ total: 1, instagram: 1 });
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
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
    expect(rows).toEqual([{ date: "May 18", total: 0, instagram: 10 }]);
  });
});
