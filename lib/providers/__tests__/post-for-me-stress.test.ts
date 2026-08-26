/**
 * Stress tests for the POST_FOR_ME provider.
 *
 * Covers high-load scenarios:
 *   - 100 concurrent syncs across distinct accounts shouldn't interleave
 *     each other's upsert calls.
 *   - A 300-item feed (6 pages × 50) should fully drain within the
 *     pagination cap.
 *   - 50 concurrent publishes shouldn't share state between requests.
 *   - Pathological metric shapes (extra fields, missing fields, null
 *     metrics) shouldn't crash the sync loop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

/**
 * PFM's feed carries `posted_at` on every real item, and the sync now
 * REFUSES an item without one rather than reading it as "posted now"
 * (ticket d0615eb0). Fixtures below state a recent, in-window timestamp so
 * they keep exercising the branch they are about.
 */
const PFM_POSTED_AT = new Date(
  Date.now() - 2 * 24 * 60 * 60 * 1000,
).toISOString();

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      // syncPosts builds the incremental-sync known-ids set + the Ripple
      // phantom list from this query. Default to empty (= first-ever sync,
      // no cutoff fires) so the legacy full-feed drain behavior holds.
      findMany: async () => [],
      // Phantom-promotion existing-native lookup (stale mock fix: syncPosts
      // calls findUnique per feed item). null = no native row → plain upsert.
      findUnique: async () => null,
    },
    // loadCampaignPaySnapshot (audit P0-1) — no campaign in these fixtures.
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

// publish() fires `meterPostForMePublish()` fire-and-forget (by design — it's
// capacity metering, never awaited on the hot path). Unmocked, that reaches a
// REAL `getPublisher()` ioredis client (lib/redis-pubsub.ts) with no closing
// hook anywhere in this suite — a real, unmocked, never-closed connection
// that outlives every test in this file. In an environment with no reachable
// Redis (CI has none), ioredis's own reconnect-retry logging fires
// indefinitely on that dangling client, long after this test file — and
// often the whole vitest worker — has moved on, producing exactly the
// `EnvironmentTeardownError: ... "onUserConsoleLog" was pending` class of
// unhandled error. Mock it so no real Redis connection is ever attempted.
vi.mock("@/lib/capacity/instrument", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/capacity/instrument")
  >("@/lib/capacity/instrument");
  return { ...actual, meterPostForMePublish: vi.fn() };
});

function makeAccount(idx: number): ConnectedAccount {
  return {
    id: `acc-${idx}`,
    userId: "user-load",
    campaignId: null,
    // Default INSTAGRAM so concurrent-publish tests don't need
    // per-account tiktok options. Override via the `platform` field
    // when a specific test needs TIKTOK.
    platform: "INSTAGRAM",
    platformUserId: `plat-${idx}`,
    username: `u${idx}`,
    accessToken: "enc",
    refreshToken: null,
    tokenExpiresAt: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    provider: "POST_FOR_ME",
    providerAccountId: `sa_${idx}`,
  } as ConnectedAccount;
}

describe("POST_FOR_ME stress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
    process.env.NEXTAUTH_URL = "https://app.example.com";
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("100 concurrent syncs each only see their own feed items", async () => {
    // Per-account: 1 feed call returning 3 items keyed by account id.
    mockAxiosGet.mockImplementation((endpoint: string) => {
      const m = endpoint.match(/social-account-feeds\/(sa_\d+)/);
      const saId = m?.[1] ?? "sa_unknown";
      return Promise.resolve({
        data: {
          data: [
            { platform: "instagram", platform_post_id: `${saId}_p1`, posted_at: PFM_POSTED_AT, metrics: { likes: 1 }, media: [] },
            { platform: "instagram", platform_post_id: `${saId}_p2`, posted_at: PFM_POSTED_AT, metrics: { likes: 2 }, media: [] },
            { platform: "instagram", platform_post_id: `${saId}_p3`, posted_at: PFM_POSTED_AT, metrics: { likes: 3 }, media: [] },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const accounts = Array.from({ length: 100 }, (_, i) => makeAccount(i));
    const results = await Promise.all(
      accounts.map((acc) => postForMeProvider.syncPosts(acc)),
    );

    expect(results.length).toBe(100);
    for (const r of results) expect(r).toEqual({ synced: 3, errors: 0 });
    // 100 accounts × 3 items = 300 upserts.
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(300);

    // Spot-check: every upsert's platformPostId is prefixed with its
    // owning sa_*. Cross-contamination would show up as a sa_X_pY where
    // X doesn't match connectedAccountId.
    for (const call of mockPlatformPostUpsert.mock.calls) {
      const arg = call[0] as {
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId: string;
            platformPostId: string;
          };
        };
      };
      const accIdx = arg.where.connectedAccountId_platformPostId.connectedAccountId.replace(
        "acc-",
        "",
      );
      expect(
        arg.where.connectedAccountId_platformPostId.platformPostId.startsWith(
          `sa_${accIdx}_`,
        ),
      ).toBe(true);
    }
  });

  it("drains a 300-item feed (6 pages × 50) honoring has_more=false", async () => {
    let page = 0;
    mockAxiosGet.mockImplementation(() => {
      const items = Array.from({ length: 50 }, (_, i) => ({
        platform: "instagram",
        platform_post_id: `page${page}_item${i}`,
        posted_at: PFM_POSTED_AT,
        metrics: { likes: i, comments: 0, views: 0, shares: 0, saved: 0 },
        media: [],
      }));
      const hasMore = page < 5;
      const cursor = hasMore ? `cursor-${page + 1}` : null;
      page++;
      return Promise.resolve({
        data: { data: items, meta: { cursor, has_more: hasMore } },
      });
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(0));

    expect(result.synced).toBe(300);
    expect(mockAxiosGet).toHaveBeenCalledTimes(6);
  });

  it("50 concurrent publishes resolve independently", async () => {
    // Each publish call gets its own post id and immediately-ready result.
    let postCounter = 0;
    mockAxiosPost.mockImplementation((url: string) => {
      if (url.endsWith("/social-posts")) {
        const id = `sp_pub_${postCounter++}`;
        return Promise.resolve({ data: { id } });
      }
      return Promise.resolve({ data: {} });
    });
    mockAxiosGet.mockImplementation((_url: string, opts: unknown) => {
      const params = (opts as { params: { post_id: string } }).params;
      return Promise.resolve({
        data: {
          data: [
            {
              post_id: params.post_id,
              success: true,
              platform_data: { id: `plat_${params.post_id}` },
            },
          ],
        },
      });
    });
    const { postForMeProvider } = await import("../post-for-me");

    vi.useFakeTimers();
    const promises = Array.from({ length: 50 }, (_, i) =>
      postForMeProvider.publish(makeAccount(i), {
        videoUrl: "https://x/v.mp4",
        caption: `post ${i}`,
      }),
    );
    // Single poll tick is enough since each request resolves with a
    // ready result on the first GET.
    await vi.advanceTimersByTimeAsync(5_000);
    const results = await Promise.all(promises);
    vi.useRealTimers();

    expect(results.length).toBe(50);
    // Each platformPostId must match its sp_pub_N pairing.
    for (let i = 0; i < 50; i++) {
      expect(results[i].platformPostId).toBe(`plat_sp_pub_${i}`);
    }
  });

  it("doesn't crash on null/missing metric shapes (defensive normalization)", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          { platform: "instagram", platform_post_id: "p1", posted_at: PFM_POSTED_AT, metrics: null, media: [] },
          { platform: "instagram", platform_post_id: "p2", posted_at: PFM_POSTED_AT, metrics: undefined, media: [] },
          { platform: "instagram", platform_post_id: "p3", posted_at: PFM_POSTED_AT, metrics: {}, media: [] },
          // Extra unknown fields shouldn't break the loop.
          {
            platform: "instagram",
            platform_post_id: "p4",
            posted_at: PFM_POSTED_AT,
            metrics: { likes: 1, unknown_field: "x", another: [1, 2, 3] },
            media: [],
          },
          // Strings where numbers expected — should default to 0.
          {
            platform: "instagram",
            platform_post_id: "p5",
            posted_at: PFM_POSTED_AT,
            metrics: { likes: "not-a-number" as unknown as number },
            media: [],
          },
        ],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(0));
    expect(result.synced).toBe(5);
    expect(result.errors).toBe(0);

    // p4 should record likes=1, all other defaults at 0.
    const p4 = (mockPlatformPostUpsert.mock.calls.find((c) => {
      const arg = c[0] as {
        where: { connectedAccountId_platformPostId: { platformPostId: string } };
      };
      return arg.where.connectedAccountId_platformPostId.platformPostId === "p4";
    })?.[0] ?? null) as {
      create: { likeCount: number; viewCount: number };
    } | null;
    expect(p4?.create.likeCount).toBe(1);
    expect(p4?.create.viewCount).toBe(0);
  });
});
