import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  accountFindMany: vi.fn(),
  accountFindFirst: vi.fn(),
  accountFindUnique: vi.fn(),
  accountUpdate: vi.fn(),
  campaignFindFirst: vi.fn(),
  postFindMany: vi.fn(),
  postFindUnique: vi.fn(),
  postUpdate: vi.fn(),
  queryRaw: vi.fn(),
  sync: vi.fn(),
  refreshPublic: vi.fn(),
  persistPublic: vi.fn(),
  createScraper: vi.fn(),
  resolvePublic: vi.fn(),
  snapshot: vi.fn(),
  refreshFacebook: vi.fn(),
  analyticsLink: vi.fn(),
  analyticsEnabled: false,
}));

vi.mock("@/lib/prisma", () => {
  const tx = {
    connectedAccount: {
      findMany: mocks.accountFindMany,
      findUnique: mocks.accountFindUnique,
      update: mocks.accountUpdate,
    },
    platformPost: {
      findMany: mocks.postFindMany,
      findUnique: mocks.postFindUnique,
      update: mocks.postUpdate,
    },
    $queryRaw: mocks.queryRaw,
  };
  return {
    prisma: {
      get analyticsAccountLink() { return mocks.analyticsEnabled ? { findUnique: mocks.analyticsLink } : undefined; },
      connectedAccount: { findMany: mocks.accountFindMany, findFirst: mocks.accountFindFirst },
      campaign: { findFirst: mocks.campaignFindFirst },
      platformPost: { findMany: mocks.postFindMany },
      $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...args: unknown[]) => mocks.sync(...args),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn().mockResolvedValue({ viewFreezeDays: 30 }),
}));
vi.mock("@/lib/scrape/boosted-public-feed", () => ({
  createBoostedFeedScraper: (...args: unknown[]) => mocks.createScraper(...args),
}));
vi.mock("@/lib/sync/boosted-feed-refresh", () => ({
  readBoostedFeedSyncState: (value: unknown) => value,
  refreshBoostedFeedAccount: (...args: unknown[]) => mocks.refreshPublic(...args),
  persistBoostedFeedPage: (...args: unknown[]) => mocks.persistPublic(...args),
}));
vi.mock("@/lib/sync/boosted-facebook-refresh", () => ({ refreshBoostedFacebookAccount: (...args: unknown[]) => mocks.refreshFacebook(...args) }));
vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: (...args: unknown[]) => mocks.snapshot(...args),
}));

import {
  createManualRefreshContext,
  refreshManualAccount,
} from "@/lib/sync/manual-account-refresh";
import { findPfmBoostedCounterpart } from "@/lib/sync/pfm-boosted-bridge";

it.each(["123456789", "opaque-page-token"])('does not equate Facebook public id %s with a PFM identity', async nativeId => {
  expect(await findPfmBoostedCounterpart(account(), nativeId, "FACEBOOK")).toBeNull();
  expect(mocks.accountFindMany).not.toHaveBeenCalled();
});

function account(patch: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "boosted",
    userId: "owner",
    campaignId: "campaign",
    platform: "INSTAGRAM",
    platformUserId: "partner:swello:1",
    username: "creator",
    accessToken: "",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "PARTNER",
    providerAccountId: "1",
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
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    needsReauthAt: null,
    providerPlatformSlug: null,
    boostedScanCompletedAt: null,
    boostedFacebookSyncState: null,
    boostedFeedSyncState: null,
    boostedFacebookCrosspost: null,
    createdAt: new Date("2026-09-01"),
    updatedAt: new Date("2026-09-01"),
    ...patch,
  } as ConnectedAccount;
}

const pfm = (patch: Partial<ConnectedAccount> = {}) =>
  account({
    id: "pfm",
    campaignId: "other-campaign",
    platformUserId: "native-ig",
    accessToken: "ciphertext",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_1",
    ...patch,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sync.mockResolvedValue({ synced: 3, errors: 0 });
  mocks.analyticsLink.mockResolvedValue(null);
  mocks.analyticsEnabled = false;
  mocks.refreshFacebook.mockResolvedValue({ discovered: 0, updated: 0, errors: 0, status: "ok" });
  mocks.resolvePublic.mockResolvedValue("native-ig");
  mocks.createScraper.mockImplementation((platform: string) => ({
    platform,
    resolve: (...args: unknown[]) => mocks.resolvePublic(...args),
    posts: vi.fn(),
  }));
  mocks.refreshPublic.mockResolvedValue({
    pages: 1,
    discovered: 2,
    updated: 1,
    errors: 0,
    requests: 2,
    skipped: false,
    status: "ok",
  });
  mocks.persistPublic.mockResolvedValue({
    saved: true, discovered: 1, updated: 0,
  });
  mocks.campaignFindFirst.mockResolvedValue({ viewFreezeDays: 14 });
  mocks.accountFindMany.mockResolvedValue([]);
  mocks.accountFindFirst.mockResolvedValue({ id: "pfm" });
  mocks.accountFindUnique.mockResolvedValue({
    userId: "owner", platform: "INSTAGRAM", username: "creator",
    campaignId: "campaign", provider: "PARTNER", accessToken: "",
    disconnectedAt: null, boostedFeedSyncState: null,
    campaign: { fulfilment: "BOOSTED", archivedAt: null },
  });
  mocks.postFindMany.mockResolvedValue([]);
  mocks.postFindUnique.mockResolvedValue({
    viewsFrozen: false, viewsSyncedAt: null, viewCount: 10, likeCount: 2,
    commentCount: 1, shareCount: 0, savedCount: 0,
  });
});

describe("refreshManualAccount", () => {
  it("refreshes the exact Facebook sideband even when the primary Instagram refresh fails", async () => {
    mocks.refreshPublic.mockRejectedValueOnce(new Error("instagram unavailable"));
    mocks.refreshFacebook.mockResolvedValueOnce({ discovered: 1, updated: 2, errors: 0, status: "ok" });
    const context = createManualRefreshContext();
    const result = await refreshManualAccount(account({ boostedFacebookScrapeUrl: "https://facebook.com/page", boostedFacebookCrosspost: false }), { context });
    expect(mocks.refreshFacebook).toHaveBeenCalledWith({ userId: "owner", accountId: "boosted" }, { pfmContext: { syncs: context.pfmSyncs } });
    expect(result).toMatchObject({ synced: 3, errors: 1 });
  });
  it("deduplicates a PFM feed drain across one shared manual refresh", async () => {
    const normal = pfm();
    const context = createManualRefreshContext();

    const first = await refreshManualAccount(normal, { context });
    const second = await refreshManualAccount(normal, { context });

    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(first.source).toBe("provider");
    expect(second.source).toBe("provider-reuse");
  });

  it("updates an existing Boosted row once through complete verified PFM coverage", async () => {
    const normal = pfm();
    const observedAt = new Date("2026-09-13T10:00:00Z");
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    mocks.postFindMany.mockResolvedValueOnce([
        { platformPostId: "post-1", platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/p/one",
          caption: "one", mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-09-12T10:00:00Z"),
          viewCount: 12, likeCount: 3, commentCount: 2, shareCount: 1, viewsSyncedAt: observedAt, viewsFrozen: false },
      ]);
    mocks.sync.mockResolvedValue({
      synced: 1, errors: 0,
      feedCoverage: { complete: true, observedAt: observedAt.toISOString(), platformPostIds: ["post-1"], refreshedPlatformPostIds: ["post-1"] },
    });
    mocks.persistPublic.mockResolvedValueOnce({
      saved: true, discovered: 0, updated: 1,
    });
    const boosted = account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: "2026-09-01T00:00:00Z",
        nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    });

    const context = createManualRefreshContext();
    await refreshManualAccount(normal, { context });
    const result = await refreshManualAccount(boosted, { context });

    expect(result).toEqual({ synced: 1, errors: 0, source: "provider-reuse" });
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.sync).toHaveBeenCalledWith(normal, {
      viewFreezeDays: undefined,
      includeFeedCoverage: true,
    });
    expect(mocks.refreshPublic).not.toHaveBeenCalled();
    expect(mocks.persistPublic).toHaveBeenCalledWith(expect.objectContaining({
      page: { posts: [expect.objectContaining({ id: "post-1", views: 12 })], cursor: null },
    }));
    expect(mocks.postUpdate).not.toHaveBeenCalled();
  });

  it("uses a verified Instagram PFM feed to discover a new Boosted row without a public call", async () => {
    const normal = pfm();
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    const fresh = {
      platformPostId: "new-post", platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/new-post/", caption: "new",
      mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-09-12T10:00:00Z"),
      viewCount: 25, likeCount: 4, commentCount: 2, shareCount: 1,
      savedCount: 0, viewsSyncedAt: new Date("2026-09-13T10:00:00Z"), viewsFrozen: false,
    };
    mocks.postFindMany.mockResolvedValueOnce([fresh]);
    mocks.sync.mockResolvedValue({
      synced: 1, errors: 0,
      feedCoverage: { complete: true, observedAt: "2026-09-13T10:00:00Z", platformPostIds: ["new-post"], refreshedPlatformPostIds: ["new-post"] },
    });

    const result = await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.resolvePublic).not.toHaveBeenCalled();
    expect(mocks.sync).toHaveBeenCalledWith(normal, {
      viewFreezeDays: undefined,
      includeFeedCoverage: true,
    });
    expect(mocks.refreshPublic).not.toHaveBeenCalled();
    expect(mocks.persistPublic).toHaveBeenCalledWith(expect.objectContaining({
      page: { posts: [expect.objectContaining({ id: "new-post", views: 25 })], cursor: null },
      trustedSource: {
        analyticsLinkProof: {
          kind: "absent",
          targetAccountId: "boosted",
          sourceAccountId: "pfm",
          metricPlatform: "INSTAGRAM",
        },
        id: "pfm", userId: "owner", platform: "INSTAGRAM",
        platformUserId: "native-ig", providerAccountId: "sa_1",
      },
    }));
    expect(result.source).toBe("provider-reuse");
  });

  it("uses only an explicit verified TikTok link to construct and persist the PFM page", async () => {
    mocks.analyticsEnabled = true;
    const target = account({ platform: "TIKTOK", platformUserId: "partner:tiktok", username: "creator" });
    mocks.accountFindUnique.mockResolvedValue({ ...target, campaign: { fulfilment: "BOOSTED", archivedAt: null } });
    const source = pfm({ platform: "TIKTOK", platformUserId: "pfm-open-id", username: "creator-pfm" });
    mocks.analyticsLink.mockResolvedValue({
      id: "link-tiktok", targetAccountId: target.id, sourceAccountId: source.id,
      metricPlatform: "TIKTOK", revokedAt: null, updatedAt: new Date("2026-09-13T10:00:00Z"),
      targetAccount: { ...target, provider: "PARTNER", disconnectedAt: null, campaign: { id: "campaign", fulfilment: "BOOSTED", archivedAt: null }, swelloAccountMapping: null },
      sourceAccount: source,
    });
    mocks.postFindMany.mockResolvedValueOnce([{
      platformPostId: "video-1", platform: "TIKTOK", permalinkUrl: "https://www.tiktok.com/@creator/video/123",
      caption: "new", mediaUrl: null, mediaType: "VIDEO", postedAt: new Date("2026-09-12T10:00:00Z"),
      viewCount: 25, likeCount: 4, commentCount: 2, shareCount: 1,
      viewsSyncedAt: new Date("2026-09-13T10:00:00Z"), viewsFrozen: false,
    }]).mockResolvedValueOnce([]);
    mocks.sync.mockResolvedValue({ synced: 1, errors: 0, feedCoverage: {
      complete: true, observedAt: "2026-09-13T10:00:00Z", platformPostIds: ["video-1"], refreshedPlatformPostIds: ["video-1"],
    } });

    const result = await refreshManualAccount(target);

    expect(mocks.resolvePublic).toHaveBeenCalledWith("creator");
    expect(mocks.persistPublic).toHaveBeenCalledWith(expect.objectContaining({
      state: expect.objectContaining({ pageId: "native-ig" }),
      page: { posts: [expect.objectContaining({ id: "video-1", url: "https://www.tiktok.com/@creator/video/123" })], cursor: null },
      trustedSource: expect.objectContaining({ id: "pfm", platform: "TIKTOK", analyticsLinkProof: expect.objectContaining({ kind: "linked", id: "link-tiktok" }) }),
    }));
    expect(result.source).toBe("provider-reuse");
  });

  it("falls back to the bounded public adapter when verified PFM coverage is incomplete", async () => {
    const normal = pfm();
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    mocks.postFindMany.mockResolvedValue([]);
    mocks.sync.mockResolvedValue({
      synced: 1, errors: 0,
      feedCoverage: { complete: false, observedAt: "2026-09-13T10:00:00Z", platformPostIds: ["partial"], refreshedPlatformPostIds: ["partial"] },
    });

    const result = await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("public");
  });

  it("discovers a finalized old PFM row without stamping stale metrics as fresh", async () => {
    const normal = pfm();
    const sourceObservedAt = new Date("2026-08-01T10:00:00Z");
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    mocks.postFindMany.mockResolvedValueOnce([{
      platformPostId: "old-post", platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/old-post/", caption: "old",
      mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-07-01T10:00:00Z"),
      viewCount: 91, likeCount: 8, commentCount: 3, shareCount: 2,
      viewsSyncedAt: sourceObservedAt, viewsFrozen: true,
    }]);
    mocks.sync.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: "2026-09-13T10:00:00Z",
        platformPostIds: ["old-post"],
        refreshedPlatformPostIds: [],
      },
    });

    const result = await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.refreshPublic).not.toHaveBeenCalled();
    expect(mocks.persistPublic).toHaveBeenCalledWith(expect.objectContaining({
      page: {
        cursor: null,
        posts: [expect.objectContaining({
          id: "old-post",
          views: 91,
          metricsFinal: true,
          metricsObservedAt: sourceObservedAt,
        })],
      },
    }));
    expect(result.source).toBe("provider-reuse");
  });

  it("uses public metrics when the target window is longer than the finalized PFM source window", async () => {
    mocks.campaignFindFirst.mockResolvedValue({ viewFreezeDays: 90 });
    mocks.accountFindMany.mockResolvedValueOnce([pfm()]);
    mocks.postFindMany.mockResolvedValueOnce([{
      platformPostId: "old-post", platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/old-post/", caption: null,
      mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-08-20T10:00:00Z"),
      viewCount: 91, likeCount: 8, commentCount: 3, shareCount: 2,
      viewsSyncedAt: new Date("2026-08-28T10:00:00Z"), viewsFrozen: true,
    }]);
    mocks.sync.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: "2026-09-13T10:00:00Z",
        platformPostIds: ["old-post"],
        refreshedPlatformPostIds: [],
      },
    });

    await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
  });

  it("uses public metrics when the existing target date is active despite an old source date", async () => {
    mocks.accountFindMany.mockResolvedValueOnce([pfm()]);
    mocks.postFindMany
      .mockResolvedValueOnce([{
        platformPostId: "old-post", platform: "INSTAGRAM",
        permalinkUrl: "https://www.instagram.com/reel/old-post/", caption: null,
        mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-07-01T10:00:00Z"),
        viewCount: 91, likeCount: 8, commentCount: 3, shareCount: 2,
        viewsSyncedAt: new Date("2026-07-15T10:00:00Z"), viewsFrozen: true,
      }])
      .mockResolvedValueOnce([{
        connectedAccountId: "boosted", platform: "INSTAGRAM",
        platformPostId: "old-post",
        permalinkUrl: "https://www.instagram.com/reel/old-post/",
        postedAt: new Date("2026-09-05T10:00:00Z"), viewsFrozen: false,
      }]);
    mocks.sync.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: "2026-09-13T10:00:00Z",
        platformPostIds: ["old-post"],
        refreshedPlatformPostIds: [],
      },
    });

    await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
  });

  it("keeps the exact target freeze-day boundary active", async () => {
    mocks.campaignFindFirst.mockResolvedValue({ viewFreezeDays: 14 });
    mocks.accountFindMany.mockResolvedValueOnce([pfm()]);
    mocks.postFindMany.mockResolvedValueOnce([{
      platformPostId: "boundary", platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/boundary/", caption: null,
      mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-08-30T10:00:00Z"),
      viewCount: 12, likeCount: 2, commentCount: 1, shareCount: 0,
      viewsSyncedAt: new Date("2026-09-01T10:00:00Z"), viewsFrozen: true,
    }]);
    mocks.sync.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: "2026-09-13T10:00:00Z",
        platformPostIds: ["boundary"],
        refreshedPlatformPostIds: [],
      },
    });

    await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
  });

  it("falls back to public without bridging when the matching PFM sync reports row errors", async () => {
    const normal = pfm();
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    mocks.postFindMany.mockResolvedValue([]);
    mocks.sync.mockResolvedValue({
      synced: 1, errors: 1,
      feedCoverage: { complete: true, observedAt: "2026-09-13T10:00:00Z", platformPostIds: ["bad-row"], refreshedPlatformPostIds: ["bad-row"] },
    });

    const result = await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ synced: 3, errors: 1, source: "public" });
  });

  it("falls back when a complete PFM drain did not write a fresh metric reading", async () => {
    const normal = pfm();
    mocks.accountFindMany.mockResolvedValueOnce([normal]);
    mocks.postFindMany.mockResolvedValueOnce([{
      platformPostId: "unstamped", platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/unstamped/", caption: null,
      mediaUrl: null, mediaType: "REEL", postedAt: new Date("2026-09-12T10:00:00Z"),
      viewCount: 0, likeCount: 0, commentCount: 0, shareCount: 0,
      viewsSyncedAt: null, viewsFrozen: false,
    }]);
    mocks.sync.mockResolvedValue({
      synced: 1, errors: 0,
      feedCoverage: { complete: true, observedAt: "2026-09-13T10:00:00Z", platformPostIds: ["unstamped"], refreshedPlatformPostIds: ["unstamped"] },
    });

    await refreshManualAccount(account({
      boostedFeedSyncState: {
        v: 1, platform: "INSTAGRAM", campaignId: "campaign", handle: "creator",
        pageId: "native-ig", phase: "refresh", cursor: null, previousCursor: null,
        startDate: null, completedAt: null, nextSyncAt: "2026-09-14T00:00:00Z", revision: 1,
      },
    }));

    expect(mocks.persistPublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
  });

  it("does not resolve a missing native identity while the public provider retry gate is active", async () => {
    const retryAfterAt = new Date(Date.now() + 60_000).toISOString();
    const boosted = account({
      platform: "YOUTUBE",
      boostedFeedSyncState: {
        v: 1, platform: "YOUTUBE", campaignId: "campaign", handle: "creator",
        pageId: "not-a-youtube-actor", phase: "refresh", cursor: null,
        previousCursor: null, startDate: null, completedAt: null,
        nextSyncAt: retryAfterAt, retryAfterAt, revision: 1,
      },
    });

    await refreshManualAccount(boosted);

    expect(mocks.resolvePublic).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
  });

  it("rejects a foreign PFM row even if a mocked query returns it", async () => {
    mocks.accountFindMany.mockResolvedValue([pfm({ userId: "attacker" })]);

    await refreshManualAccount(account({
      boostedFeedSyncState: { platform: "INSTAGRAM", pageId: "native-ig" },
    }));

    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
    expect(mocks.accountFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: "owner" }),
    }));
  });

  it("queries only the exact native identity and fails closed if storage returns duplicates", async () => {
    mocks.accountFindMany.mockResolvedValue(
      Array.from({ length: 2 }, (_, index) => pfm({ id: `pfm-${index}` })),
    );

    const result = await refreshManualAccount(account({
      boostedFeedSyncState: { platform: "INSTAGRAM", pageId: "native-ig" },
    }));

    expect(mocks.accountFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ platformUserId: "native-ig" }),
      orderBy: { id: "asc" },
      take: 2,
    }));
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("public");
  });

  it("uses the bounded exact-account public adapter when no verified normal account exists", async () => {
    const boosted = account();

    const result = await refreshManualAccount(boosted);

    expect(result).toEqual({ synced: 3, errors: 0, source: "public" });
    expect(mocks.refreshPublic).toHaveBeenCalledWith(expect.objectContaining({
      account: expect.objectContaining({ id: "boosted", campaign: { viewFreezeDays: 14 } }),
      maxPages: 4,
      maxRequests: 5,
      force: true,
    }));
  });

  it("does not treat TikTok app open id or post overlap as account identity", async () => {
    const result = await refreshManualAccount(account({ platform: "TIKTOK" }));

    expect(mocks.accountFindMany).not.toHaveBeenCalled();
    expect(mocks.postFindMany).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.refreshPublic).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ synced: 3, errors: 0, source: "public" });
  });

  it("does not call any provider for disconnected or non-Boosted campaign rows", async () => {
    const disconnected = await refreshManualAccount(account({ disconnectedAt: new Date() }));
    mocks.campaignFindFirst.mockResolvedValueOnce(null);
    const moved = await refreshManualAccount(account());

    expect(disconnected.source).toBe("unsupported");
    expect(moved.source).toBe("unsupported");
    expect(mocks.refreshPublic).not.toHaveBeenCalled();
  });
});
