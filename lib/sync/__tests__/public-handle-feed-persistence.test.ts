/**
 * The shared public-feed engine, generalised for tracking-only accounts
 * (provider PUBLIC_HANDLE, added by username): the per-write lock admits them on
 * a normal deal or on no deal, and a page lands as PlatformPost +
 * PostViewSnapshot under the account with the login-sync pay snapshot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(),
    connectedAccount: { findUnique: vi.fn(), update: vi.fn() },
    platformPost: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  transaction: vi.fn(),
  pay: vi.fn(),
  snapshot: vi.fn(),
  mirror: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { $transaction: mocks.transaction, connectedAccount: { findMany: vi.fn() } },
}));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: vi.fn() }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({ loadCampaignPaySnapshot: mocks.pay }));
vi.mock("@/lib/analytics/view-snapshots", () => ({ appendViewSnapshot: mocks.snapshot }));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: mocks.mirror,
  platformPostThumbnailFields: () => ({ mediaUrl: null, thumbnailMirroredAt: null }),
}));
vi.mock("@/lib/capacity/instrument", () => ({
  meterRapidApiRequest: vi.fn(),
  captureRapidApiHeaders: vi.fn(),
}));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));

import {
  persistBoostedFeedPage,
  readBoostedFeedSyncState,
  refreshBoostedFeedAccount,
  type BoostedFeedSyncState,
} from "@/lib/sync/boosted-feed-refresh";
import type { BoostedFeedPostPage } from "@/lib/scrape/boosted-public-feed";

const NOW = new Date("2026-11-03T12:00:00Z");
const handle = (over: Record<string, unknown> = {}) => ({
  platform: "TIKTOK" as const,
  id: "acct-handle",
  userId: "student",
  username: "maya.posts",
  campaignId: "deal-1" as string | null,
  boostedFeedSyncState: null,
  campaign: { viewFreezeDays: null },
  ...over,
});
const state = (campaignId: string | null = "deal-1"): BoostedFeedSyncState => ({
  v: 1,
  platform: "TIKTOK",
  campaignId,
  handle: "maya.posts",
  pageId: "sec-uid",
  phase: "history",
  cursor: null,
  previousCursor: null,
  startDate: null,
  completedAt: null,
  nextSyncAt: NOW.toISOString(),
  revision: 0,
});
const page = (views: number | null = 150): BoostedFeedPostPage => ({
  cursor: null,
  posts: [
    {
      id: "7300000000000000001",
      sourceId: "7300000000000000001",
      url: "https://www.tiktok.com/@maya.posts/video/7300000000000000001",
      postedAt: NOW,
      caption: "day 3",
      thumbnail: null,
      mediaType: "VIDEO",
      views,
      likes: 10,
      comments: 2,
      shares: 1,
    },
  ],
});
const PAY = {
  paymentPerVideoSnapshot: new Prisma.Decimal("2.50"),
  basePayMinViewsSnapshot: 1000,
  viewBonusesSnapshot: Prisma.JsonNull,
  viewBonusModeSnapshot: "REPLACE",
  cpmRateSnapshot: new Prisma.Decimal("1.20"),
  cpmViewUnitSnapshot: 1000,
  cpmCapViewsSnapshot: null,
  cpmTiersSnapshot: Prisma.JsonNull,
  cpmModeSnapshot: "ADD",
  cpmMinViewsSnapshot: null,
  tierEvaluationModeSnapshot: "PER_VIDEO",
};
/** Each $queryRaw call rendered as one Prisma.Sql (nested fragments flattened). */
const rawCalls = () =>
  mocks.tx.$queryRaw.mock.calls.map(([strings, ...values]) =>
    Prisma.sql(strings as TemplateStringsArray, ...values),
  );
const persist = (over: Record<string, unknown> = {}) =>
  persistBoostedFeedPage({
    account: handle(),
    expected: null,
    state: state(),
    page: page(),
    now: NOW,
    siteFreezeDays: 14,
    autoRefreshHour: 6,
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mocks.tx));
  mocks.tx.$queryRaw.mockResolvedValue([{ id: "acct-handle" }]);
  mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFeedSyncState: null });
  mocks.tx.connectedAccount.update.mockResolvedValue({});
  mocks.tx.platformPost.findMany.mockResolvedValue([]);
  mocks.tx.platformPost.findFirst.mockResolvedValue({ id: "new-post", platform: "TIKTOK" });
  mocks.tx.platformPost.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.platformPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.platformPost.update.mockResolvedValue({});
  mocks.pay.mockResolvedValue({ campaignViewFreezeDays: null, ...PAY });
  mocks.mirror.mockResolvedValue([{}]);
  mocks.snapshot.mockResolvedValue(undefined);
});

describe("per-write lock (eligibility)", () => {
  it("admits PUBLIC_HANDLE on no deal or a non-BOOSTED, non-brand-sponsored deal, PARTNER only on BOOSTED, never a login row", async () => {
    await persist();
    const lock = rawCalls().find((q) => q.text.includes('FROM "ConnectedAccount" a'))!;
    const text = lock.text.replace(/\s+/g, " ");
    expect(text).toContain('a."disconnectedAt" IS NULL');
    expect(text).toContain(`a."accessToken" = ''`);
    expect(text).toContain(`(a."provider" = 'PARTNER' AND c."fulfilment" = 'BOOSTED' AND c."archivedAt" IS NULL)`);
    expect(text).toMatch(
      /a\."provider" = \$\d+ AND \(a\."campaignId" IS NULL OR \(c\."fulfilment" <> 'BOOSTED' AND \(c\."brandId" IS NULL OR b\."orgType" = 'COMMUNITY'\)\)\)/,
    );
    // Never on a brand-sponsored deal: the brand org is joined to tell them apart.
    expect(text).toContain('LEFT JOIN "User" b ON b."id" = c."brandId"');
    expect(lock.values).toContain("PUBLIC_HANDLE");
    expect(text).toContain("FOR UPDATE OF a");
  });

  it("a deal-bound account pins its campaign first, then matches that exact binding", async () => {
    await persist();
    const [campaignLock, accountLock] = rawCalls();
    expect(campaignLock.text).toContain('FROM "Campaign" WHERE id=');
    expect(campaignLock.values).toEqual(["deal-1"]);
    expect(accountLock.text).toMatch(/a\."campaignId" = \$\d+/);
    expect(accountLock.values).toContain("deal-1");
  });

  it("an unbound account pins no campaign and requires campaignId IS NULL", async () => {
    await persist({ account: handle({ campaignId: null }), state: state(null) });
    const calls = rawCalls();
    expect(calls.some((q) => q.text.includes('FROM "Campaign" WHERE'))).toBe(false);
    const lock = calls.find((q) => q.text.includes('FROM "ConnectedAccount" a'))!;
    expect(lock.text.replace(/\s+/g, " ")).toContain('AND a."campaignId" IS NULL AND a."userId"');
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledTimes(1);
  });

  it("a refused lock (disconnected, PARTNER off BOOSTED, login row) writes nothing", async () => {
    mocks.tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("").includes('"ConnectedAccount" a') ? [] : [{ id: "deal-1" }],
    );
    await expect(persist()).resolves.toMatchObject({ saved: false });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});

describe("persistence under the account", () => {
  it("a new post is a PlatformPost under the account with the login-sync pay snapshot, plus a view snapshot", async () => {
    await expect(persist()).resolves.toMatchObject({ saved: true, discovered: 1 });
    expect(mocks.pay).toHaveBeenCalledWith("acct-handle", mocks.tx);
    const row = mocks.tx.platformPost.createMany.mock.calls[0][0].data[0];
    expect(row).toMatchObject({
      connectedAccountId: "acct-handle",
      platform: "TIKTOK",
      platformPostId: "7300000000000000001",
      viewCount: 150,
      likeCount: 10,
      commentCount: 2,
      shareCount: 1,
      viewsFrozen: false,
      viewsSyncedAt: NOW,
      ...PAY,
    });
    // campaignViewFreezeDays is a ride-along, never a PlatformPost column.
    expect(row).not.toHaveProperty("campaignViewFreezeDays");
    expect(mocks.snapshot).toHaveBeenCalledWith(
      "new-post",
      { views: 150, likes: 10, comments: 2 },
      mocks.tx,
    );
    // The checkpoint commits in the same transaction.
    expect(mocks.tx.connectedAccount.update.mock.calls[0][0]).toMatchObject({
      where: { id: "acct-handle" },
      data: { boostedFeedSyncState: { campaignId: "deal-1", phase: "refresh", revision: 1 } },
    });
  });

  const stored = {
    id: "stored",
    connectedAccountId: "acct-handle",
    platform: "TIKTOK",
    viewCount: 200,
    likeCount: 20,
    commentCount: 5,
    shareCount: 7,
    postedAt: NOW,
    caption: "day 3",
    viewsFrozen: false,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    scheduledPostTarget: null,
  };

  it("counts only move up: a lower public read never lowers a stored count", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored);
    await expect(persist()).resolves.toMatchObject({ saved: true, updated: 1 });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.update).toHaveBeenCalledWith({
      where: { id: "stored" },
      data: { viewCount: 200, likeCount: 20, commentCount: 5, shareCount: 7, viewsSyncedAt: NOW },
    });
    expect(mocks.snapshot).toHaveBeenCalledWith("stored", { views: 200, likes: 20, comments: 5 }, mocks.tx);
  });

  it("fills a caption stored empty (YouTube rows before the title fix), never overwrites a real one", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue({ ...stored, caption: "" });
    await persist();
    expect(mocks.tx.platformPost.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "stored" }, data: expect.objectContaining({ caption: "day 3" }) }),
    );
    mocks.tx.platformPost.update.mockClear();
    mocks.tx.platformPost.findUnique.mockResolvedValue({ ...stored, caption: "the creator's own words" });
    await persist();
    expect(mocks.tx.platformPost.update.mock.calls[0][0].data).not.toHaveProperty("caption");
  });

  it("a higher public read raises the stored count and snapshots it", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored", platform: "TIKTOK" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored);
    await persist({ page: page(900) });
    expect(mocks.tx.platformPost.update.mock.calls[0][0].data).toMatchObject({ viewCount: 900 });
    expect(mocks.snapshot).toHaveBeenCalledWith("stored", { views: 900, likes: 20, comments: 5 }, mocks.tx);
  });
});

describe("unbound checkpoints", () => {
  it("a checkpoint may carry campaignId null; any other non-string is corrupt", () => {
    expect(readBoostedFeedSyncState(state(null))).toMatchObject({ campaignId: null });
    expect(() => readBoostedFeedSyncState({ ...state(), campaignId: 5 })).toThrow();
  });

  it("an unbound account is scanned, not skipped", async () => {
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("sec-uid"),
      posts: vi.fn().mockResolvedValue(page()),
    };
    const result = await refreshBoostedFeedAccount({
      account: handle({ campaignId: null }),
      scraper,
      siteFreezeDays: 14,
      now: () => NOW,
    });
    expect(result).toMatchObject({ skipped: false, pages: 1, requests: 2, status: "ok" });
    expect(scraper.resolve).toHaveBeenCalledWith("maya.posts");
    expect(mocks.tx.connectedAccount.update.mock.calls[0][0].data.boostedFeedSyncState).toMatchObject({
      campaignId: null,
      handle: "maya.posts",
    });
  });

  it("a history scan that failed last run becomes a recent scan: the newest page syncs, the stuck page is not retried", async () => {
    // @meer.builds Instagram, 2026-11-05..07: stuck on page 2 of its first scan.
    const stuck = {
      ...state(),
      cursor: "deep-page-2",
      previousCursor: null,
      revision: 1,
      nextSyncAt: new Date(NOW.getTime() - 60_000).toISOString(),
      retryAfterAt: new Date(NOW.getTime() - 60_000).toISOString(),
    };
    // The stored checkpoint is the stuck one (the save step compares against it).
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFeedSyncState: stuck });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn(),
      posts: vi.fn().mockResolvedValue(page()),
    };
    const result = await refreshBoostedFeedAccount({
      account: handle({ boostedFeedSyncState: stuck }),
      scraper,
      siteFreezeDays: 14,
      now: () => NOW,
    });
    expect(result).toMatchObject({ skipped: false, pages: 1, status: "ok" });
    // From the top (cursor null) within the freeze window, never the stuck cursor.
    expect(scraper.posts).toHaveBeenCalledTimes(1);
    const [pageId, cursor, startDate] = scraper.posts.mock.calls[0];
    expect(pageId).toBe("sec-uid");
    expect(cursor).toBeNull();
    expect(startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(mocks.tx.connectedAccount.update.mock.calls[0][0].data.boostedFeedSyncState).toMatchObject({ phase: "refresh" });
  });

  it("a history scan with no failure keeps paging its own cursor", async () => {
    const healthy = { ...state(), cursor: "page-2", revision: 1, nextSyncAt: new Date(NOW.getTime() - 60_000).toISOString(), retryAfterAt: null };
    const scraper = { platform: "TIKTOK" as const, resolve: vi.fn(), posts: vi.fn().mockResolvedValue(page()) };
    await refreshBoostedFeedAccount({
      account: handle({ boostedFeedSyncState: healthy }),
      scraper,
      siteFreezeDays: 14,
      now: () => NOW,
    });
    expect(scraper.posts.mock.calls[0][1]).toBe("page-2");
  });
});
