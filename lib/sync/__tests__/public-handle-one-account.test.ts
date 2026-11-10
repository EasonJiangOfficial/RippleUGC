/**
 * refreshOnePublicHandleAccount: the tick's per-account step for ONE
 * tracking-only account (the first scrape after an add, a coach's refresh),
 * and the one log line per account that the tick and the one-account run
 * both write (owner 2026-11-05: a failure must say which account and why).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findMany: vi.fn(),
  settings: vi.fn(),
  gate: vi.fn(),
  refresh: vi.fn(),
  followers: vi.fn(),
  match: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findFirst: mocks.findFirst, findMany: mocks.findMany }, $transaction: vi.fn() },
}));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.settings }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.gate }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: mocks.followers }));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => mocks.match(...a) },
  matchJobId: (u: string) => `match-user-${u}-bucket`,
}));
vi.mock("@/lib/sync/boosted-feed-refresh", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/boosted-feed-refresh")>()),
  refreshBoostedFeedAccount: mocks.refresh,
}));

import { BoostedFeedScraperError } from "@/lib/scrape/boosted-public-feed";
import {
  PUBLIC_HANDLE_FEED_WHERE,
  refreshOnePublicHandleAccount,
  runPublicHandleFeedRefresh,
} from "@/lib/sync/public-handle-refresh";

const NOW = new Date("2026-11-05T05:40:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  platform: "INSTAGRAM",
  id: "acc-brent",
  userId: "brent",
  username: "brentworld_",
  campaignId: "invo",
  boostedFeedSyncState: null,
  campaign: { viewFreezeDays: null },
  ...over,
});
const scanned = (r: ReturnType<typeof row>, over: Record<string, unknown> = {}) => ({
  ...r,
  boostedFeedSyncState: {
    v: 1, platform: r.platform, campaignId: r.campaignId, handle: r.username, pageId: "p",
    phase: "refresh", cursor: null, previousCursor: null, startDate: null,
    completedAt: "2026-11-01T00:00:00Z", nextSyncAt: "2026-11-06T06:00:00Z", revision: 2, ...over,
  },
});
const ok = (over = {}) => ({ pages: 1, discovered: 48, updated: 0, errors: 0, requests: 2, skipped: false, status: "ok", ...over });
const scraper = (resolve = vi.fn(async () => "id"), posts = vi.fn()) =>
  vi.fn((platform: string) => ({ platform, resolve, posts }));
const run = (mode?: "first-scrape" | "manual", createScraper = scraper()) =>
  refreshOnePublicHandleAccount("acc-brent", { mode, createScraper: createScraper as never, now: () => NOW });
const lines = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((c: unknown[]) => String(c[0]));

let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.findFirst.mockResolvedValue(row());
  mocks.findMany.mockResolvedValue([]);
  mocks.settings.mockResolvedValue({ viewFreezeDays: 14, autoRefreshHour: 6, refreshOrchestratorHour: null, autoRefreshEnabled: true });
  mocks.gate.mockResolvedValue({ allowed: true, remaining: 0, retryAfterSec: 0 });
  mocks.refresh.mockResolvedValue(ok());
  mocks.followers.mockResolvedValue(900);
  mocks.match.mockResolvedValue(undefined);
});

describe("first scrape", () => {
  it("reads the account through the tick's own eligibility filter", async () => {
    await run();
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "acc-brent", ...PUBLIC_HANDLE_FEED_WHERE });
  });

  it("a never-scanned account is read now, under the tick's hourly gate key, fail closed", async () => {
    const result = await run();
    expect(mocks.gate).toHaveBeenCalledWith("public-handle-feed:acc-brent", { maxRequests: 1, windowSec: 3600, failClosed: true });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.refresh.mock.calls[0][0]).not.toHaveProperty("force");
    expect(result).toEqual({ outcome: "ok", discovered: 48, updated: 0 });
    // First scan: one follower read, at the bulk tier (the tick's rule).
    expect(mocks.followers).toHaveBeenCalledWith({ id: "acc-brent", platform: "INSTAGRAM", username: "brentworld_" }, { tier: "bulk" });
  });

  it("an account already scanned for its deal + handle is left to the tick", async () => {
    mocks.findFirst.mockResolvedValue(scanned(row()));
    expect((await run()).outcome).toBe("already-scraped");
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("an account re-pointed to another deal counts as never scanned", async () => {
    mocks.findFirst.mockResolvedValue(scanned(row(), { campaignId: "old-deal" }));
    expect((await run()).outcome).toBe("ok");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("an ineligible or removed account (no row through the filter) is never read", async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect((await run()).outcome).toBe("not-eligible");
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(lines(info)).toContain("[public-handle-feed] source=first-scrape account=acc-brent outcome=not-eligible");
  });

  it("a handle the student also holds through a live login row is skipped", async () => {
    mocks.findMany.mockResolvedValue([{ userId: "brent", platform: "INSTAGRAM", username: "@BrentWorld_" }]);
    expect((await run()).outcome).toBe("held-by-login");
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("the hourly gate refused (the tick got there first, or Redis is down): no paid call", async () => {
    mocks.gate.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    expect((await run()).outcome).toBe("rate-gated");
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(lines(info)).toContain(
      "[public-handle-feed] source=first-scrape account=acc-brent platform=INSTAGRAM handle=@brentworld_ outcome=rate-gated",
    );
  });

  it("the scraper is the tracking-only one the caller supplies (its budget tiers apply)", async () => {
    const make = scraper();
    await run("first-scrape", make);
    expect(make).toHaveBeenCalledWith("INSTAGRAM");
    // The engine gets a wrapper over the same scraper, not a different one.
    const passed = mocks.refresh.mock.calls[0][0].scraper;
    expect(passed.platform).toBe("INSTAGRAM");
  });
});

describe("manual (a coach's refresh)", () => {
  it("reads an already-scanned account past its cadence, never past the hourly gate", async () => {
    mocks.findFirst.mockResolvedValue(scanned(row()));
    const result = await run("manual");
    expect(mocks.refresh.mock.calls[0][0].force).toBe(true);
    expect(mocks.gate).toHaveBeenCalledWith("public-handle-feed:acc-brent", expect.objectContaining({ failClosed: true }));
    expect(result.outcome).toBe("ok");
    // The caller does its own follower read.
    expect(mocks.followers).not.toHaveBeenCalled();
  });
});

describe("a provider back-off never burns the hourly gate", () => {
  const later = new Date(NOW.getTime() + 30 * 60_000).toISOString();

  it("manual: a row inside its back-off is not read, and the gate is not claimed", async () => {
    mocks.findFirst.mockResolvedValue(scanned(row(), { retryAfterAt: later }));
    expect((await run("manual")).outcome).toBe("backing-off");
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(lines(info)).toContain(
      "[public-handle-feed] source=manual account=acc-brent platform=INSTAGRAM handle=@brentworld_ outcome=backing-off",
    );
  });

  it("a passed back-off, or one on another deal's checkpoint, is read", async () => {
    const earlier = new Date(NOW.getTime() - 60_000).toISOString();
    mocks.findFirst.mockResolvedValue(scanned(row(), { retryAfterAt: earlier }));
    expect((await run("manual")).outcome).toBe("ok");
    mocks.findFirst.mockResolvedValue(scanned(row(), { retryAfterAt: later, campaignId: "old-deal" }));
    expect((await run("manual")).outcome).toBe("ok");
    expect(mocks.gate).toHaveBeenCalledTimes(2);
  });
});

describe("the tick logs every due row it does not read", () => {
  const tickWith = async (rows: ReturnType<typeof row>[]) => {
    mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
      where.provider === "PUBLIC_HANDLE" ? rows : [],
    );
    return runPublicHandleFeedRefresh({ createScraper: scraper() as never, now: () => NOW });
  };

  it("rate-gated", async () => {
    mocks.gate.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    await tickWith([row({ id: "a1" })]);
    expect(lines(info)).toEqual([
      "[public-handle-feed] source=tick account=a1 platform=INSTAGRAM handle=@brentworld_ outcome=rate-gated",
    ]);
  });

  it("platform-stopped, with the stop's reason", async () => {
    mocks.refresh.mockResolvedValueOnce(ok({ pages: 0, discovered: 0, errors: 1, status: "budget" }));
    await tickWith([row({ id: "a1" }), row({ id: "a2", username: "brent_builds_" })]);
    expect(lines(info)[1]).toBe(
      "[public-handle-feed] source=tick account=a2 platform=INSTAGRAM handle=@brent_builds_ outcome=platform-stopped reason=budget",
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("over-cap: past the 50-account cap, each remaining row gets its line and no read", async () => {
    const rows = Array.from({ length: 52 }, (_, i) => row({ id: `r${String(i).padStart(2, "0")}`, username: `h${i}` }));
    await tickWith(rows);
    expect(mocks.refresh).toHaveBeenCalledTimes(50);
    expect(lines(info).filter((l: string) => l.includes("outcome=over-cap"))).toEqual([
      "[public-handle-feed] source=tick account=r50 platform=INSTAGRAM handle=@h50 outcome=over-cap",
      "[public-handle-feed] source=tick account=r51 platform=INSTAGRAM handle=@h51 outcome=over-cap",
    ]);
    expect(lines(info)).toHaveLength(52);
  });
});

describe("outcomes, one line per account", () => {
  const failingWith = (stage: "resolve" | "posts", err: Error) => {
    const resolve = vi.fn(async () => (stage === "resolve" ? Promise.reject(err) : "id"));
    const posts = vi.fn(async () => Promise.reject(err));
    mocks.refresh.mockImplementation(async ({ scraper: s }: { scraper: { resolve: (h: string) => Promise<string>; posts: (...a: unknown[]) => Promise<unknown> } }) => {
      try {
        await s.resolve("brentworld_");
        await s.posts("id", null);
      } catch (e) {
        const status = e instanceof BoostedFeedScraperError && ["rate-limit", "config", "budget"].includes(e.kind) ? e.kind : "ok";
        return ok({ pages: 0, discovered: 0, errors: 1, status });
      }
      return ok();
    });
    return scraper(resolve, posts);
  };

  it.each([
    ["resolve", new BoostedFeedScraperError("payload"), "not-found"],
    ["posts", new BoostedFeedScraperError("payload"), "error:payload"],
    ["posts", new BoostedFeedScraperError("rate-limit"), "rate-limited"],
    ["resolve", new BoostedFeedScraperError("budget"), "budget"],
    ["posts", new BoostedFeedScraperError("config"), "config"],
    ["posts", new BoostedFeedScraperError("transient"), "error:transient"],
    ["posts", new Error("socket hang up"), "error:transient", " reason=posts:Error"],
    // The cause of a provider failure is on the line (2026-11-07: a stuck handle showed only "provider").
    ["posts", new BoostedFeedScraperError("transient", 60_000, "http-402"), "error:transient", " reason=posts:http-402"],
  ] as const)("%s throws %s -> %s", async (stage, err, outcome, reason?: string) => {
    const make = failingWith(stage, err);
    expect((await run("first-scrape", make)).outcome).toBe(outcome);
    expect(lines(info)).toContain(
      `[public-handle-feed] source=first-scrape account=acc-brent platform=INSTAGRAM handle=@brentworld_ outcome=${outcome}${reason ?? ""} pages=0 discovered=0 updated=0`,
    );
    expect(mocks.followers).not.toHaveBeenCalled();
  });

  it("an engine error with no scraper error is a persistence error", async () => {
    mocks.refresh.mockResolvedValue(ok({ pages: 0, discovered: 0, errors: 1 }));
    expect((await run()).outcome).toBe("error:persistence");
  });

  it("the tick writes the same line for every account it reads, and names the held ones", async () => {
    mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
      where.provider === "PUBLIC_HANDLE"
        ? [row({ id: "a1", username: "quadrihustles", platform: "TIKTOK" }), row({ id: "a2", username: "brent_builds_", userId: "s2" })]
        : [{ userId: "s2", platform: "INSTAGRAM", username: "brent_builds_" }],
    );
    await runPublicHandleFeedRefresh({ createScraper: scraper() as never, now: () => NOW });
    expect(lines(info)).toEqual([
      "[public-handle-feed] source=tick account=a1 platform=TIKTOK handle=@quadrihustles outcome=ok pages=1 discovered=48 updated=0",
      "[public-handle-feed] source=tick account=a2 platform=INSTAGRAM handle=@brent_builds_ outcome=held-by-login",
    ]);
    // No token or other column ever reaches a log line.
    for (const l of lines(info)) expect(l).not.toMatch(/token|userId|brent\b/i);
  });
});

describe("imported posts are grouped across platforms (owner 2026-11-05: \"Why aren't these videos grouping?\")", () => {
  const tickWith = async (rows: ReturnType<typeof row>[]) => {
    mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
      where.provider === "PUBLIC_HANDLE" ? rows : [],
    );
    return runPublicHandleFeedRefresh({ createScraper: scraper() as never, now: () => NOW });
  };

  it("a tick that imports posts for two accounts of one user queues ONE match job, the reconcile's", async () => {
    await tickWith([
      row({ id: "ig", userId: "brent", platform: "INSTAGRAM", username: "brentworld_" }),
      row({ id: "tt", userId: "brent", platform: "TIKTOK", username: "brentwrld" }),
      row({ id: "other", userId: "maya", platform: "TIKTOK", username: "maya" }),
    ]);
    expect(mocks.match.mock.calls).toEqual([
      ["match-after-oauth", { userId: "brent" }, { jobId: "match-user-brent-bucket" }],
      ["match-after-oauth", { userId: "maya" }, { jobId: "match-user-maya-bucket" }],
    ]);
    // After every account was read.
    expect(mocks.refresh.mock.invocationCallOrder.at(-1)!).toBeLessThan(mocks.match.mock.invocationCallOrder[0]);
  });

  it("nothing new imported: no match job", async () => {
    mocks.refresh.mockResolvedValue(ok({ discovered: 0, updated: 5 }));
    await tickWith([row({ id: "ig" }), row({ id: "tt", platform: "TIKTOK" })]);
    expect(mocks.match).not.toHaveBeenCalled();
  });

  it("a queue error never fails the tick", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.match.mockRejectedValue(new Error("Connection is closed."));
    await expect(tickWith([row({ id: "ig" })])).resolves.toMatchObject({ accounts: 1, discovered: 48 });
    expect(String(error.mock.calls[0][0])).toContain("match enqueue failed");
  });

  it("the first scrape and a manual refresh queue the user's match job when they import posts", async () => {
    await run("first-scrape");
    mocks.findFirst.mockResolvedValue(scanned(row()));
    await run("manual");
    expect(mocks.match.mock.calls).toEqual([
      ["match-after-oauth", { userId: "brent" }, { jobId: "match-user-brent-bucket" }],
      ["match-after-oauth", { userId: "brent" }, { jobId: "match-user-brent-bucket" }],
    ]);
  });

  it("a one-account run that imports nothing, or is gated, queues nothing", async () => {
    mocks.refresh.mockResolvedValue(ok({ discovered: 0 }));
    await run("first-scrape");
    mocks.gate.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    await run("first-scrape");
    expect(mocks.match).not.toHaveBeenCalled();
  });
});
