/**
 * runPublicHandleFeedRefresh: which tracking-only accounts a tick reads, in
 * which order, how many, how often, and where it stops.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  roster: [] as Record<string, unknown>[],
  logins: [] as Record<string, unknown>[],
  findMany: vi.fn(),
  settings: vi.fn(),
  gate: vi.fn(),
  refresh: vi.fn(),
  followers: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findMany: mocks.findMany }, $transaction: vi.fn() },
}));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.settings }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.gate }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: mocks.followers }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
// Matching after an import is pinned in public-handle-one-account.test.ts.
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() }, matchJobId: (u: string) => `match-user-${u}` }));
vi.mock("@/lib/sync/boosted-feed-refresh", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/boosted-feed-refresh")>()),
  refreshBoostedFeedAccount: mocks.refresh,
}));

import {
  PUBLIC_HANDLE_FEED_ATTRIBUTION,
  PUBLIC_HANDLE_FEED_WHERE,
  runPublicHandleFeedRefresh,
} from "@/lib/sync/public-handle-refresh";

const NOW = new Date("2026-11-03T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
type Row = {
  platform: string;
  id: string;
  userId: string;
  username: string;
  campaignId: string | null;
  boostedFeedSyncState: unknown;
  campaign: { viewFreezeDays: number | null } | null;
};
const row = (id: string, over: Partial<Row> = {}): Row => ({
  platform: "TIKTOK",
  id,
  userId: `u-${id}`,
  username: id,
  campaignId: "deal",
  boostedFeedSyncState: null,
  campaign: { viewFreezeDays: null },
  ...over,
});
const checkpoint = (r: Row, over: Record<string, unknown> = {}) => ({
  v: 1,
  platform: r.platform,
  campaignId: r.campaignId,
  handle: r.username,
  pageId: "page",
  phase: "refresh",
  cursor: null,
  previousCursor: null,
  startDate: null,
  completedAt: hoursAgo(48),
  nextSyncAt: hoursAgo(1),
  revision: 3,
  ...over,
});
const withState = (r: Row, over: Record<string, unknown> = {}): Row => ({
  ...r,
  boostedFeedSyncState: checkpoint(r, over),
});
const ok = (over = {}) => ({
  pages: 1, discovered: 1, updated: 0, errors: 0, requests: 2, skipped: false, status: "ok", ...over,
});
const scraperFor = vi.fn((platform: string) => ({ platform, resolve: vi.fn(), posts: vi.fn() }));
const tick = () => runPublicHandleFeedRefresh({ createScraper: scraperFor as never, now: () => NOW });
const attempted = () => mocks.refresh.mock.calls.map((c) => c[0].account.id);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.roster = [];
  mocks.logins = [];
  mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
    where.provider === "PUBLIC_HANDLE" ? mocks.roster : mocks.logins,
  );
  mocks.settings.mockResolvedValue({ viewFreezeDays: 14, autoRefreshHour: 6, refreshOrchestratorHour: null, autoRefreshEnabled: true });
  mocks.gate.mockResolvedValue({ allowed: true, remaining: 0, retryAfterSec: 0 });
  mocks.refresh.mockResolvedValue(ok());
  mocks.followers.mockResolvedValue(1234);
});

/** Evaluates exactly the Prisma operators PUBLIC_HANDLE_FEED_WHERE uses. */
function matches(value: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Record<string, unknown>[]).some((c) => matches(value, c));
    const v = value[key];
    if (cond === null || typeof cond !== "object") return v === cond;
    const c = cond as Record<string, unknown>;
    if ("in" in c) return (c.in as unknown[]).includes(v);
    if ("not" in c) return v !== c.not;
    if ("is" in c) return v != null && matches(v as Record<string, unknown>, c.is as Record<string, unknown>);
    return matches((v ?? {}) as Record<string, unknown>, c);
  });
}

describe("eligibility", () => {
  const base = {
    provider: "PUBLIC_HANDLE",
    disconnectedAt: null,
    accessToken: "",
    platform: "INSTAGRAM",
    campaignId: "deal",
    campaign: { fulfilment: "NORMAL", brandId: null },
  };
  it.each([
    ["PUBLIC_HANDLE on a normal deal", base, true],
    ["PUBLIC_HANDLE on no deal", { ...base, campaignId: null, campaign: null }, true],
    ["PUBLIC_HANDLE on YouTube", { ...base, platform: "YOUTUBE" }, true],
    ["a disconnected PUBLIC_HANDLE row", { ...base, disconnectedAt: NOW }, false],
    ["PUBLIC_HANDLE on a BOOSTED deal", { ...base, campaign: { fulfilment: "BOOSTED", brandId: null } }, false],
    [
      "PUBLIC_HANDLE on a brand-sponsored deal",
      { ...base, campaign: { fulfilment: "NORMAL", brandId: "brand-1", brand: { orgType: "BRAND" } } },
      false,
    ],
    [
      "PUBLIC_HANDLE on a brand deal whose org did not load",
      { ...base, campaign: { fulfilment: "NORMAL", brandId: "brand-1", brand: null } },
      false,
    ],
    [
      "PUBLIC_HANDLE on a community replica",
      { ...base, campaign: { fulfilment: "NORMAL", brandId: "community-1", brand: { orgType: "COMMUNITY" } } },
      true,
    ],
    ["PUBLIC_HANDLE on Facebook", { ...base, platform: "FACEBOOK" }, false],
    ["a PARTNER row on a BOOSTED deal (retired)", { ...base, provider: "PARTNER", campaign: { fulfilment: "BOOSTED" } }, false],
    ["a PARTNER row on a normal deal", { ...base, provider: "PARTNER" }, false],
    ["a login row", { ...base, provider: "META_DIRECT", accessToken: "ciphertext" }, false],
    ["a PUBLIC_HANDLE row that somehow holds a token", { ...base, accessToken: "ciphertext" }, false],
  ])("%s -> %s", (_label, account, eligible) => {
    expect(matches(account, PUBLIC_HANDLE_FEED_WHERE)).toBe(eligible);
  });

  it("the roster query is exactly the eligibility filter", async () => {
    await tick();
    const rosterCall = mocks.findMany.mock.calls.find((c) => c[0].where.provider === "PUBLIC_HANDLE")!;
    expect(rosterCall[0].where).toEqual({
      provider: "PUBLIC_HANDLE",
      disconnectedAt: null,
      accessToken: "",
      platform: { in: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] },
      OR: [
        { campaignId: null },
        {
          campaign: {
            is: {
              fulfilment: { not: "BOOSTED" },
              OR: [{ brandId: null }, { brand: { is: { orgType: "COMMUNITY" } } }],
            },
          },
        },
      ],
    });
  });

  it("meters under its own attribution key", () => {
    expect(PUBLIC_HANDLE_FEED_ATTRIBUTION).toBe("system:public-handle-feed");
  });
});

describe("order, size and cadence", () => {
  it("never-synced first, then the most overdue; rows not yet due wait", async () => {
    const a = withState(row("a"), { nextSyncAt: hoursAgo(2) });
    const c = withState(row("c"), { nextSyncAt: hoursAgo(5) });
    const fresh = row("b");
    const notDue = withState(row("d"), { nextSyncAt: new Date(NOW.getTime() + 3_600_000).toISOString() });
    const backingOff = withState(row("e"), { retryAfterAt: new Date(NOW.getTime() + 60_000).toISOString() });
    // Re-pointed to another deal: the engine restarts the scan, so it counts as never synced.
    const moved = { ...withState(row("f"), { nextSyncAt: hoursAgo(1) }), campaignId: "other-deal" };
    mocks.roster = [a, c, fresh, notDue, backingOff, moved];
    await tick();
    expect(attempted()).toEqual(["b", "f", "c", "a"]);
  });

  it("an unbound account is read like a bound one", async () => {
    mocks.roster = [row("solo", { campaignId: null })];
    await tick();
    expect(mocks.refresh.mock.calls[0][0]).toMatchObject({
      account: { id: "solo", campaignId: null, platform: "TIKTOK" },
      siteFreezeDays: 14,
      autoRefreshHour: 6,
    });
  });

  it("finished scans wait when auto refresh is off; first scans still run", async () => {
    mocks.settings.mockResolvedValue({ viewFreezeDays: 14, autoRefreshHour: 6, refreshOrchestratorHour: null, autoRefreshEnabled: false });
    mocks.roster = [withState(row("done")), row("new")];
    await tick();
    expect(attempted()).toEqual(["new"]);
  });

  it("reads at most 50 accounts per tick", async () => {
    mocks.roster = Array.from({ length: 60 }, (_, i) => row(`r${String(i).padStart(2, "0")}`));
    const result = await tick();
    expect(mocks.refresh).toHaveBeenCalledTimes(50);
    expect(result.accounts).toBe(50);
  });

  it("each account at most once per 60 minutes (fail-closed gate per account)", async () => {
    mocks.roster = [row("seen"), row("fresh")];
    mocks.gate.mockImplementation(async (key: string) => ({ allowed: key !== "public-handle-feed:seen", remaining: 0, retryAfterSec: 0 }));
    const result = await tick();
    expect(mocks.gate).toHaveBeenCalledWith("public-handle-feed:seen", { maxRequests: 1, windowSec: 3600, failClosed: true });
    expect(attempted()).toEqual(["fresh"]);
    expect(result.accounts).toBe(1);
  });
});

describe("stops and skips", () => {
  it("a budget stop ends that platform for the tick; other platforms carry on", async () => {
    mocks.roster = [row("t1"), row("t2"), row("i1", { platform: "INSTAGRAM" })];
    mocks.refresh.mockImplementation(async ({ account }: { account: Row }) =>
      account.id === "t1" ? ok({ pages: 0, status: "budget" }) : ok(),
    );
    const result = await tick();
    expect(attempted()).toEqual(["i1", "t1"]);
    expect(result.stopped).toEqual({ TIKTOK: "budget" });
    expect(mocks.gate).not.toHaveBeenCalledWith("public-handle-feed:t2", expect.anything());
  });

  it("skips a handle the student also holds through a live login row", async () => {
    mocks.roster = [row("maya.posts", { userId: "student" }), row("other", { userId: "student" })];
    mocks.logins = [{ userId: "student", platform: "TIKTOK", username: "@Maya.Posts" }];
    await tick();
    expect(attempted()).toEqual(["other"]);
    const loginCall = mocks.findMany.mock.calls.find((c) => c[0].where.provider !== "PUBLIC_HANDLE")!;
    expect(loginCall[0].where).toEqual({
      userId: { in: ["student"] },
      disconnectedAt: null,
      accessToken: { not: "" },
    });
  });

  it("one scraper per platform per tick", async () => {
    mocks.roster = [row("t1"), row("t2"), row("y1", { platform: "YOUTUBE" })];
    await tick();
    expect(scraperFor.mock.calls.map((c) => c[0]).sort()).toEqual(["TIKTOK", "YOUTUBE"]);
  });
});

describe("follower counts", () => {
  it("read on a first scan and on a finished-history refresh, never mid-history or after a stop", async () => {
    mocks.roster = [
      row("first"),
      withState(row("history"), { phase: "history", completedAt: null, cursor: "c1", nextSyncAt: hoursAgo(1) }),
      withState(row("daily", { platform: "INSTAGRAM" })),
      row("empty"),
    ];
    mocks.refresh.mockImplementation(async ({ account }: { account: Row }) =>
      account.id === "empty" ? ok({ pages: 0 }) : ok(),
    );
    const result = await tick();
    expect(mocks.followers.mock.calls.map((c) => c[0].id).sort()).toEqual(["daily", "first"]);
    expect(mocks.followers).toHaveBeenCalledWith(
      { id: "first", platform: "TIKTOK", username: "first" },
      { tier: "bulk" },
    );
    expect(result.followers).toBe(2);
  });
});
