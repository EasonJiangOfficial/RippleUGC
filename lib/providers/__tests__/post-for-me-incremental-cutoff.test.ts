/**
 * Tests for the incremental-sync cutoff applied to the Post for Me feed
 * walker (`fetchSocialAccountFeed` inside `lib/providers/post-for-me.ts`).
 *
 * Rule under test (see lib/scrape/incremental-sync.ts):
 *   STOP paginating once a post is BOTH > 30d old AND already in our DB.
 *
 * PFM doesn't promise sort order on the feed endpoint, but the cutoff
 * fires PER ITEM (not per page), so an out-of-order known+old post mid-feed
 * still triggers the stop correctly — and (old + known) is a strong "we're
 * in already-synced tail" signal even out-of-order.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();
const mockPlatformPostFindUnique = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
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
      findMany: (...args: unknown[]) => mockPlatformPostFindMany(...args),
      // Phantom-promotion existing-native lookup (stale mock fix: syncPosts
      // calls findUnique per feed item). null = no native row → plain upsert.
      findUnique: (...args: unknown[]) => mockPlatformPostFindUnique(...args),
      // Facebook legacy-composite self-heal. Count 0 = no legacy row.
      updateMany: async () => ({ count: 0 }),
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-05-23T12:00:00.000Z");

function isoDaysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY).toISOString();
}

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user",
    username: "alice",
    accessToken: "encrypted",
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
    providerAccountId: "sa_abc123",
    ...overrides,
  } as ConnectedAccount;
}

function feedItem(id: string, daysOld: number, platform: "instagram" | "tiktok" = "instagram") {
  return {
    platform,
    platform_post_id: id,
    posted_at: isoDaysAgo(daysOld),
    caption: `post-${id}`,
    media: [{ url: `https://cdn/${id}.mp4`, thumbnail_url: `https://cdn/${id}.jpg` }],
    metrics: { likes: 1, comments: 0, views: 10, shares: 0, saved: 0 },
  };
}

describe("POST_FOR_ME syncPosts — incremental cutoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.setSystemTime(NOW);
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    // Default for every findMany the tests don't explicitly stage: the
    // Ripple-phantom lookup (syncPosts' 2nd findMany) must yield an empty
    // list, not undefined (stale mock fix — "ripplePhantoms is not
    // iterable"). Per-test mockResolvedValueOnce known-ids still win the
    // first call.
    mockPlatformPostFindMany.mockResolvedValue([]);
    mockPlatformPostFindUnique.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = ORIGINAL_ENV;
  });

  it("refreshes only the last 14 days, including the exact boundary on a later page", async () => {
    const cutoff = new Date(isoDaysAgo(14));
    mockAxiosGet
      .mockResolvedValueOnce({
        data: {
          data: [
            feedItem("recent", 1),
            { ...feedItem("just-too-old", 14), posted_at: new Date(cutoff.getTime() - 1).toISOString() },
            feedItem("unknown-history", 45),
            { ...feedItem("undated", 1), posted_at: undefined },
          ],
          meta: { cursor: "p2", has_more: true },
        },
      })
      .mockResolvedValueOnce({
        data: { data: [feedItem("boundary", 14)], meta: { has_more: false } },
      });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(), {
      postedSince: cutoff,
      viewFreezeDays: 60,
    });

    expect(result).toMatchObject({ synced: 2, errors: 0 });
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(mockPlatformPostUpsert.mock.calls.map(([args]) => args.create.platformPostId))
      .toEqual(["recent", "boundary"]);
  });

  it("uses the stored date for an undated observation but never refreshes a stored historical row", async () => {
    const recentDate = new Date(isoDaysAgo(1));
    const oldDate = new Date(isoDaysAgo(15));
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "recent-stored", postedAt: recentDate },
      { platformPostId: "old-stored", postedAt: oldDate },
    ]);
    mockPlatformPostFindUnique.mockResolvedValueOnce({ id: "existing-row", postedAt: recentDate });
    mockAxiosGet.mockResolvedValueOnce({
      data: { data: [
        { ...feedItem("recent-stored", 1), posted_at: undefined },
        feedItem("old-stored", 1),
      ] },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(), {
      postedSince: new Date(isoDaysAgo(14)),
      viewFreezeDays: 60,
    });

    expect(result).toMatchObject({ synced: 1, errors: 0 });
    expect(mockPlatformPostUpsert.mock.calls.map(([args]) => args.create.platformPostId))
      .toEqual(["recent-stored"]);
  });

  it("filters out known + > 30d-old posts on a single page without breaking pagination", async () => {
    // PFM doesn't promise sort order on its feed endpoint (codex P1-1), so
    // we DON'T stop pagination on the cutoff — we just drop already-synced
    // old rows from the upsert list. has_more=false ends the walk here.
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "known-old" },
    ]);
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          feedItem("recent1", 1),
          feedItem("recent2", 10),
          feedItem("known-old", 60), // dropped — known + old
          feedItem("gap-old", 70), // kept — backfill (unknown + old)
        ],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(), {
      includeFeedCoverage: true,
    });

    // 3 upserted (known-old filtered out), 1 HTTP call (no more pages).
    expect(result.synced).toBe(3);
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);

    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["recent1", "recent2", "gap-old"]);
    expect(result.feedCoverage).toEqual({
      complete: true,
      observedAt: expect.any(String),
      platformPostIds: ["recent1", "recent2", "known-old", "gap-old"],
      refreshedPlatformPostIds: ["recent1", "recent2", "gap-old"],
    });
  });

  it("keeps draining pages even after a known + old hit so unordered feeds can't lose new uploads (codex P1-1)", async () => {
    // Regression for the codex P1-1 finding: PFM doesn't promise newest-
    // first order. A page-2 fresh upload (PFM put it late by accident)
    // would be silently lost if we broke at the first known+old hit on
    // page 1. The current "filter only" implementation guarantees it isn't.
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "known-old" },
    ]);
    mockAxiosGet
      .mockResolvedValueOnce({
        data: {
          data: [
            feedItem("recent1", 1),
            feedItem("known-old", 60), // dropped, but DOESN'T stop pagination
          ],
          meta: { cursor: "p2", has_more: true },
        },
      })
      .mockResolvedValueOnce({
        data: {
          data: [
            // The fresh upload that PFM happened to place on page 2.
            feedItem("recent-late", 2),
          ],
          meta: { cursor: null, has_more: false },
        },
      });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result.synced).toBe(2);
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["recent1", "recent-late"]);
  });

  it("does NOT filter old UNKNOWN posts — backfill gap, keep them in the upsert list", async () => {
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "known-old" },
    ]);
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          feedItem("recent", 1),
          feedItem("known-old", 65), // filtered
          feedItem("gap-old", 70), // kept (unknown + old)
        ],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["recent", "gap-old"]);
  });

  it("does NOT filter on force:true — webhook/reconcile callers get the full feed drain (codex P2)", async () => {
    // `force: true` is the "ignore optimizations" knob used by the
    // post-for-me webhook + pfm-reconcile paths. It must NOT apply the
    // incremental cutoff or the user's "Refresh now" button would skip
    // re-syncing old stable rows that may have actually changed.
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [feedItem("recent", 1), feedItem("known-old", 60)],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount(), {
      force: true,
    });

    // Both items upserted; the known-ids lookup is skipped. (The Ripple
    // phantom-promotion query AND the durable-thumbnail lookup still run —
    // both are orthogonal to `force` — so assert no call carried the
    // known-ids SELECT shape rather than asserting zero calls.)
    expect(result.synced).toBe(2);
    const knownIdsCalls = mockPlatformPostFindMany.mock.calls.filter((c) => {
      const arg = c[0] as
        | { select?: Record<string, unknown> }
        | undefined;
      // Discriminate on the SELECT shape — it is unique per query and does not
      // change when another WHERE-similar query is added:
      //   known-ids           → { platformPostId }        (this one)
      //   phantom promotion   → { id, caption, postedAt, platformPostId, ... }
      //   durable-thumbnails  → { platformPostId, mediaUrl }
      const select = arg?.select ?? {};
      return (
        select.platformPostId === true && Object.keys(select).length === 1
      );
    });
    expect(knownIdsCalls).toHaveLength(0);
  });

  it("first-ever sync (empty knownIds) — walks the whole feed until has_more=false", async () => {
    mockPlatformPostFindMany.mockResolvedValueOnce([]); // empty knownIds
    mockAxiosGet
      .mockResolvedValueOnce({
        data: {
          data: [feedItem("a", 1), feedItem("b", 50), feedItem("c", 200)],
          meta: { cursor: "p2", has_more: true },
        },
      })
      .mockResolvedValueOnce({
        data: {
          data: [feedItem("d", 300)],
          meta: { cursor: null, has_more: false },
        },
      });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result.synced).toBe(4);
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
  });

  it("does NOT stop on a recent + known post (newer than 30d → always rescrape for fresh metrics)", async () => {
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "known-recent" },
    ]);
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          feedItem("known-recent", 5), // KNOWN but < 30d → keep going
          feedItem("after", 10),
        ],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result.synced).toBe(2);
    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["known-recent", "after"]);
  });

  it("canonicalizes Facebook composite ids before the cutoff comparison", async () => {
    // Stored Facebook ids are bare (page prefix stripped). The feed returns
    // the raw composite `pageId_postId`. Comparing those two strings never
    // matches, so every Facebook item was upserted every sync.
    const pageId = "1096966313507620";
    const bareId = "122114550081321076";
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: bareId },
    ]);
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          {
            platform: "facebook",
            platform_post_id: `${pageId}_${bareId}`,
            posted_at: isoDaysAgo(60),
            caption: "known-old-fb",
            metrics: { video_views: 100 },
          },
          {
            platform: "facebook",
            platform_post_id: `${pageId}_999999999999999999`,
            posted_at: isoDaysAgo(70),
            caption: "gap-old-fb",
            metrics: { video_views: 50 },
          },
        ],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(
      makeAccount({
        platform: "FACEBOOK",
        platformUserId: pageId,
      }),
    );

    expect(result.synced).toBe(1);
    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["999999999999999999"]);
  });

  it("logs a cutoff-filter diagnostic line when a known + old item is dropped", async () => {
    mockPlatformPostFindMany.mockResolvedValueOnce([
      { platformPostId: "known-old" },
    ]);
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [feedItem("recent", 1), feedItem("known-old", 60)],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());
    const matched = logSpy.mock.calls.some((args) =>
      args.some(
        (a) => typeof a === "string" && a.includes("incremental-sync filter"),
      ),
    );
    expect(matched).toBe(true);
    logSpy.mockRestore();
  });
});

// ── Milestone marker seeding (incident 2026-06-11) ──────────────────────────
//
// The PFM feed walker imports an account's FULL history on connect (#329) —
// every historical viral post arrives with big view counts. The CREATE branch
// must seed milestoneEmailedViews at the current tier (null below 5k) so the
// congrats cron only emails FUTURE growth; the UPDATE branch never touches it.

describe("POST_FOR_ME syncPosts — milestone marker seeding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.setSystemTime(NOW);
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    mockPlatformPostFindMany.mockResolvedValue([]);
    mockPlatformPostFindUnique.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = ORIGINAL_ENV;
  });

  function feedItemWithViews(id: string, views: number) {
    return {
      ...feedItem(id, 1),
      metrics: { likes: 1, comments: 0, views, shares: 0, saved: 0 },
    };
  }

  it("a historical post first seen at 60k views seeds the 50k marker on CREATE", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [feedItemWithViews("pfm-historical", 60_000)],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const arg = mockPlatformPostUpsert.mock.calls[0][0] as {
      create: { milestoneEmailedViews: number | null };
      update: Record<string, unknown>;
    };
    expect(arg.create.milestoneEmailedViews).toBe(50_000);
    expect(arg.update).not.toHaveProperty("milestoneEmailedViews");
  });

  it("a sub-5k post seeds null (eligible for future crossings)", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [feedItemWithViews("pfm-fresh", 10)],
        meta: { cursor: null, has_more: false },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const arg = mockPlatformPostUpsert.mock.calls[0][0] as {
      create: { milestoneEmailedViews: number | null };
    };
    expect(arg.create.milestoneEmailedViews).toBeNull();
  });
});
