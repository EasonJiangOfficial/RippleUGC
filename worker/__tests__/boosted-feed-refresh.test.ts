import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(),
    connectedAccount: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    analyticsAccountLink: { findUnique: vi.fn() },
    platformPost: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  findAccounts: vi.fn(),
  bridgeFindSource: vi.fn(),
  bridgeFindPosts: vi.fn(),
  syncPfm: vi.fn(),
  transaction: vi.fn(),
  snapshot: vi.fn(),
  pay: vi.fn(),
  mirror: vi.fn(),
  settings: vi.fn(),
  explicitLink: vi.fn(),
  analyticsEnabled: false,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    get analyticsAccountLink() { return mocks.analyticsEnabled ? { findUnique: mocks.explicitLink } : undefined; },
    connectedAccount: {
      findMany: mocks.findAccounts,
      findFirst: mocks.bridgeFindSource,
    },
    platformPost: { findMany: mocks.bridgeFindPosts },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: mocks.settings,
}));
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (...args: unknown[]) => mocks.syncPfm(...args),
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: mocks.pay,
}));
vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: mocks.snapshot,
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: mocks.mirror,
  platformPostThumbnailFields: () => ({
    mediaUrl: null,
    thumbnailMirroredAt: null,
  }),
}));
vi.mock("@/lib/capacity/instrument", () => ({
  meterRapidApiRequest: vi.fn(),
  captureRapidApiHeaders: vi.fn(),
}));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));
import {
  checkpointBoostedFeedPage,
  persistBoostedFeedPage,
  refreshBoostedFeedAccount,
  runBoostedFeedRefresh,
  type BoostedFeedSyncState,
} from "../boosted-feed-refresh";
import {
  BoostedFeedScraperError,
  type BoostedFeedPostPage,
} from "@/lib/scrape/boosted-public-feed";
const NOW = new Date("2026-09-07T08:00:00Z");
const state = (): BoostedFeedSyncState => ({
  v: 1,
  platform: "TIKTOK",
  campaignId: "campaign",
  handle: "sample",
  pageId: "123",
  phase: "history",
  cursor: null,
  previousCursor: null,
  startDate: null,
  completedAt: null,
  nextSyncAt: NOW.toISOString(),
  revision: 0,
});
const account = () => ({
  platform: "TIKTOK" as const,
  id: "account",
  userId: "owner",
  username: "sample",
  campaignId: "campaign",
  campaign: { viewFreezeDays: null },
  boostedFeedSyncState: null,
});
const pfmAccount = () => ({
  ...account(),
  id: "pfm",
  campaignId: null,
  provider: "POST_FOR_ME",
  accessToken: "token",
  providerAccountId: "sa_1",
  platformUserId: "native-ig",
  disconnectedAt: null,
});
const page = (cursor: string | null = null): BoostedFeedPostPage => ({
  cursor,
  posts: [
    {
      id: "reel",
      sourceId: "source",
      url: "https://facebook.com/reel/123/",
      postedAt: NOW,
      caption: null,
      thumbnail: null,
      mediaType: "VIDEO",
      views: 150,
      likes: 10,
      comments: null,
      shares: 3,
    },
  ],
});
const stored = (over = {}) => ({
  id: "stored",
  connectedAccountId: "account",
  platform: "TIKTOK",
  viewCount: 200,
  likeCount: 20,
  commentCount: 5,
  shareCount: 7,
  postedAt: NOW,
  viewsFrozen: false,
  excludeFromEarnings: false,
  markedIrrelevantAt: null,
  scheduledPostTarget: null,
  ...over,
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings.mockResolvedValue({ viewFreezeDays: 14, refreshOrchestratorHour: null, autoRefreshHour: 6, autoRefreshEnabled: true });
  mocks.analyticsEnabled = false;
  mocks.explicitLink.mockResolvedValue(null);
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(mocks.tx),
  );
  mocks.tx.$queryRaw.mockResolvedValue([{ id: "account" }]);
  mocks.tx.connectedAccount.findUnique.mockResolvedValue({
    boostedFeedSyncState: null,
  });
  mocks.tx.connectedAccount.findFirst.mockResolvedValue({ id: "source" });
  mocks.tx.analyticsAccountLink.findUnique.mockResolvedValue(null);
  mocks.tx.connectedAccount.update.mockResolvedValue({});
  mocks.tx.platformPost.findMany.mockResolvedValue([]);
  mocks.tx.platformPost.findFirst.mockResolvedValue({ id: "new", platform: "TIKTOK" });
  mocks.tx.platformPost.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.platformPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.platformPost.findUnique.mockResolvedValue({ id: "new" });
  mocks.pay.mockResolvedValue({
    campaignViewFreezeDays: null,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
  });
  mocks.mirror.mockResolvedValue([{}]);
  mocks.snapshot.mockResolvedValue(undefined);
  mocks.findAccounts.mockResolvedValue([account()]);
  mocks.bridgeFindSource.mockResolvedValue({ id: "pfm" });
  mocks.bridgeFindPosts.mockResolvedValue([]);
  mocks.syncPfm.mockResolvedValue({ synced: 0, errors: 0 });
});
const persist = (over = {}) =>
  persistBoostedFeedPage({
    account: account(),
    expected: null,
    state: state(),
    page: page(),
    now: NOW,
    siteFreezeDays: 14,
    autoRefreshHour: 6,
    ...over,
  });
describe("durable BoostedFeed pagination", () => {
  it("reuses the bridge-created target TikTok identity after its explicit link becomes invalid", async () => {
    const targetCheckpoint = { ...state(), pageId: "target-secuid", nextSyncAt: "2026-09-07T07:00:00.000Z" };
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFeedSyncState: targetCheckpoint });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("target-secuid"),
      posts: vi.fn().mockResolvedValue(page()),
    };
    await refreshBoostedFeedAccount({
      account: { ...account(), boostedFeedSyncState: targetCheckpoint }, scraper,
      siteFreezeDays: 14, now: () => NOW, maxPages: 1, maxRequests: 2,
      force: true,
    });
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).toHaveBeenCalledWith("target-secuid", null, undefined);
    expect(scraper.posts).not.toHaveBeenCalledWith("pfm-app-open-id", expect.anything(), expect.anything());
  });

  it("writes neither metrics nor cursor when the explicit link changes before final persistence", async () => {
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "campaign" }])
      .mockResolvedValueOnce([{ id: "account" }])
      .mockResolvedValueOnce([{ id: "link" }])
      .mockResolvedValueOnce([]);
    const saved = await persist({ trustedSource: {
      id: "pfm", userId: "owner", platform: "TIKTOK", platformUserId: "native", providerAccountId: "sa_1",
      analyticsLinkProof: { kind: "linked", id: "link", targetAccountId: "account", sourceAccountId: "pfm", metricPlatform: "TIKTOK", updatedAt: new Date("2026-09-07T07:00:00Z") },
    } });
    expect(saved).toEqual({ saved: false, discovered: 0, updated: 0 });
    expect(mocks.tx.platformPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("keeps a no-link exact-native source on the existing persistence path", async () => {
    mocks.tx.platformPost.findFirst.mockResolvedValue({ id: "new", platform: "INSTAGRAM" });
    const saved = await persist({ trustedSource: {
      id: "pfm", userId: "owner", platform: "INSTAGRAM", platformUserId: "native", providerAccountId: "sa_1",
      analyticsLinkProof: { kind: "absent", targetAccountId: "account", sourceAccountId: "pfm", metricPlatform: "INSTAGRAM" },
    }, account: { ...account(), platform: "INSTAGRAM" }, state: { ...state(), platform: "INSTAGRAM" } });
    expect(saved.saved).toBe(true);
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalled();
  });

  it("rejects a native fallback when an explicit link appears before final persistence", async () => {
    mocks.tx.analyticsAccountLink.findUnique.mockResolvedValue({ id: "new-link" });
    const saved = await persist({ trustedSource: {
      id: "pfm", userId: "owner", platform: "INSTAGRAM", platformUserId: "native", providerAccountId: "sa_1",
      analyticsLinkProof: { kind: "absent", targetAccountId: "account", sourceAccountId: "pfm", metricPlatform: "INSTAGRAM" },
    }, account: { ...account(), platform: "INSTAGRAM" }, state: { ...state(), platform: "INSTAGRAM" } });
    expect(saved).toEqual({ saved: false, discovered: 0, updated: 0 });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("persists trusted finalized discovery with its source watermark and no fresh snapshot", async () => {
    const sourceObservedAt = new Date("2026-07-15T08:00:00Z");
    const finalizedPage = page();
    finalizedPage.posts = [{
      ...finalizedPage.posts[0],
      postedAt: new Date("2026-07-01T08:00:00Z"),
      metricsObservedAt: sourceObservedAt,
      metricsFinal: true,
    } as typeof finalizedPage.posts[number]];

    await persist({
      page: finalizedPage,
      trustedSource: {
        id: "pfm", userId: "owner", platform: "TIKTOK",
        platformUserId: "native", providerAccountId: "sa_1",
      },
    });

    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({
          viewsFrozen: true,
          viewsSyncedAt: sourceObservedAt,
          viewCount: 150,
        })],
      }),
    );
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it("rejects trusted finalized metrics while the target counting window remains active", async () => {
    const activePage = page();
    activePage.posts = [{
      ...activePage.posts[0],
      postedAt: new Date("2026-09-01T08:00:00Z"),
      metricsObservedAt: new Date("2026-09-02T08:00:00Z"),
      metricsFinal: true,
    } as typeof activePage.posts[number]];

    await expect(persist({
      page: activePage,
      trustedSource: {
        id: "pfm", userId: "owner", platform: "TIKTOK",
        platformUserId: "native", providerAccountId: "sa_1",
      },
    })).rejects.toThrow();

    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it("leaves an already-frozen target unchanged when finalized discovery repeats", async () => {
    const finalizedPage = page();
    finalizedPage.posts = [{
      ...finalizedPage.posts[0],
      postedAt: new Date("2026-07-01T08:00:00Z"),
      metricsObservedAt: new Date("2026-07-15T08:00:00Z"),
      metricsFinal: true,
    } as typeof finalizedPage.posts[number]];
    mocks.tx.platformPost.findMany.mockResolvedValueOnce([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValueOnce(stored({ viewsFrozen: true }));

    await persist({
      page: finalizedPage,
      trustedSource: {
        id: "pfm", userId: "owner", platform: "TIKTOK",
        platformUserId: "native", providerAccountId: "sa_1",
      },
    });

    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "stored" } }),
    );
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it("does not overwrite an active target whose stored date disagrees with finalized source metadata", async () => {
    const finalizedPage = page();
    finalizedPage.posts = [{
      ...finalizedPage.posts[0],
      postedAt: new Date("2026-07-01T08:00:00Z"),
      metricsObservedAt: new Date("2026-07-15T08:00:00Z"),
      metricsFinal: true,
    } as typeof finalizedPage.posts[number]];
    mocks.tx.platformPost.findMany.mockResolvedValueOnce([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValueOnce(stored({
      postedAt: new Date("2026-09-01T08:00:00Z"),
      viewCount: 999,
    }));

    await persist({
      page: finalizedPage,
      trustedSource: {
        id: "pfm", userId: "owner", platform: "TIKTOK",
        platformUserId: "native", providerAccountId: "sa_1",
      },
    });

    expect(mocks.tx.platformPost.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "stored" } }),
    );
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it("uses a complete verified scheduled PFM feed without a RapidAPI call", async () => {
    const due = {
      ...state(),
      platform: "INSTAGRAM" as const,
      pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00.000Z",
    };
    const boosted = {
      ...account(),
      platform: "INSTAGRAM" as const,
      boostedFeedSyncState: due,
    };
    const source = { ...pfmAccount(), platform: "INSTAGRAM" as const };
    mocks.findAccounts
      .mockResolvedValueOnce([boosted])
      .mockResolvedValueOnce([source]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: due,
    });
    mocks.tx.platformPost.findFirst.mockResolvedValue({
      id: "new",
      platform: "INSTAGRAM",
    });
    mocks.syncPfm.mockResolvedValue({
      synced: 1,
      errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: NOW.toISOString(),
        platformPostIds: ["ig-post"],
        refreshedPlatformPostIds: ["ig-post"],
      },
    });
    mocks.bridgeFindPosts.mockResolvedValue([{
      platformPostId: "ig-post",
      platform: "INSTAGRAM",
      permalinkUrl: "https://www.instagram.com/reel/ig-post/",
      caption: "caption",
      mediaUrl: null,
      mediaType: "VIDEO",
      postedAt: NOW,
      viewCount: 10,
      likeCount: 2,
      commentCount: 1,
      shareCount: 0,
      viewsSyncedAt: NOW,
      viewsFrozen: false,
    }]);
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW }))
      .resolves.toMatchObject({ pages: 1, discovered: 1, errors: 0 });

    expect(mocks.syncPfm).toHaveBeenCalledTimes(1);
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({
          platform: "INSTAGRAM",
          platformPostId: "ig-post",
        })],
      }),
    );
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          boostedFeedSyncState: expect.objectContaining({
            nextSyncAt: "2026-09-08T06:00:00.000Z",
          }),
        }),
      }),
    );
  });

  it("uses a scheduled explicit TikTok link without allowing implicit TikTok matching", async () => {
    mocks.analyticsEnabled = true;
    const due = { ...state(), nextSyncAt: "2026-09-07T07:00:00.000Z" };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFeedSyncState: due }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFeedSyncState: due });
    const linked = {
      ...pfmAccount(),
      analyticsLinkProof: { kind: "linked" as const, id: "link-tiktok", targetAccountId: "account", sourceAccountId: "pfm", metricPlatform: "TIKTOK" as const, updatedAt: NOW },
    };
    mocks.explicitLink.mockResolvedValue({
      id: "link-tiktok", targetAccountId: "account", sourceAccountId: "pfm", metricPlatform: "TIKTOK", revokedAt: null, updatedAt: NOW,
      targetAccount: { ...account(), provider: "PARTNER", disconnectedAt: null, campaign: { id: "campaign", fulfilment: "BOOSTED", archivedAt: null }, swelloAccountMapping: null },
      sourceAccount: linked,
    });
    mocks.bridgeFindSource.mockResolvedValue({ id: "pfm" });
    mocks.bridgeFindPosts.mockResolvedValueOnce([{
      platformPostId: "reel", platform: "TIKTOK", permalinkUrl: "https://www.tiktok.com/@sample/video/123",
      caption: null, mediaUrl: null, mediaType: "VIDEO", postedAt: NOW, viewCount: 150, likeCount: 10,
      commentCount: null, shareCount: 3, viewsSyncedAt: NOW, viewsFrozen: false,
    }]).mockResolvedValueOnce([]);
    mocks.syncPfm.mockResolvedValue({ synced: 1, errors: 0, feedCoverage: { complete: true, observedAt: NOW.toISOString(), platformPostIds: ["reel"], refreshedPlatformPostIds: ["reel"] } });
    const scraper = { platform: "TIKTOK" as const, resolve: vi.fn(), posts: vi.fn() };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW }))
      .resolves.toMatchObject({ pages: 1, errors: 0 });

    expect(mocks.explicitLink).toHaveBeenCalled();
    expect(mocks.syncPfm).toHaveBeenCalledWith(expect.objectContaining({ id: "pfm" }), expect.objectContaining({ includeFeedCoverage: true, viewFreezeDays: 14 }));
    expect((mocks.syncPfm.mock.calls[0][0] as { analyticsLinkProof?: { kind: string } }).analyticsLinkProof?.kind).toBe("linked");
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalled();
  });

  it("falls back to the bounded public feed when scheduled PFM coverage is incomplete", async () => {
    const due = {
      ...state(),
      platform: "INSTAGRAM" as const,
      pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00.000Z",
    };
    const boosted = {
      ...account(),
      platform: "INSTAGRAM" as const,
      boostedFeedSyncState: due,
    };
    mocks.findAccounts
      .mockResolvedValueOnce([boosted])
      .mockResolvedValueOnce([{ ...pfmAccount(), platform: "INSTAGRAM" }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: due,
    });
    mocks.syncPfm.mockResolvedValue({
      synced: 1,
      errors: 1,
      feedCoverage: {
        complete: false,
        observedAt: NOW.toISOString(),
        platformPostIds: ["ig-post"],
        refreshedPlatformPostIds: ["ig-post"],
      },
    });
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW }))
      .resolves.toMatchObject({ pages: 1, errors: 1 });

    expect(mocks.syncPfm).toHaveBeenCalledTimes(1);
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).toHaveBeenCalledTimes(1);
  });

  it("rejects a disconnected or native-id-mismatched PFM candidate", async () => {
    const due = {
      ...state(),
      platform: "INSTAGRAM" as const,
      pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00.000Z",
    };
    mocks.findAccounts
      .mockResolvedValueOnce([{
        ...account(),
        platform: "INSTAGRAM",
        boostedFeedSyncState: due,
      }])
      .mockResolvedValueOnce([{
        ...pfmAccount(),
        platform: "INSTAGRAM",
        platformUserId: "other-native-id",
        disconnectedAt: new Date(),
      }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: due,
    });
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    await runBoostedFeedRefresh({ scraper, now: () => NOW });

    expect(mocks.syncPfm).not.toHaveBeenCalled();
    expect(scraper.posts).toHaveBeenCalledTimes(1);
  });

  it("reuses one scheduled PFM drain for two verified Boosted accounts", async () => {
    const due = {
      ...state(),
      platform: "INSTAGRAM" as const,
      pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00.000Z",
    };
    const source = { ...pfmAccount(), platform: "INSTAGRAM" as const };
    mocks.findAccounts
      .mockResolvedValueOnce([
        { ...account(), id: "boosted-a", platform: "INSTAGRAM", boostedFeedSyncState: due },
        { ...account(), id: "boosted-b", platform: "INSTAGRAM", boostedFeedSyncState: due },
      ])
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce([source]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: due,
    });
    mocks.syncPfm.mockResolvedValue({
      synced: 0,
      errors: 0,
      feedCoverage: {
        complete: true,
        observedAt: NOW.toISOString(),
        platformPostIds: [],
        refreshedPlatformPostIds: [],
      },
    });
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW }))
      .resolves.toMatchObject({ pages: 2, errors: 0 });

    expect(mocks.syncPfm).toHaveBeenCalledTimes(1);
    expect(scraper.posts).not.toHaveBeenCalled();
  });

  it.each([
    { nextSyncAt: "2026-09-08T06:00:00.000Z", retryAfterAt: null },
    { nextSyncAt: "2026-09-07T08:10:00.000Z", retryAfterAt: "2026-09-07T08:10:00.000Z" },
  ])("checks scheduled cadence/backoff before either provider: %o", async (gate) => {
    const waiting = {
      ...state(),
      platform: "INSTAGRAM" as const,
      pageId: "native-ig",
      ...gate,
    };
    mocks.findAccounts.mockResolvedValueOnce([{
      ...account(),
      platform: "INSTAGRAM",
      boostedFeedSyncState: waiting,
    }]);
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await runBoostedFeedRefresh({ scraper, now: () => NOW });

    expect(mocks.findAccounts).toHaveBeenCalledTimes(1);
    expect(mocks.syncPfm).not.toHaveBeenCalled();
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).not.toHaveBeenCalled();
  });

  it("reaches newly attached accounts beyond 100 accounts waiting for refresh", async () => {
    const waiting = Array.from({ length: 100 }, (_, i) => ({
      ...account(),
      id: `waiting-${i}`,
      boostedFeedSyncState: { ...state(), nextSyncAt: "2026-09-07T14:00:00Z" },
    }));
    mocks.findAccounts
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce([account()]);
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi.fn().mockResolvedValue(page()),
    };
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW }),
    ).toMatchObject({ pages: 1, discovered: 1 });
    expect(scraper.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.findAccounts).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: { id: "waiting-99" }, skip: 1 }),
    );
  });

  it("does not mark history complete at a per-pass page budget", async () => {
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi.fn().mockResolvedValue(page("next")),
    };
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 }),
    ).toMatchObject({ pages: 1, discovered: 1 });
    const checkpoint =
      mocks.tx.connectedAccount.update.mock.calls.at(-1)![0].data
        .boostedFeedSyncState;
    expect(checkpoint).toMatchObject({
      cursor: "next",
      phase: "history",
      completedAt: null,
      nextSyncAt: NOW.toISOString(),
    });
  });
  it("resumes the persisted cursor on the next pass", async () => {
    const saved = { ...state(), cursor: "resume", revision: 1 };
    mocks.findAccounts.mockResolvedValue([
      { ...account(), boostedFeedSyncState: saved },
    ]);
    // JSONB key order differs from JS insertion order; equality must ignore order.
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: Object.fromEntries(Object.entries(saved).reverse()),
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };
    await runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).toHaveBeenCalledWith("123", "resume", undefined);
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          boostedFeedSyncState: expect.objectContaining({
            phase: "refresh",
            completedAt: NOW.toISOString(),
            nextSyncAt: "2026-09-08T06:00:00.000Z",
          }),
        },
      }),
    );
  });
  it("steady refresh uses the deal's date window and does not rewalk all history", async () => {
    const saved = {
      ...state(),
      phase: "refresh",
      completedAt: NOW.toISOString(),
    };
    mocks.findAccounts.mockResolvedValue([
      {
        ...account(),
        boostedFeedSyncState: saved,
        campaign: { viewFreezeDays: 3 },
      },
    ]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: saved,
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };
    await runBoostedFeedRefresh({ scraper, now: () => NOW });
    expect(scraper.posts).toHaveBeenCalledWith("123", null, "2026-09-03");
  });
  it("pauses completed refreshes when normal analytics is disabled without blocking discovery", async () => {
    mocks.settings.mockResolvedValue({ viewFreezeDays: 14, refreshOrchestratorHour: 4, autoRefreshHour: 6, autoRefreshEnabled: false });
    const scraper = { platform: "TIKTOK" as const, resolve: vi.fn(), posts: vi.fn() };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFeedSyncState: { ...state(), phase: "refresh", completedAt: "2026-09-06T06:00:00Z" } }]);
    await runBoostedFeedRefresh({ scraper, now: () => NOW });
    expect(scraper.posts).not.toHaveBeenCalled();
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFeedSyncState: null }]);
    scraper.resolve.mockResolvedValue("123");
    scraper.posts.mockResolvedValue({ posts: [], cursor: null });
    await runBoostedFeedRefresh({ scraper, now: () => NOW });
    expect(scraper.posts).toHaveBeenCalledOnce();
    expect(mocks.tx.connectedAccount.update.mock.calls.at(-1)![0].data.boostedFeedSyncState.nextSyncAt).toBe("2026-09-08T04:00:00.000Z");
  });
  it("leaves failed page at its cursor and honors Retry-After", async () => {
    const saved = { ...state(), cursor: "resume", revision: 1 };
    mocks.findAccounts.mockResolvedValue([
      { ...account(), boostedFeedSyncState: saved },
    ]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: saved,
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi
        .fn()
        .mockRejectedValue(new BoostedFeedScraperError("rate-limit", 120000)),
    };
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW }),
    ).toMatchObject({ status: "rate-limit", errors: 1 });
    expect(
      mocks.tx.connectedAccount.update.mock.calls[0][0].data
        .boostedFeedSyncState,
    ).toMatchObject({
      cursor: "resume",
      completedAt: null,
      nextSyncAt: "2026-09-07T08:02:00.000Z",
    });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("rejects repeated/cyclic cursor pages", () => {
    expect(() =>
      checkpointBoostedFeedPage(
        { ...state(), cursor: "A", previousCursor: "B" },
        page("B"),
        NOW,
        6,
      ),
    ).toThrow("payload");
  });
});

describe("exact-account BoostedFeed refresh", () => {
  it("refreshes only the supplied account without scanning the global roster", async () => {
    const requested = { ...account(), id: "requested", username: "requested" };
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("requested-page"),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    const result = await refreshBoostedFeedAccount({
      account: requested,
      scraper,
      now: () => NOW,
      siteFreezeDays: 14,
    });

    expect(result).toMatchObject({ pages: 1, errors: 0, requests: 2 });
    expect(mocks.findAccounts).not.toHaveBeenCalled();
    expect(scraper.resolve).toHaveBeenCalledWith("requested");
    expect(scraper.posts).toHaveBeenCalledWith(
      "requested-page",
      null,
      undefined,
    );
    expect(mocks.tx.$queryRaw.mock.calls.flat().join(" ")).not.toContain(
      "second",
    );
  });

  it("counts only pages whose checkpoint CAS was saved", async () => {
    const requested = {
      ...account(),
      boostedFeedSyncState: state() as never,
    };
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: { ...state(), revision: 99 },
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    await expect(refreshBoostedFeedAccount({
      account: requested,
      scraper,
      now: () => NOW,
      siteFreezeDays: 14,
    })).resolves.toMatchObject({ pages: 0, requests: 1 });
  });

  it("honors cadence normally but force refreshes the exact account", async () => {
    const future = {
      ...state(),
      nextSyncAt: "2026-09-07T14:00:00.000Z",
    };
    const requested = { ...account(), boostedFeedSyncState: future };
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: future,
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: requested,
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
      }),
    ).resolves.toMatchObject({ pages: 0, skipped: true, requests: 0 });
    expect(scraper.posts).not.toHaveBeenCalled();

    await expect(
      refreshBoostedFeedAccount({
        account: requested,
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        force: true,
      }),
    ).resolves.toMatchObject({ pages: 1, skipped: false, requests: 1 });
    expect(scraper.posts).toHaveBeenCalledWith("123", null, undefined);
  });

  it("force bypasses cadence but never an active provider Retry-After", async () => {
    const retrying = {
      ...state(),
      nextSyncAt: "2026-09-07T08:02:00.000Z",
      retryAfterAt: "2026-09-07T08:02:00.000Z",
    };
    const requested = { ...account(), boostedFeedSyncState: retrying };
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: retrying,
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: requested,
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        force: true,
      }),
    ).resolves.toMatchObject({ pages: 0, skipped: true, requests: 0 });
    expect(scraper.posts).not.toHaveBeenCalled();

    await expect(
      refreshBoostedFeedAccount({
        account: requested,
        scraper,
        now: () => new Date("2026-09-07T08:02:01.000Z"),
        siteFreezeDays: 14,
        force: true,
      }),
    ).resolves.toMatchObject({ pages: 1, skipped: false, requests: 1 });
  });

  it("preserves cursor and Retry-After when the exact account fails", async () => {
    const saved = { ...state(), cursor: "resume", revision: 1 };
    const requested = { ...account(), boostedFeedSyncState: saved };
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: saved,
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi
        .fn()
        .mockRejectedValue(new BoostedFeedScraperError("rate-limit", 120000)),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: requested,
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        force: true,
      }),
    ).resolves.toMatchObject({
      pages: 0,
      errors: 1,
      requests: 1,
      status: "rate-limit",
    });
    expect(
      mocks.tx.connectedAccount.update.mock.calls[0][0].data
        .boostedFeedSyncState,
    ).toMatchObject({
      cursor: "resume",
      nextSyncAt: "2026-09-07T08:02:00.000Z",
      retryAfterAt: "2026-09-07T08:02:00.000Z",
    });
  });

  it("respects both page and request budgets for one account", async () => {
    let checkpoint: unknown = null;
    mocks.tx.connectedAccount.findUnique.mockImplementation(() =>
      Promise.resolve({ boostedFeedSyncState: checkpoint }),
    );
    mocks.tx.connectedAccount.update.mockImplementation(({ data }: any) => {
      checkpoint = data.boostedFeedSyncState;
      return Promise.resolve({});
    });
    let cursor = 0;
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi
        .fn()
        .mockImplementation(async () => ({
          posts: [],
          cursor: `next-${++cursor}`,
        })),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: account(),
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        maxPages: 4,
        maxRequests: 3,
      }),
    ).resolves.toMatchObject({ pages: 2, requests: 3, errors: 0 });
    expect(scraper.posts).toHaveBeenCalledTimes(2);
  });

  it.each([
    { maxPages: Number.NaN, maxRequests: 5 },
    { maxPages: Number.POSITIVE_INFINITY, maxRequests: 5 },
    { maxPages: 4, maxRequests: Number.NaN },
    { maxPages: 4, maxRequests: Number.POSITIVE_INFINITY },
    { maxPages: -1, maxRequests: 5 },
    { maxPages: 4, maxRequests: -1 },
  ])("fails closed for a non-finite or negative budget: %o", async (budget) => {
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: account(),
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        ...budget,
      }),
    ).resolves.toMatchObject({ pages: 0, requests: 0, skipped: true });
    expect(scraper.resolve).not.toHaveBeenCalled();
    expect(scraper.posts).not.toHaveBeenCalled();
  });

  it("floors fractional budgets before making provider requests", async () => {
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: "next" }),
    };

    await expect(
      refreshBoostedFeedAccount({
        account: account(),
        scraper,
        now: () => NOW,
        siteFreezeDays: 14,
        maxPages: 1.9,
        maxRequests: 2.9,
      }),
    ).resolves.toMatchObject({ pages: 1, requests: 2 });
    expect(scraper.posts).toHaveBeenCalledTimes(1);
  });
});
describe("page write invariants", () => {
  it("commits posts, initial history and checkpoint inside the same transaction", async () => {
    await persist();
    expect(mocks.pay).toHaveBeenCalledWith("account", mocks.tx);
    expect(mocks.snapshot).toHaveBeenCalledWith(
      "new",
      { views: 150, likes: 10, comments: null },
      mocks.tx,
    );
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledTimes(1);
  });
  it("scopes the old-row freeze to the account platform", async () => {
    await persist();
    expect(mocks.tx.platformPost.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        connectedAccountId: "account",
        platform: "TIKTOK",
        viewsFrozen: false,
      }),
      data: { viewsFrozen: true },
    });
  });
  it("fails closed when another platform owns the same native post id", async () => {
    mocks.tx.platformPost.createMany.mockResolvedValueOnce({ count: 0 });
    mocks.tx.platformPost.findFirst.mockResolvedValueOnce(null);

    await expect(persist()).rejects.toMatchObject({ kind: "payload" });

    expect(mocks.tx.platformPost.findFirst).toHaveBeenCalledWith({
      where: {
        connectedAccountId: "account",
        platform: "TIKTOK",
        platformPostId: "reel",
      },
      select: { id: true, platform: true },
    });
    expect(mocks.tx.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });
  it("does not checkpoint after snapshot failure", async () => {
    mocks.snapshot.mockRejectedValueOnce(new Error("snapshot unavailable"));
    await expect(persist()).rejects.toThrow("snapshot unavailable");
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });
  it("refuses detached, rebound or unboosted accounts after provider fetch", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);
    expect(await persist()).toMatchObject({ saved: false });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });
  it("revalidates a PFM bridge source under the target write lock", async () => {
    mocks.tx.connectedAccount.findFirst.mockResolvedValue(null);
    expect(await persist({
      trustedSource: {
        id: "source",
        userId: "owner",
        platform: "TIKTOK",
        platformUserId: "native-user",
        providerAccountId: "sa_1",
      },
    })).toMatchObject({ saved: false });
    expect(mocks.tx.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "source",
        userId: "owner",
        platformUserId: "native-user",
        providerAccountId: "sa_1",
        provider: "POST_FOR_ME",
        disconnectedAt: null,
      }),
      select: { id: true },
    });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("refuses stale checkpoints written by another worker", async () => {
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: { ...state(), revision: 2 },
    });
    expect(await persist()).toMatchObject({ saved: false });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("refreshes existing permalink/source ID match without creating another earning row", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored());
    await persist();
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.update).toHaveBeenCalledWith({
      where: { id: "stored" },
      data: {
        viewCount: 200,
        likeCount: 20,
        commentCount: 5,
        shareCount: 7,
        viewsSyncedAt: NOW,
      },
    });
  });
  it.each([
    { viewsFrozen: true },
    { excludeFromEarnings: true },
    { markedIrrelevantAt: NOW },
    {
      scheduledPostTarget: {
        scheduledPost: { premiumRail: false, publishHandoff: null },
      },
    },
  ])(
    "preserves frozen/excluded/irrelevant/normal rail rows",
    async (overrides) => {
      mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored", platform: "TIKTOK" }]);
      mocks.tx.platformPost.findUnique.mockResolvedValue(stored(overrides));
      await persist();
      expect(mocks.tx.platformPost.update).not.toHaveBeenCalled();
    },
  );
  it("never stamps an unavailable view count as a fresh zero", async () => {
    const incoming = page();
    incoming.posts[0].views = null;
    await persist({ page: incoming });
    expect(
      mocks.tx.platformPost.createMany.mock.calls[0][0].data[0],
    ).toMatchObject({ viewsSyncedAt: null });
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});

describe("roster fairness and provider boundaries", () => {
  it("bounds due PFM account attempts even when no bridge checkpoint saves", async () => {
    const due = {
      ...state(), platform: "INSTAGRAM" as const, pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00Z",
    };
    const boosted = Array.from({ length: 20 }, (_, index) => ({
      ...account(), id: `boosted-${index}`, platform: "INSTAGRAM" as const,
      boostedFeedSyncState: due,
    }));
    const source = { ...pfmAccount(), platform: "INSTAGRAM" as const };
    mocks.findAccounts.mockResolvedValueOnce(boosted);
    for (let index = 0; index < 11; index++)
      mocks.findAccounts.mockResolvedValueOnce([source]);
    mocks.syncPfm.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true, observedAt: NOW.toISOString(),
        platformPostIds: [], refreshedPlatformPostIds: [],
      },
    });
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: { ...due, revision: 99 },
    });
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 }))
      .resolves.toMatchObject({ pages: 0 });

    // maxPages=1 gives an 11-attempt safety budget. The roster query plus
    // exactly 11 bounded counterpart lookups must terminate the pass.
    expect(mocks.findAccounts).toHaveBeenCalledTimes(12);
    expect(scraper.posts).not.toHaveBeenCalled();
  });

  it("rotates a failed PFM lookup so a later due account is serviced", async () => {
    const due = {
      ...state(), platform: "INSTAGRAM" as const, pageId: "native-ig",
      nextSyncAt: "2026-09-07T07:00:00Z",
    };
    const first = {
      ...account(), id: "first", platform: "INSTAGRAM" as const,
      boostedFeedSyncState: due,
    };
    const second = { ...first, id: "second" };
    const source = { ...pfmAccount(), platform: "INSTAGRAM" as const };
    mocks.findAccounts
      .mockResolvedValueOnce([first, second])
      .mockRejectedValueOnce(new Error("identity lookup unavailable"))
      .mockResolvedValueOnce([source]);
    mocks.syncPfm.mockResolvedValue({
      synced: 0, errors: 0,
      feedCoverage: {
        complete: true, observedAt: NOW.toISOString(),
        platformPostIds: [], refreshedPlatformPostIds: [],
      },
    });
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: due,
    });
    const scraper = {
      platform: "INSTAGRAM" as const,
      resolve: vi.fn(),
      posts: vi.fn(),
    };

    await expect(runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 }))
      .resolves.toMatchObject({ pages: 1, errors: 1 });

    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: "first" },
      data: { updatedAt: NOW },
    });
    expect(mocks.syncPfm).toHaveBeenCalledTimes(1);
    expect(scraper.posts).not.toHaveBeenCalled();
  });

  it("bounds a large account to four pages and continues to the next handle", async () => {
    let checkpoint: unknown = null;
    mocks.findAccounts.mockResolvedValue([
      account(),
      { ...account(), id: "second", username: "second" },
    ]);
    mocks.tx.connectedAccount.findUnique.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve({
          boostedFeedSyncState: where.id === "account" ? checkpoint : null,
        }),
    );
    mocks.tx.connectedAccount.update.mockImplementation(
      ({ where, data }: any) => {
        if (where.id === "account") checkpoint = data.boostedFeedSyncState;
        return Promise.resolve({});
      },
    );
    let n = 0;
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi
        .fn()
        .mockImplementation(async () => ({ posts: [], cursor: `next-${++n}` })),
    };
    await runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 5 });
    expect(scraper.resolve).toHaveBeenCalledTimes(2);
    expect(scraper.posts).toHaveBeenCalledTimes(5);
    expect(mocks.findAccounts.mock.calls[0][0].orderBy).toEqual([
      { updatedAt: "asc" },
      { id: "asc" },
    ]);
  });
  it("does not turn a malformed resolver response into completion or starve the next account", async () => {
    mocks.findAccounts.mockResolvedValue([
      account(),
      { ...account(), id: "second", username: "second" },
    ]);
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi
        .fn()
        .mockRejectedValueOnce(new BoostedFeedScraperError("payload"))
        .mockResolvedValue("123"),
      posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }),
    };
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW }),
    ).toMatchObject({ errors: 1, pages: 1 });
    expect(mocks.tx.connectedAccount.update.mock.calls[0][0]).toEqual({
      where: { id: "account" },
      data: { updatedAt: NOW },
    });
  });
  it("selects only live PARTNER accounts on unarchived boosted campaigns", async () => {
    mocks.findAccounts.mockResolvedValue([]);
    await runBoostedFeedRefresh({
      scraper: { platform: "TIKTOK", resolve: vi.fn(), posts: vi.fn() },
      now: () => NOW,
    });
    expect(mocks.findAccounts.mock.calls[0][0].where).toEqual({
      platform: "TIKTOK",
      provider: "PARTNER",
      disconnectedAt: null,
      campaign: { is: { fulfilment: "BOOSTED", archivedAt: null } },
    });
  });
});
