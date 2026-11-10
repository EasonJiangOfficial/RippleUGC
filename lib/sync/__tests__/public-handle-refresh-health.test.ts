/**
 * Sync health from the tracking-only tick (lib/sync/public-handle-refresh.ts):
 * every attempt records its own outcome, and 3 failures in a row back the row
 * off for 24 h in the tick (a coach's manual refresh still goes).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  roster: [] as Record<string, unknown>[],
  findMany: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  executeRaw: vi.fn(),
  gate: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: mocks.findMany, findFirst: mocks.findFirst, updateMany: mocks.updateMany },
    $executeRaw: mocks.executeRaw,
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: async () => ({ viewFreezeDays: 14, autoRefreshHour: 6, refreshOrchestratorHour: null, autoRefreshEnabled: true }),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.gate }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn(async () => null) }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() }, matchJobId: (u: string) => `match-user-${u}` }));
vi.mock("@/lib/sync/boosted-feed-refresh", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/boosted-feed-refresh")>()),
  refreshBoostedFeedAccount: mocks.refresh,
}));

import { BoostedFeedScraperError } from "@/lib/scrape/boosted-public-feed";
import { refreshOnePublicHandleAccount, runPublicHandleFeedRefresh } from "@/lib/sync/public-handle-refresh";

const NOW = new Date("2026-11-05T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const row = (id: string, over: Record<string, unknown> = {}) => ({
  platform: "INSTAGRAM",
  id,
  userId: `u-${id}`,
  username: id,
  campaignId: null,
  boostedFeedSyncState: null,
  syncErrorAt: null,
  syncFailCount: 0,
  campaign: null,
  ...over,
});
const scraper = { platform: "INSTAGRAM", resolve: vi.fn(), posts: vi.fn() };
const tick = () => runPublicHandleFeedRefresh({ createScraper: () => scraper as never, now: () => NOW });
/** The engine reads through the (watched) scraper and swallows its error, as the real one does. */
const engineThatResolves = () =>
  mocks.refresh.mockImplementation(async ({ scraper: s, account }) => {
    try {
      await s.resolve(account.username);
      return { pages: 1, discovered: 0, updated: 1, errors: 0, requests: 1, skipped: false, status: "ok" };
    } catch {
      return { pages: 0, discovered: 0, updated: 0, errors: 1, requests: 1, skipped: false, status: "ok" };
    }
  });
const writes = () => mocks.updateMany.mock.calls.map((c) => c[0]);
/** The failure statement's bound values: errorAt, kind, failingSince, id. */
const failures = () => mocks.executeRaw.mock.calls.map((c) => c[0].values);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.roster = [];
  mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
    where.provider === "PUBLIC_HANDLE" ? mocks.roster : [],
  );
  mocks.gate.mockResolvedValue({ allowed: true, remaining: 0, retryAfterSec: 0 });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.executeRaw.mockResolvedValue(1);
  engineThatResolves();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("the tick records each attempt", () => {
  it("a resolve `payload` failure with a null feed state records kind payload (acceptance example 2)", async () => {
    scraper.resolve.mockRejectedValue(new BoostedFeedScraperError("payload"));
    mocks.roster = [row("quadhustles")];
    await tick();
    expect(failures()).toEqual([[NOW.toISOString(), "payload", NOW.toISOString(), "quadhustles"]]);
    expect(writes()).toEqual([]);
  });

  it("a scan that read a page records ok", async () => {
    scraper.resolve.mockResolvedValue({ id: "x" });
    mocks.roster = [row("ok")];
    await tick();
    expect(writes()).toEqual([
      {
        where: { id: "ok" },
        data: { syncOkAt: NOW, syncErrorAt: null, syncErrorKind: null, syncFailingSince: null, syncFailCount: 0 },
      },
    ]);
  });

  it("a transient failure records provider; a budget or rate-limit stop records nothing", async () => {
    scraper.resolve.mockRejectedValueOnce(new BoostedFeedScraperError("transient"));
    mocks.roster = [row("t")];
    await tick();
    expect(failures()[0][1]).toBe("provider");

    for (const kind of ["budget", "rate-limit", "config"] as const) {
      mocks.updateMany.mockClear();
      mocks.executeRaw.mockClear();
      scraper.resolve.mockRejectedValueOnce(new BoostedFeedScraperError(kind));
      await tick();
      expect(writes()).toEqual([]);
      expect(failures()).toEqual([]);
    }
  });

  it("a failed health write never stops the tick", async () => {
    mocks.updateMany.mockRejectedValue(new Error("db down"));
    mocks.executeRaw.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    scraper.resolve.mockRejectedValue(new BoostedFeedScraperError("payload"));
    mocks.roster = [row("a"), row("b")];
    const result = await tick();
    expect(result.accounts).toBe(2);
  });
});

describe("repeated-failure back-off", () => {
  it("3 `payload` failures in a row (a dead handle): the tick skips the row until 24 h after syncErrorAt", async () => {
    mocks.roster = [
      row("recent", { syncFailCount: 3, syncErrorAt: hoursAgo(23), syncErrorKind: "payload" }),
      row("expired", { syncFailCount: 3, syncErrorAt: hoursAgo(25), syncErrorKind: "payload" }),
      row("two", { syncFailCount: 2, syncErrorAt: hoursAgo(1), syncErrorKind: "payload" }),
    ];
    scraper.resolve.mockResolvedValue({ id: "x" });
    await tick();
    expect(mocks.refresh.mock.calls.map((c) => c[0].account.id).sort()).toEqual(["expired", "two"]);
    // The skip spends nothing: no hourly gate, no write.
    expect(mocks.gate.mock.calls.map((c) => c[0])).not.toContain("public-handle-feed:recent");
  });

  it("provider failures back off 15 min, doubling, at most 2 h (2026-11-07: @meer.builds was held a day at a time)", async () => {
    const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
    mocks.roster = [
      row("third-10m", { syncFailCount: 3, syncErrorAt: minutesAgo(10), syncErrorKind: "provider" }), // waits 15 m
      row("third-20m", { syncFailCount: 3, syncErrorAt: minutesAgo(20), syncErrorKind: "provider" }), // goes
      row("fourth-25m", { syncFailCount: 4, syncErrorAt: minutesAgo(25), syncErrorKind: "provider" }), // waits 30 m
      row("tenth-110m", { syncFailCount: 10, syncErrorAt: minutesAgo(110), syncErrorKind: "provider" }), // capped 2 h: waits
      row("tenth-130m", { syncFailCount: 10, syncErrorAt: minutesAgo(130), syncErrorKind: "provider" }), // goes
    ];
    scraper.resolve.mockResolvedValue({ id: "x" });
    await tick();
    expect(mocks.refresh.mock.calls.map((c) => c[0].account.id).sort()).toEqual(["tenth-130m", "third-20m"]);
  });

  it("a `payload` failure on a handle that already resolved backs off like a provider hiccup", async () => {
    // @meer.builds Instagram, 2026-11-10: a reels page we could not parse was
    // recorded "payload" 8 times and held a day at a time; the handle is fine.
    const resolved = {
      v: 1, platform: "TIKTOK", campaignId: null, handle: "x", pageId: "p", phase: "history",
      cursor: "c", previousCursor: null, startDate: null, completedAt: null,
      nextSyncAt: hoursAgo(3).toISOString(), retryAfterAt: hoursAgo(3).toISOString(), revision: 3,
    };
    mocks.roster = [
      { ...row("resolved", { syncFailCount: 8, syncErrorAt: hoursAgo(3), syncErrorKind: "payload" }), boostedFeedSyncState: resolved },
      row("dead", { syncFailCount: 8, syncErrorAt: hoursAgo(3), syncErrorKind: "payload" }),
    ];
    scraper.resolve.mockResolvedValue({ id: "x" });
    await tick();
    expect(mocks.refresh.mock.calls.map((c) => c[0].account.id)).toEqual(["resolved"]);
  });

  it("a coach's manual refresh is not held by it", async () => {
    mocks.findFirst.mockResolvedValue(row("recent", { syncFailCount: 5, syncErrorAt: hoursAgo(1) }));
    scraper.resolve.mockResolvedValue({ id: "x" });
    const run = await refreshOnePublicHandleAccount("recent", {
      mode: "manual",
      createScraper: () => scraper as never,
      now: () => NOW,
    });
    expect(run.outcome).toBe("ok");
    expect(writes()[0].data.syncOkAt).toEqual(NOW);
  });
});
