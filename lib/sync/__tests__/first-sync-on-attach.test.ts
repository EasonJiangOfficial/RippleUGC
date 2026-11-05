/**
 * The first read of an account just added or put on a deal (owner 2026-11-05:
 * "If users attach new accounts ... and it's not already scraped, then you
 * need to scrape it"). Fires once for a never-read account, never for one that
 * already has data, and never breaks the route that called it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  postFindFirst: vi.fn(),
  gate: vi.fn(),
  enqueue: vi.fn(),
  sync: vi.fn(),
  fresh: vi.fn(),
  followers: vi.fn(),
  after: vi.fn(),
}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findFirst: mocks.findFirst },
    platformPost: { findFirst: mocks.postFindFirst },
  },
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.gate }));
vi.mock("@/lib/queue", () => ({ enqueuePublicHandleFirstScrape: mocks.enqueue }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: mocks.sync }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: mocks.fresh }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: mocks.followers }));

import { kickFirstSyncOnAttach, runFirstSyncOnAttach } from "@/lib/sync/first-sync-on-attach";

const handleRow = (over: Record<string, unknown> = {}) => ({
  id: "acc-1",
  provider: "PUBLIC_HANDLE",
  platform: "INSTAGRAM",
  username: "brentworld_",
  campaignId: "invo",
  boostedFeedSyncState: null,
  ...over,
});
const loginRow = { id: "acc-2", provider: "POST_FOR_ME", platform: "TIKTOK", username: "brentwrld", campaignId: "invo", boostedFeedSyncState: null };
const fullLogin = { ...loginRow, accessToken: "ciphertext", disconnectedAt: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.gate.mockResolvedValue({ allowed: true, remaining: 0, retryAfterSec: 0 });
  mocks.postFindFirst.mockResolvedValue(null);
  mocks.fresh.mockImplementation(async (a: unknown) => a);
  mocks.sync.mockResolvedValue({ synced: 12, errors: 0 });
  mocks.enqueue.mockResolvedValue(undefined);
});

describe("tracking-only", () => {
  it("never scanned: queues ONE first scrape", async () => {
    mocks.findFirst.mockResolvedValue(handleRow());
    expect(await runFirstSyncOnAttach("acc-1", "coach-add")).toBe("queued-first-scrape");
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue).toHaveBeenCalledWith("acc-1");
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("already scanned for this deal + handle: queues nothing", async () => {
    mocks.findFirst.mockResolvedValue(
      handleRow({ boostedFeedSyncState: { campaignId: "invo", handle: "brentworld_", platform: "INSTAGRAM" } }),
    );
    expect(await runFirstSyncOnAttach("acc-1", "coach-add")).toBe("already-scraped");
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ["another deal", { campaignId: "old" }],
    ["another handle", { handle: "brent_old" }],
    ["another platform", { platform: "TIKTOK" }],
  ])("scanned for %s: the engine restarts, so it is queued", async (_l, over) => {
    mocks.findFirst.mockResolvedValue(
      handleRow({ boostedFeedSyncState: { campaignId: "invo", handle: "brentworld_", platform: "INSTAGRAM", ...over } }),
    );
    expect(await runFirstSyncOnAttach("acc-1", "coach-assign")).toBe("queued-first-scrape");
  });

  it("a disconnected or deleted account is not read", async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect(await runFirstSyncOnAttach("acc-1", "coach-add")).toBe("gone");
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "acc-1", disconnectedAt: null });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});

describe("login", () => {
  it("never synced (no post): the per-account feed sync a new connect gets, once per 30 min, fail closed", async () => {
    mocks.findFirst.mockResolvedValueOnce(loginRow).mockResolvedValueOnce(fullLogin);
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("synced-login");
    expect(mocks.gate).toHaveBeenCalledWith("first-login-sync:acc-2", { maxRequests: 1, windowSec: 1800, failClosed: true });
    // The full row is read only as a LOGIN row.
    expect(mocks.findFirst.mock.calls[1][0].where).toEqual({ id: "acc-2", disconnectedAt: null, accessToken: { not: "" } });
    expect(mocks.sync).toHaveBeenCalledWith(fullLogin, {});
    expect(mocks.followers).toHaveBeenCalledWith(fullLogin, { tier: "bulk" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("already has posts: no re-sync", async () => {
    mocks.findFirst.mockResolvedValue(loginRow);
    mocks.postFindFirst.mockResolvedValue({ id: "pp" });
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("has-posts");
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("a second attach inside the window (or Redis down) does not sync again", async () => {
    mocks.findFirst.mockResolvedValue(loginRow);
    mocks.gate.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 60 });
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("rate-gated");
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});

describe("kickFirstSyncOnAttach never breaks the caller", () => {
  it("runs after the response", async () => {
    let task: (() => Promise<void>) | undefined;
    mocks.after.mockImplementation((t: () => Promise<void>) => { task = t; });
    mocks.findFirst.mockResolvedValue(handleRow());
    kickFirstSyncOnAttach("acc-1", "coach-add");
    expect(mocks.enqueue).not.toHaveBeenCalled();
    await task!();
    expect(mocks.enqueue).toHaveBeenCalledWith("acc-1");
  });

  it("a queue outage is logged and dropped (the tick picks the account up)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let task: (() => Promise<void>) | undefined;
    mocks.after.mockImplementation((t: () => Promise<void>) => { task = t; });
    mocks.findFirst.mockResolvedValue(handleRow());
    mocks.enqueue.mockRejectedValue(new Error("Connection is closed."));
    kickFirstSyncOnAttach("acc-1", "coach-add");
    await expect(task!()).resolves.toBeUndefined();
    expect(String(error.mock.calls[0][0])).toContain("account=acc-1 failed");
  });

  it("no request scope: logged, not thrown", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.after.mockImplementation(() => { throw new Error("`after` was called outside a request scope"); });
    expect(() => kickFirstSyncOnAttach("acc-1", "coach-add")).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });
});
