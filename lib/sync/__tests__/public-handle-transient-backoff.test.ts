/**
 * The tracking-only tick's back-off, split by cause (lib/sync/public-handle-refresh.ts):
 *  - provider (transient) failures: 15 min x 2^(n-1), capped at 2 h;
 *  - payload / not-found (a dead or wrong handle): 24 h after the 3rd failure;
 * and the failure cause on the per-account log line.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  roster: [] as Record<string, unknown>[],
  findMany: vi.fn(),
  updateMany: vi.fn(),
  executeRaw: vi.fn(),
  gate: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: mocks.findMany, findFirst: vi.fn(), updateMany: mocks.updateMany },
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
import { runPublicHandleFeedRefresh, transientBackoffMs } from "@/lib/sync/public-handle-refresh";

const NOW = new Date("2026-11-07T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const row = (id: string, over: Record<string, unknown> = {}) => ({
  platform: "INSTAGRAM",
  id,
  userId: `u-${id}`,
  username: id,
  campaignId: null,
  boostedFeedSyncState: null,
  syncErrorAt: null,
  syncErrorKind: null,
  syncFailCount: 0,
  campaign: null,
  ...over,
});
const scraper = { platform: "INSTAGRAM", resolve: vi.fn(), posts: vi.fn() };
const tick = () => runPublicHandleFeedRefresh({ createScraper: () => scraper as never, now: () => NOW });
const ran = () => mocks.refresh.mock.calls.map((c) => c[0].account.id).sort();
const lines = () => (console.info as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.roster = [];
  mocks.findMany.mockImplementation(async ({ where }: { where: { provider?: string } }) =>
    where.provider === "PUBLIC_HANDLE" ? mocks.roster : [],
  );
  mocks.gate.mockResolvedValue({ allowed: true, remaining: 0, retryAfterSec: 0 });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.executeRaw.mockResolvedValue(1);
  mocks.refresh.mockImplementation(async ({ scraper: s, account }) => {
    try {
      await s.resolve(account.username);
      return { pages: 1, discovered: 0, updated: 1, errors: 0, requests: 1, skipped: false, status: "ok" };
    } catch {
      return { pages: 0, discovered: 0, updated: 0, errors: 1, requests: 1, skipped: false, status: "ok" };
    }
  });
  scraper.resolve.mockResolvedValue("id");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("provider failures back off 15 min x 2^(n-1), capped at 2 h", () => {
  it("the formula", () => {
    expect([1, 2, 3, 4, 5, 9, 50].map((n) => transientBackoffMs(n) / 60_000)).toEqual([15, 30, 60, 120, 120, 120, 120]);
  });

  it("the tick skips a provider-failing row only until its own back-off passes", async () => {
    mocks.roster = [
      row("one-recent", { syncErrorKind: "provider", syncFailCount: 1, syncErrorAt: minutesAgo(10) }),
      row("one-due", { syncErrorKind: "provider", syncFailCount: 1, syncErrorAt: minutesAgo(20) }),
      row("three-recent", { syncErrorKind: "provider", syncFailCount: 3, syncErrorAt: minutesAgo(50) }),
      row("three-due", { syncErrorKind: "provider", syncFailCount: 3, syncErrorAt: minutesAgo(70) }),
      row("six-recent", { syncErrorKind: "provider", syncFailCount: 6, syncErrorAt: minutesAgo(119) }),
      row("six-due", { syncErrorKind: "provider", syncFailCount: 6, syncErrorAt: minutesAgo(121) }),
    ];
    await tick();
    expect(ran()).toEqual(["one-due", "six-due", "three-due"]);
  });

  it("a row with 50 provider failures is retried within 2 h, not 24 h", async () => {
    mocks.roster = [row("stuck", { syncErrorKind: "provider", syncFailCount: 50, syncErrorAt: minutesAgo(130) })];
    await tick();
    expect(ran()).toEqual(["stuck"]);
  });
});

describe("a dead or wrong handle keeps the 24 h three-strikes rule", () => {
  it("payload: skipped for 24 h after the 3rd failure, not after the 2nd", async () => {
    mocks.roster = [
      row("p3-recent", { syncErrorKind: "payload", syncFailCount: 3, syncErrorAt: minutesAgo(23 * 60) }),
      row("p3-due", { syncErrorKind: "payload", syncFailCount: 3, syncErrorAt: minutesAgo(25 * 60) }),
      row("p2", { syncErrorKind: "payload", syncFailCount: 2, syncErrorAt: minutesAgo(60) }),
    ];
    await tick();
    expect(ran()).toEqual(["p2", "p3-due"]);
  });

  it("not-found and unknown kinds keep the 24 h rule too", async () => {
    mocks.roster = [
      row("nf", { syncErrorKind: "not-found", syncFailCount: 4, syncErrorAt: minutesAgo(5 * 60) }),
      row("unk", { syncErrorKind: "unknown", syncFailCount: 4, syncErrorAt: minutesAgo(5 * 60) }),
    ];
    await tick();
    expect(ran()).toEqual([]);
  });
});

describe("the log line names the cause", () => {
  it("a transient scraper error prints cause=<token> on the outcome line", async () => {
    scraper.resolve.mockRejectedValueOnce(new BoostedFeedScraperError("transient", 60_000, "http-503"));
    mocks.roster = [row("a")];
    await tick();
    const line = lines().find((l) => l.includes("account=a"))!;
    expect(line).toContain("outcome=error:transient");
    expect(line).toContain("cause=http-503");
  });

  it("an unexpected non-scraper error (a TypeError inside a parser) is named too", async () => {
    scraper.resolve.mockRejectedValueOnce(new TypeError("x is undefined"));
    mocks.roster = [row("b")];
    await tick();
    const line = lines().find((l) => l.includes("account=b"))!;
    expect(line).toContain("outcome=error:transient");
    expect(line).toContain("cause=unexpected:TypeError");
    expect(line).not.toContain("undefined");
  });

  it("a success carries no cause", async () => {
    mocks.roster = [row("c")];
    await tick();
    expect(lines().find((l) => l.includes("account=c"))!).not.toContain("cause=");
  });
});
