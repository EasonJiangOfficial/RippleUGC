import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { makeTestPrisma } from "./db";
const failure = vi.hoisted(() => ({ snapshot: false }));
vi.mock("@/lib/prisma", async () => ({
  prisma: (await import("./db")).makeTestPrisma(),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: async () => ({ viewFreezeDays: 14 }),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: async (items: unknown[]) =>
    items.map(() => ({ url: null, durable: false })),
  platformPostThumbnailFields: () => ({
    mediaUrl: null,
    thumbnailMirroredAt: null,
  }),
}));
vi.mock("@/lib/analytics/view-snapshots", async (original) => {
  const real =
    await original<typeof import("@/lib/analytics/view-snapshots")>();
  return {
    ...real,
    appendViewSnapshot: async (
      ...args: Parameters<typeof real.appendViewSnapshot>
    ) => {
      if (failure.snapshot) throw new Error("injected snapshot failure");
      return real.appendViewSnapshot(...args);
    },
  };
});
import { prisma as workerDb } from "@/lib/prisma";
import {
  persistBoostedFeedPage,
  refreshBoostedFeedAccount,
  runBoostedFeedRefresh,
  type BoostedFeedSyncState,
} from "@/lib/sync/boosted-feed-refresh";
import { subDays } from "date-fns";
import type { BoostedFeedPostPage } from "@/lib/scrape/boosted-public-feed";
const db = makeTestPrisma();
const NOW = new Date("2026-09-07T08:00:00Z");
const prefix = `fb-race-${process.pid}-${Date.now()}`;
let counter = 0;
const users: string[] = [];
async function fixture(trackingOnly = false) {
  const id = `${prefix}-${++counter}`;
  users.push(id);
  await db.user.create({
    data: { id, email: `${id}@ripple.test`, role: "CREATOR" },
  });
  const campaign = await db.campaign.create({
    data: {
      userId: id,
      name: "BoostedFeed test deal",
      fulfilment: trackingOnly ? "NORMAL" : "BOOSTED",
      paymentPerVideo: 3,
    },
  });
  const account = await db.connectedAccount.create({
    data: {
      userId: id,
      campaignId: campaign.id,
      platform: "TIKTOK",
      provider: trackingOnly ? "PUBLIC_HANDLE" : "PARTNER",
      username: "sample",
      platformUserId: "partner:sample",
      accessToken: "",
    },
    include: { campaign: { select: { viewFreezeDays: true } } },
  });
  const state: BoostedFeedSyncState = {
    v: 1,
    platform: "TIKTOK",
    campaignId: campaign.id,
    handle: "sample",
    pageId: "123",
    phase: "history",
    cursor: null,
    previousCursor: null,
    startDate: null,
    completedAt: null,
    nextSyncAt: NOW.toISOString(),
    revision: 0,
  };
  return { account: { ...account, platform: "TIKTOK" as const }, state };
}
function page(id = "100", cursor: string | null = null): BoostedFeedPostPage {
  return {
    cursor,
    posts: [
      {
        id,
        sourceId: `source-${id}`,
        url: `https://www.facebook.com/reel/${id}/`,
        postedAt: NOW,
        caption: null,
        thumbnail: null,
        mediaType: "VIDEO",
        views: 150,
        likes: 10,
        comments: 2,
        shares: null,
      },
    ],
  };
}
beforeAll(async () => db.$connect());
beforeEach(() => {
  failure.snapshot = false;
});
afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
  await workerDb.$disconnect();
});
describe("BoostedFeed page transaction against disposable Postgres", () => {
  it("refreshes recent tracking posts without consuming the history checkpoint", async () => {
    const { account, state } = await fixture(true);
    const history = { ...state, cursor: "history-cursor", revision: 4 };
    await db.connectedAccount.update({
      where: { id: account.id },
      data: { boostedFeedSyncState: history },
    });
    await db.campaign.update({
      where: { id: account.campaignId! }, data: { viewFreezeDays: 30 },
    });
    const cutoff = subDays(NOW, 31);
    const stillEarning = new Date(cutoff.getTime() + 60 * 60_000);
    const old = new Date(cutoff.getTime() - 1);
    const historical = await db.platformPost.create({
      data: {
        connectedAccountId: account.id, platform: "TIKTOK", platformPostId: "old-stored",
        postedAt: old, viewCount: 23, viewsSyncedAt: old,
      },
    });
    const posts = vi.fn()
      .mockResolvedValueOnce({
        cursor: "recent-page-2",
        posts: [
          { ...page("old-new").posts[0], postedAt: old },
          // Even a provider re-dating a known historical row cannot refresh it.
          page("old-stored").posts[0],
        ],
      })
      .mockResolvedValueOnce({ cursor: null, posts: [{ ...page("boundary").posts[0], postedAt: stillEarning }] });
    const resolve = vi.fn();
    const result = await refreshBoostedFeedAccount({
      account: { ...account, campaign: { viewFreezeDays: 30 }, boostedFeedSyncState: history },
      scraper: { platform: "TIKTOK", resolve, posts },
      siteFreezeDays: 7,
      orgRefreshAt: NOW,
      now: () => NOW,
      force: true,
    });

    expect(result).toMatchObject({ pages: 2, discovered: 1, updated: 0, errors: 0 });
    expect(resolve).not.toHaveBeenCalled();
    expect(posts.mock.calls).toEqual([
      [state.pageId, null, cutoff.toISOString().slice(0, 10), cutoff],
      [state.pageId, "recent-page-2", cutoff.toISOString().slice(0, 10), cutoff],
    ]);
    expect(await db.platformPost.findUniqueOrThrow({ where: { id: historical.id } }))
      .toMatchObject({ viewCount: 23, viewsSyncedAt: old, viewsFrozen: false });
    expect((await db.platformPost.findMany({
      where: { connectedAccountId: account.id }, orderBy: { postedAt: "asc" },
    })).map((post) => [post.platformPostId, post.viewCount, post.viewsFrozen])).toEqual([
      ["old-stored", 23, false], ["boundary", 150, false],
    ]);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: account.id } })).boostedFeedSyncState)
      .toEqual(history);
  });

  it("eight concurrent retries create one post, one snapshot and one checkpoint", async () => {
    const f = await fixture();
    const args = {
      ...f,
      expected: null,
      page: page(),
      now: NOW,
      siteFreezeDays: 14,
    };
    const result = await Promise.all(
      Array.from({ length: 8 }, () => persistBoostedFeedPage(args)),
    );
    expect(result.filter((r) => r.saved)).toHaveLength(1);
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(1);
    expect(
      await db.postViewSnapshot.count({
        where: { platformPost: { connectedAccountId: f.account.id } },
      }),
    ).toBe(1);
    const row = await db.platformPost.findFirstOrThrow({
      where: { connectedAccountId: f.account.id },
    });
    expect(Number(row.paymentPerVideoSnapshot)).toBe(3);
    const checkpoint = (
      await db.connectedAccount.findUniqueOrThrow({
        where: { id: f.account.id },
      })
    ).boostedFeedSyncState as unknown as BoostedFeedSyncState;
    expect(checkpoint).toMatchObject({
      revision: 1,
      phase: "refresh",
      completedAt: NOW.toISOString(),
    });
  });
  it("snapshot failure rolls back post and cursor, then retry completes once", async () => {
    const f = await fixture();
    const args = {
      ...f,
      expected: null,
      page: page(),
      now: NOW,
      siteFreezeDays: 14,
    };
    failure.snapshot = true;
    await expect(persistBoostedFeedPage(args)).rejects.toThrow(
      "injected snapshot failure",
    );
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(0);
    expect(
      (
        await db.connectedAccount.findUniqueOrThrow({
          where: { id: f.account.id },
        })
      ).boostedFeedSyncState,
    ).toBeNull();
    failure.snapshot = false;
    expect(await persistBoostedFeedPage(args)).toMatchObject({
      saved: true,
      discovered: 1,
    });
    expect(
      await db.postViewSnapshot.count({
        where: { platformPost: { connectedAccountId: f.account.id } },
      }),
    ).toBe(1);
  });
  it("rejects unboosting or detach between the scrape and write", async () => {
    const f = await fixture();
    await db.campaign.update({
      where: { id: f.account.campaignId! },
      data: { fulfilment: "NORMAL" },
    });
    expect(
      await persistBoostedFeedPage({
        ...f,
        expected: null,
        page: page(),
        now: NOW,
        siteFreezeDays: 14,
      }),
    ).toMatchObject({ saved: false });
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(0);
    await db.campaign.update({
      where: { id: f.account.campaignId! },
      data: { fulfilment: "BOOSTED" },
    });
    await db.connectedAccount.update({
      where: { id: f.account.id },
      data: { disconnectedAt: NOW },
    });
    expect(
      await persistBoostedFeedPage({
        ...f,
        expected: null,
        page: page(),
        now: NOW,
        siteFreezeDays: 14,
      }),
    ).toMatchObject({ saved: false });
  });
  it("rejects ownership transfer after provider fetch", async () => {
    const f = await fixture();
    const other = await fixture();
    await db.connectedAccount.delete({ where: { id: other.account.id } });
    await db.connectedAccount.update({
      where: { id: f.account.id },
      data: { userId: other.account.userId },
    });
    expect(
      await persistBoostedFeedPage({
        ...f,
        expected: null,
        page: page(),
        now: NOW,
        siteFreezeDays: 14,
      }),
    ).toMatchObject({ saved: false });
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(0);
  });
  it("uses the existing reel row and keeps concurrently higher stored metrics", async () => {
    const f = await fixture();
    const row = await db.platformPost.create({
      data: {
        connectedAccountId: f.account.id,
        platform: "TIKTOK",
        platformPostId: "100",
        permalinkUrl: page().posts[0].url,
        postedAt: NOW,
        viewCount: 300,
        likeCount: 20,
        commentCount: 5,
      },
    });
    expect(
      await persistBoostedFeedPage({
        ...f,
        expected: null,
        page: page(),
        now: NOW,
        siteFreezeDays: 14,
      }),
    ).toMatchObject({ discovered: 0, updated: 1 });
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(1);
    expect(
      await db.platformPost.findUniqueOrThrow({ where: { id: row.id } }),
    ).toMatchObject({ viewCount: 300, likeCount: 20, commentCount: 5 });
  });
  it("resumes beyond a bounded first pass and only finishes on the terminal page", async () => {
    const f = await fixture();
    // Hide earlier fixtures from the worker's roster; their own rows remain for cleanup.
    await db.connectedAccount.updateMany({
      where: { id: { not: f.account.id }, userId: { in: users } },
      data: { disconnectedAt: NOW },
    });
    const scraper = {
      platform: "TIKTOK" as const,
      resolve: vi.fn().mockResolvedValue("123"),
      posts: vi
        .fn()
        .mockResolvedValueOnce(page("100", "page2"))
        .mockResolvedValueOnce(page("200", null)),
    };
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 }),
    ).toMatchObject({ pages: 1, discovered: 1 });
    expect(
      (
        await db.connectedAccount.findUniqueOrThrow({
          where: { id: f.account.id },
        })
      ).boostedFeedSyncState,
    ).toMatchObject({ cursor: "page2", completedAt: null });
    expect(
      await runBoostedFeedRefresh({ scraper, now: () => NOW, maxPages: 1 }),
    ).toMatchObject({ pages: 1, discovered: 1 });
    expect(scraper.posts).toHaveBeenLastCalledWith("123", "page2", undefined);
    expect(
      await db.platformPost.count({
        where: { connectedAccountId: f.account.id },
      }),
    ).toBe(2);
    expect(
      (
        await db.connectedAccount.findUniqueOrThrow({
          where: { id: f.account.id },
        })
      ).boostedFeedSyncState,
    ).toMatchObject({ cursor: null, completedAt: NOW.toISOString() });
  });
});
