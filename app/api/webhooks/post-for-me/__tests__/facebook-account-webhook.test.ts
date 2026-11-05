/**
 * PFM webhook — Facebook account lifecycle events.
 *
 * The webhook's PLATFORM_SLUG_TO_ENUM map gained a `facebook` entry for the
 * Phase-1 Facebook-via-PFM integration. These tests lock the contract:
 *
 *   - `social.account.created` with platform "facebook" binds a
 *     ConnectedAccount row with platform FACEBOOK + provider POST_FOR_ME
 *     (instant binding, no /accounts poll needed).
 *   - A `disconnected` status event marks the existing FACEBOOK row
 *     disconnected and never (re)creates one.
 *   - An unknown slug is acked-and-skipped (not crashed, not bound).
 *   - The shared-secret guard still rejects unauthenticated calls (401).
 *
 * Heavy collaborators (prisma / queue / provider sync / rate-limit) are
 * mocked; `after` from next/server is stubbed to run callbacks inline so the
 * background feed-sync path is exercised without a request scope.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockUserFindUnique = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountFindFirst = vi.fn();
const mockPlatformPostFindFirst = vi.fn();
const mockConsumePfmPendingAttach = vi.fn();
const mockRecordPfmLinkedAccount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockAccountFindUnique(...a),
      findFirst: (...a: unknown[]) => mockAccountFindFirst(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      updateMany: (...a: unknown[]) => mockAccountUpdateMany(...a),
    },
    platformPost: {
      findFirst: (...a: unknown[]) => mockPlatformPostFindFirst(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (v: string) => `enc:${v}`,
}));

const mockMatchQueueAdd = vi.fn();
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: (...a: unknown[]) => mockMatchQueueAdd(...a) },
  matchJobId: (userId: string) => `match-${userId}`,
}));

const mockSyncPosts = vi.fn();
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: (...a: unknown[]) => mockSyncPosts(...a) },
}));

const mockSyncFollowerCount = vi.fn();
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (...a: unknown[]) => mockSyncFollowerCount(...a),
}));

const mockCheckRateLimit = vi.fn();
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  consumePfmPendingAttach: (...a: unknown[]) => mockConsumePfmPendingAttach(...a),
  peekPfmPendingAttach: async () => null,
  recordPfmLinkedAccount: (...a: unknown[]) => mockRecordPfmLinkedAccount(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue(undefined),
  syncAllGroupInspirationsForCreator: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
// The shared first-drain claim (lib/sync/first-feed-drain.ts), in memory.
const drainClaims = new Set<string>();
const mockReleaseDrain = vi.fn(async (id: string) => {
  drainClaims.delete(id);
});
vi.mock("@/lib/sync/first-feed-drain", () => ({
  claimFirstFeedDrain: async (id: string) => (drainClaims.has(id) ? false : (drainClaims.add(id), true)),
  releaseFirstFeedDrain: (id: string) => mockReleaseDrain(id),
}));

// `after()` requires a Next.js request scope — run callbacks inline so the
// background sync + match-enqueue paths execute within the test.
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>(
    "next/server",
  );
  return {
    ...actual,
    after: (cb: () => unknown) => {
      void cb();
    },
  };
});

import { POST } from "@/app/api/webhooks/post-for-me/route";

const SECRET = "whsec_test_secret";

function makeRequest(
  body: unknown,
  secret: string | null = SECRET,
): NextRequest {
  return new NextRequest("https://app.example.com/api/webhooks/post-for-me", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "post-for-me-webhook-secret": secret } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.POST_FOR_ME_WEBHOOK_SECRET = SECRET;
  mockUserFindUnique.mockResolvedValue({ id: "user-1" });
  mockAccountFindUnique.mockResolvedValue(null);
  mockConsumePfmPendingAttach.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue({
    id: "acc-fb-1",
    platform: "FACEBOOK",
  });
  mockAccountUpdateMany.mockResolvedValue({ count: 1 });
  // Default: freshly-connected account with no synced history yet.
  mockPlatformPostFindFirst.mockResolvedValue(null);
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockSyncPosts.mockResolvedValue({ synced: 0, errors: 0 });
  mockSyncFollowerCount.mockResolvedValue(null);
  mockMatchQueueAdd.mockResolvedValue(undefined);
  drainClaims.clear();
});

afterEach(() => {
  delete process.env.POST_FOR_ME_WEBHOOK_SECRET;
});

describe("PFM webhook — Facebook account created", () => {
  it("binds a FACEBOOK ConnectedAccount (provider POST_FOR_ME) from a facebook-slug event", async () => {
    const res = await POST(
      makeRequest({
        event_type: "social.account.created",
        data: {
          id: "sa_fb_123",
          platform: "facebook",
          username: "My Page",
          user_id: "fbpage_999",
          external_id: "user-1",
          status: "connected",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);
    const args = mockAccountUpsert.mock.calls[0][0] as {
      where: {
        userId_platform_platformUserId: {
          userId: string;
          platform: string;
          platformUserId: string;
        };
      };
      create: { platform: string; provider: string; providerAccountId: string };
    };
    expect(args.where.userId_platform_platformUserId).toEqual({
      userId: "user-1",
      platform: "FACEBOOK",
      platformUserId: "fbpage_999",
    });
    expect(args.create.platform).toBe("FACEBOOK");
    expect(args.create.provider).toBe("POST_FOR_ME");
    expect(args.create.providerAccountId).toBe("sa_fb_123");
  });

  it("kicks the background feed sync + match enqueue for the bound account", async () => {
    await POST(
      makeRequest({
        event_type: "social.account.created",
        data: {
          id: "sa_fb_123",
          platform: "facebook",
          username: "My Page",
          user_id: "fbpage_999",
          external_id: "user-1",
          status: "connected",
        },
      }),
    );

    // after() is stubbed to run inline — flush its microtasks.
    await new Promise((r) => setTimeout(r, 0));
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    // Follower count (Audience tile) rides the same webhook-driven connect
    // trigger, at the background bulk budget tier.
    expect(mockSyncFollowerCount).toHaveBeenCalledTimes(1);
    expect(mockSyncFollowerCount).toHaveBeenCalledWith(
      expect.objectContaining({ id: "acc-fb-1" }),
      { tier: "bulk" },
    );
    expect(mockMatchQueueAdd).toHaveBeenCalledWith(
      "match-after-webhook",
      { userId: "user-1" },
      { jobId: "match-user-1" },
    );
  });
});

describe("PFM webhook — sync health", () => {
  // 2026-11-05: this feed sync calls the provider directly (not through
  // syncPostsForAccount), so it records its own outcome, once.
  it("a reconnect's feed sync records the account's sync outcome", async () => {
    await POST(
      makeRequest({
        event_type: "social.account.created",
        data: {
          id: "sa_fb_123",
          platform: "facebook",
          username: "My Page",
          user_id: "fbpage_999",
          external_id: "user-1",
          status: "connected",
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    const healthWrites = mockAccountUpdateMany.mock.calls.filter(
      ([arg]) => (arg as { data?: { syncOkAt?: unknown } }).data?.syncOkAt instanceof Date,
    );
    expect(healthWrites).toEqual([
      [expect.objectContaining({ where: { id: "acc-fb-1" }, data: expect.objectContaining({ syncFailCount: 0 }) })],
    ]);
  });
});

describe("PFM webhook — initial-sync throttle bypass", () => {
  const createdEvent = {
    event_type: "social.account.created",
    data: {
      id: "sa_fb_123",
      platform: "facebook",
      username: "My Page",
      user_id: "fbpage_999",
      external_id: "user-1",
      status: "connected" as const,
    },
  };

  it("syncs a ZERO-history account even when the 30-min throttle is exhausted", async () => {
    // The connect-time race: this webhook fires seconds after connect and
    // another path already consumed the throttle slot. An account with no
    // synced posts must still get its initial full-history sync.
    mockPlatformPostFindFirst.mockResolvedValue(null);
    mockCheckRateLimit.mockResolvedValue({ allowed: false });

    await POST(makeRequest(createdEvent));
    await new Promise((r) => setTimeout(r, 0));

    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    // Zero-history accounts skip the throttle check entirely, so the slot
    // is not consumed by an attempt that may land before PFM has ingested
    // the feed.
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });

  it("respects the throttle for an account that already has synced history", async () => {
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    mockCheckRateLimit.mockResolvedValue({ allowed: false });

    await POST(makeRequest(createdEvent));
    await new Promise((r) => setTimeout(r, 0));

    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1);
    expect(mockSyncPosts).not.toHaveBeenCalled();
    // The follower refresh rides the same throttle — no scraper spend on a
    // throttled redelivery.
    expect(mockSyncFollowerCount).not.toHaveBeenCalled();
    // The match enqueue still runs even when the sync is throttled.
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("syncs a history-bearing account when the throttle allows it", async () => {
    mockPlatformPostFindFirst.mockResolvedValue({ id: "pp-1" });
    mockCheckRateLimit.mockResolvedValue({ allowed: true });

    await POST(makeRequest(createdEvent));
    await new Promise((r) => setTimeout(r, 0));

    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });

  it("a sync failure neither breaks the webhook ack nor the match enqueue", async () => {
    mockPlatformPostFindFirst.mockResolvedValue(null);
    mockSyncPosts.mockRejectedValue(new Error("PFM feed 500"));

    const res = await POST(makeRequest(createdEvent));
    await new Promise((r) => setTimeout(r, 0));

    expect(res.status).toBe(200);
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });
});

describe("PFM webhook — Facebook account disconnected", () => {
  it("marks the FACEBOOK row disconnected and never upserts", async () => {
    const res = await POST(
      makeRequest({
        event_type: "social.account.updated",
        data: {
          id: "sa_fb_123",
          platform: "facebook",
          external_id: "user-1",
          status: "disconnected",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(mockAccountUpdateMany).toHaveBeenCalledTimes(1);
    const args = mockAccountUpdateMany.mock.calls[0][0] as {
      where: { providerAccountId: string; provider: string };
      data: { disconnectedAt: Date };
    };
    expect(args.where.providerAccountId).toBe("sa_fb_123");
    expect(args.where.provider).toBe("POST_FOR_ME");
    expect(args.data.disconnectedAt).toBeInstanceOf(Date);
  });
});

describe("PFM webhook — guards", () => {
  it("acks-and-skips an unknown platform slug (no bind, no crash)", async () => {
    const res = await POST(
      makeRequest({
        event_type: "social.account.created",
        data: {
          id: "sa_x_1",
          platform: "myspace",
          external_id: "user-1",
          status: "connected",
        },
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { skipped?: string };
    expect(json.skipped).toBe("missing fields");
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });

  it("rejects a facebook event with a wrong shared secret (401)", async () => {
    const res = await POST(
      makeRequest(
        {
          event_type: "social.account.created",
          data: {
            id: "sa_fb_123",
            platform: "facebook",
            external_id: "user-1",
          },
        },
        "whsec_wrong",
      ),
    );

    expect(res.status).toBe(401);
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });
});

describe("PFM webhook — the shared first-drain claim", () => {
  const createdEvent = {
    event_type: "social.account.created",
    data: {
      id: "sa_fb_123",
      platform: "facebook",
      username: "My Page",
      user_id: "fbpage_999",
      external_id: "user-1",
      status: "connected" as const,
    },
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("a zero-history account already claimed (an attach kick, a reconcile) is not drained again", async () => {
    drainClaims.add("acc-fb-1");
    await POST(makeRequest(createdEvent));
    await flush();
    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(mockMatchQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("a drain that wrote posts keeps the claim; an empty or failed one frees it", async () => {
    mockSyncPosts.mockResolvedValueOnce({ synced: 4, errors: 0 });
    await POST(makeRequest(createdEvent));
    await flush();
    expect(drainClaims.has("acc-fb-1")).toBe(true);
    expect(mockReleaseDrain).not.toHaveBeenCalled();

    drainClaims.clear();
    mockSyncPosts.mockResolvedValueOnce({ synced: 0, errors: 0 });
    await POST(makeRequest(createdEvent));
    await flush();
    expect(mockReleaseDrain).toHaveBeenCalledWith("acc-fb-1");
    expect(drainClaims.has("acc-fb-1")).toBe(false);

    mockReleaseDrain.mockClear();
    mockSyncPosts.mockRejectedValueOnce(new Error("PFM 500"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await POST(makeRequest(createdEvent));
    await flush();
    expect(mockReleaseDrain).toHaveBeenCalledWith("acc-fb-1");
  });

  it("webhook + attach kick drain the feed ONCE", async () => {
    mockSyncPosts.mockResolvedValueOnce({ synced: 4, errors: 0 });
    await POST(makeRequest(createdEvent));
    await flush();
    // The attach kick's first read for the same account, right after.
    const { runFirstSyncOnAttach } = await import("@/lib/sync/first-sync-on-attach");
    mockAccountFindFirst.mockResolvedValueOnce({
      id: "acc-fb-1", userId: "user-1", provider: "POST_FOR_ME", platform: "FACEBOOK",
      username: "My Page", campaignId: "deal-1", boostedFeedSyncState: null,
    });
    // Its posts read races the webhook's write: it still sees none.
    expect(await runFirstSyncOnAttach("acc-fb-1", "student-attach")).toBe("rate-gated");
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });
});
