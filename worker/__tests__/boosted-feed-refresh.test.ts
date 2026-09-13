import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(),
    connectedAccount: { findUnique: vi.fn(), update: vi.fn() },
    platformPost: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  findAccounts: vi.fn(),
  transaction: vi.fn(),
  snapshot: vi.fn(),
  pay: vi.fn(),
  mirror: vi.fn(),
  settings: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: mocks.findAccounts },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: mocks.settings,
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
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(mocks.tx),
  );
  mocks.tx.$queryRaw.mockResolvedValue([{ id: "account" }]);
  mocks.tx.connectedAccount.findUnique.mockResolvedValue({
    boostedFeedSyncState: null,
  });
  mocks.tx.connectedAccount.update.mockResolvedValue({});
  mocks.tx.platformPost.findMany.mockResolvedValue([]);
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
  it("refuses stale checkpoints written by another worker", async () => {
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({
      boostedFeedSyncState: { ...state(), revision: 2 },
    });
    expect(await persist()).toMatchObject({ saved: false });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("refreshes existing permalink/source ID match without creating another earning row", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored" }]);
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
      mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored" }]);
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
