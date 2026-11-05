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
  claim: vi.fn(),
  release: vi.fn(),
  enqueue: vi.fn(),
  match: vi.fn(),
  link: vi.fn(),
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
vi.mock("@/lib/sync/first-feed-drain", () => ({ claimFirstFeedDrain: mocks.claim, releaseFirstFeedDrain: mocks.release }));
vi.mock("@/lib/queue", () => ({
  enqueuePublicHandleFirstScrape: mocks.enqueue,
  matchQueue: { add: mocks.match },
  matchJobId: (u: string) => `match-${u}`,
}));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: mocks.link }));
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
const loginRow = { id: "acc-2", userId: "brent", provider: "POST_FOR_ME", platform: "TIKTOK", username: "brentwrld", campaignId: "invo", boostedFeedSyncState: null };
const fullLogin = { ...loginRow, accessToken: "ciphertext", disconnectedAt: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.claim.mockResolvedValue(true);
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
  it("never synced (no post): the per-account feed sync a new connect gets, under the shared first-drain claim", async () => {
    mocks.findFirst.mockResolvedValueOnce(loginRow).mockResolvedValueOnce(fullLogin);
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("synced-login");
    expect(mocks.claim).toHaveBeenCalledWith("acc-2");
    // Posts were written: the claim is kept, so a racing reconcile skips.
    expect(mocks.release).not.toHaveBeenCalled();
    // The full row is read only as a LOGIN row.
    expect(mocks.findFirst.mock.calls[1][0].where).toEqual({ id: "acc-2", disconnectedAt: null, accessToken: { not: "" } });
    expect(mocks.sync).toHaveBeenCalledWith(fullLogin, {});
    expect(mocks.followers).toHaveBeenCalledWith(fullLogin, { tier: "bulk" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    // The reconcile's follow-up: scheduled-post links, then the match job.
    expect(mocks.link).toHaveBeenCalledWith("brent");
    expect(mocks.match).toHaveBeenCalledWith("match-after-oauth", { userId: "brent" }, { jobId: "match-brent" });
    expect(mocks.sync.mock.invocationCallOrder[0]).toBeLessThan(mocks.match.mock.invocationCallOrder[0]);
  });

  it("an empty drain frees the claim (the next reconcile may drain) and queues no match", async () => {
    mocks.findFirst.mockResolvedValueOnce(loginRow).mockResolvedValueOnce(fullLogin);
    mocks.sync.mockResolvedValue({ synced: 0, errors: 0 });
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("synced-login");
    expect(mocks.release).toHaveBeenCalledWith("acc-2");
    expect(mocks.match).not.toHaveBeenCalled();
  });

  it("a drain that throws frees the claim too", async () => {
    mocks.findFirst.mockResolvedValueOnce(loginRow).mockResolvedValueOnce(fullLogin);
    mocks.sync.mockRejectedValue(new Error("PFM 500"));
    await expect(runFirstSyncOnAttach("acc-2", "student-attach")).rejects.toThrow("PFM 500");
    expect(mocks.release).toHaveBeenCalledWith("acc-2");
  });

  it("a failed link or match enqueue never fails the first sync", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.findFirst.mockResolvedValueOnce(loginRow).mockResolvedValueOnce(fullLogin);
    mocks.link.mockRejectedValue(new Error("db"));
    mocks.match.mockRejectedValue(new Error("redis"));
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("synced-login");
    expect(mocks.match).toHaveBeenCalled();
  });

  it("already has posts: no re-sync", async () => {
    mocks.findFirst.mockResolvedValue(loginRow);
    mocks.postFindFirst.mockResolvedValue({ id: "pp" });
    expect(await runFirstSyncOnAttach("acc-2", "student-attach")).toBe("has-posts");
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("the first drain is already claimed (a reconcile, a second attach, or Redis down): no second drain", async () => {
    mocks.findFirst.mockResolvedValue(loginRow);
    mocks.claim.mockResolvedValue(false);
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
