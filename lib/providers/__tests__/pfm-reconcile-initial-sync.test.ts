/**
 * Tests for the post-reconcile feed-sync scheduling in reconcilePfmAccounts —
 * specifically the initial-sync guarantee for accounts with no synced history.
 *
 * Bug history (the "YouTube shows 0 posts" report): the PFM webhook fires
 * seconds after a connect, BEFORE PFM has ingested the account's feed. That
 * first (empty) sync consumed the only 30-minute throttle slot, so the
 * connect-callback reconcile and every post-connect page-mount reconcile
 * were skipped — and platforms without another refresh surface stayed frozen
 * at zero PlatformPost rows indefinitely.
 *
 * These tests pin:
 *   - An account with ZERO synced posts is synced on every reconcile,
 *     bypassing (and not consuming) the throttle, under ONE shared first-drain
 *     claim (lib/sync/first-feed-drain.ts) that the first read after an attach
 *     takes too: whichever claims second skips, and a drain that wrote
 *     nothing frees the claim so the next reconcile still drains.
 *   - An account WITH history still honors the 30-minute throttle.
 *   - A sync failure is contained: other accounts still sync and the match
 *     job is still enqueued (the connect flow never breaks).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockPlatformPostFindFirst = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockSyncPosts = vi.fn();
const mockSyncFollowerCount = vi.fn();
const mockMatchQueueAdd = vi.fn();
const mockClaimDrain = vi.fn();
const mockReleaseDrain = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
      update: vi.fn(),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
    },
    platformPost: {
      findFirst: (...a: unknown[]) => mockPlatformPostFindFirst(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));

// Capture after() callbacks so the post-response sync path can be driven
// deterministically inside the test.
const afterCallbacks: Array<() => Promise<void>> = [];
vi.mock("next/server", () => ({
  after: (cb: () => Promise<void>) => {
    afterCallbacks.push(cb);
  },
}));

vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => mockMatchQueueAdd(...a) },
  matchJobId: (u: string) => `match:${u}`,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: (...a: unknown[]) => mockSyncPosts(...a) },
}));
vi.mock("@/lib/sync/first-feed-drain", () => ({
  claimFirstFeedDrain: (...a: unknown[]) => mockClaimDrain(...a),
  releaseFirstFeedDrain: (...a: unknown[]) => mockReleaseDrain(...a),
}));
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (...a: unknown[]) => mockSyncFollowerCount(...a),
}));

import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";

const pfmYouTube = {
  id: "sa_yt",
  platform: "youtube",
  username: "yt_user",
  user_id: "yt-456",
};
const pfmTikTok = {
  id: "sa_tt",
  platform: "tiktok",
  username: "tt_user",
  user_id: "tt-123",
};

async function runReconcileAndFlushAfter() {
  const result = await reconcilePfmAccounts({
    userId: "u1",
    attachCampaignId: null,
    connectedPlatform: null,
  });
  for (const cb of afterCallbacks) {
    await cb();
  }
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks.length = 0;
  process.env.POST_FOR_ME_API_KEY = "test-key";
  mockFindUnique.mockResolvedValue(null);
  mockFindFirst.mockResolvedValue(null);
  mockUpdateMany.mockResolvedValue({ count: 0 });
  mockUpsert.mockImplementation(
    async (args: { create: { platform: string; username: string } }) => ({
      id: `row-${args.create.platform}`,
      platform: args.create.platform,
      username: args.create.username,
    }),
  );
  mockPlatformPostFindFirst.mockResolvedValue(null);
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockSyncPosts.mockResolvedValue({ synced: 0, errors: 0 });
  mockSyncFollowerCount.mockResolvedValue(null);
  mockMatchQueueAdd.mockResolvedValue(undefined);
  mockClaimDrain.mockResolvedValue(true);
  mockReleaseDrain.mockResolvedValue(undefined);
});

describe("reconcilePfmAccounts — sync health", () => {
  // 2026-11-05: the reconcile's feed sync calls the provider directly (not
  // through syncPostsForAccount), so it records its own outcome, once.
  it("a reconnect's feed sync records the account's sync outcome", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    await runReconcileAndFlushAfter();
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    const healthWrites = mockUpdateMany.mock.calls.filter(
      ([arg]) => (arg as { data?: { syncOkAt?: unknown } }).data?.syncOkAt instanceof Date,
    );
    expect(healthWrites).toEqual([
      [expect.objectContaining({ where: { id: "row-YOUTUBE" }, data: expect.objectContaining({ syncFailCount: 0 }) })],
    ]);
  });
});

describe("reconcilePfmAccounts — zero-history initial sync", () => {
  it("syncs a zero-history account even when the throttle is exhausted", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    mockPlatformPostFindFirst.mockResolvedValue(null); // no synced posts yet
    mockCheckRateLimit.mockResolvedValue({ allowed: false }); // slot consumed

    await runReconcileAndFlushAfter();

    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    // The throttle is not even consulted (or consumed) for empty accounts.
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });

  it("honors the throttle for an account that already has history", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    mockCheckRateLimit.mockResolvedValue({ allowed: false });

    await runReconcileAndFlushAfter();

    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
    expect(mockSyncPosts).not.toHaveBeenCalled();
    // The match job still runs after a throttled sync pass.
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("syncs a history-bearing account when the throttle allows", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    mockCheckRateLimit.mockResolvedValue({ allowed: true });

    await runReconcileAndFlushAfter();

    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });

  it("one account's sync failure does not stop the others or the match job", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube, pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue(null);
    mockSyncPosts
      .mockRejectedValueOnce(new Error("PFM feed 500"))
      .mockResolvedValueOnce({ synced: 3, errors: 0 });

    await expect(runReconcileAndFlushAfter()).resolves.toBeDefined();

    expect(mockSyncPosts).toHaveBeenCalledTimes(2);
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("reconcile itself never rejects when the after() sync path fails wholesale", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    mockPlatformPostFindFirst.mockRejectedValue(new Error("db down"));

    await expect(runReconcileAndFlushAfter()).resolves.toBeDefined();
    // The failure is contained per-account; the match enqueue still runs.
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });
});

describe("reconcilePfmAccounts — the shared first-drain claim", () => {
  it("a zero-history drain claims first-feed-drain for the account", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    mockSyncPosts.mockResolvedValue({ synced: 5, errors: 0 });
    await runReconcileAndFlushAfter();
    expect(mockClaimDrain).toHaveBeenCalledWith("row-YOUTUBE");
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    // Posts written: the claim is kept, so an attach's first read skips.
    expect(mockReleaseDrain).not.toHaveBeenCalled();
  });

  it("already claimed (an attach's first read, or Redis down): the reconcile does not drain again", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube] } });
    mockClaimDrain.mockResolvedValue(false);
    await runReconcileAndFlushAfter();
    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("an empty or failed drain frees the claim, so the next reconcile still drains", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube, pfmTikTok] } });
    mockSyncPosts.mockResolvedValueOnce({ synced: 0, errors: 0 }).mockRejectedValueOnce(new Error("PFM 500"));
    await runReconcileAndFlushAfter();
    expect(mockReleaseDrain.mock.calls.map((c) => c[0]).sort()).toEqual(["row-TIKTOK", "row-YOUTUBE"]);
  });

  it("a history-bearing account never touches the first-drain claim", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    await runReconcileAndFlushAfter();
    expect(mockClaimDrain).not.toHaveBeenCalled();
    expect(mockReleaseDrain).not.toHaveBeenCalled();
  });
});

describe("reconcilePfmAccounts — follower-count refresh (Audience tile)", () => {
  it("refreshes followersCount at the bulk tier after each account's feed sync", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue(null); // initial connect

    await runReconcileAndFlushAfter();

    expect(mockSyncFollowerCount).toHaveBeenCalledTimes(1);
    expect(mockSyncFollowerCount).toHaveBeenCalledWith(
      expect.objectContaining({ id: "row-TIKTOK" }),
      { tier: "bulk" },
    );
  });

  it("does NOT refresh followers for a throttled history-bearing account (spend rides the same 30-min gate)", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    mockCheckRateLimit.mockResolvedValue({ allowed: false });

    await runReconcileAndFlushAfter();

    expect(mockSyncFollowerCount).not.toHaveBeenCalled();
  });

  it("a feed-sync failure skips that account's follower refresh but not the other account's", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [pfmYouTube, pfmTikTok] } });
    mockPlatformPostFindFirst.mockResolvedValue(null);
    mockSyncPosts
      .mockRejectedValueOnce(new Error("PFM feed 500"))
      .mockResolvedValueOnce({ synced: 3, errors: 0 });

    await runReconcileAndFlushAfter();

    expect(mockSyncFollowerCount).toHaveBeenCalledTimes(1);
  });
});
