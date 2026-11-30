/**
 * A history cursor whose page keeps failing must not starve fresh posts
 * (@meer.builds, 2026-11-05: only page 1 was ever stored, page 2 failed every
 * run, no newer post synced), and an empty stored caption is filled on update.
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
  refreshBoostedFeedAccount,
  type BoostedFeedSyncState,
} from "@/lib/sync/boosted-feed-refresh";
import { BoostedFeedScraperError, type BoostedFeedPostPage } from "@/lib/scrape/boosted-public-feed";

const NOW = new Date("2026-11-07T12:00:00Z");
const minutes = (m: number) => new Date(NOW.getTime() + m * 60_000);
const HISTORY_CURSOR = JSON.stringify({ stage: "feed", next: "page2" });
const account = (boostedFeedSyncState: unknown) => ({
  platform: "INSTAGRAM" as const,
  id: "acct",
  userId: "student",
  username: "meer.builds",
  campaignId: null as string | null,
  boostedFeedSyncState: boostedFeedSyncState as Prisma.JsonValue,
  campaign: { viewFreezeDays: null },
});
/** History phase, page 2 failed last time (retryAfterAt set, already passed). */
const failingHistory = (over: Partial<BoostedFeedSyncState> = {}): BoostedFeedSyncState => ({
  v: 1,
  platform: "INSTAGRAM",
  campaignId: null,
  handle: "meer.builds",
  pageId: "61028852417",
  phase: "history",
  cursor: HISTORY_CURSOR,
  previousCursor: null,
  startDate: null,
  completedAt: null,
  nextSyncAt: minutes(-30).toISOString(),
  retryAfterAt: minutes(-30).toISOString(),
  revision: 1,
  ...over,
});
const post = (code: string, caption: string | null = "hi") => ({
  id: code,
  sourceId: `${code}-pk`,
  url: `https://www.instagram.com/reel/${code}/`,
  postedAt: NOW,
  caption,
  thumbnail: null,
  mediaType: "VIDEO" as const,
  views: 100,
  likes: 1,
  comments: 0,
  shares: 0,
});
const newestPage: BoostedFeedPostPage = {
  posts: [post("NEW1")],
  // The top of the feed points at the same page 2 the history cursor is stuck on.
  cursor: HISTORY_CURSOR,
};
const lastPage: BoostedFeedPostPage = { posts: [post("OLD1")], cursor: null };

/** What the account row holds: the last checkpoint any transaction wrote. */
let stored: unknown;
const PAY = {
  paymentPerVideoSnapshot: new Prisma.Decimal("0"),
  basePayMinViewsSnapshot: null,
  viewBonusesSnapshot: Prisma.JsonNull,
  viewBonusModeSnapshot: "REPLACE",
  cpmRateSnapshot: null,
  cpmViewUnitSnapshot: 1000,
  cpmCapViewsSnapshot: null,
  cpmTiersSnapshot: Prisma.JsonNull,
  cpmModeSnapshot: "ADD",
  cpmMinViewsSnapshot: null,
  tierEvaluationModeSnapshot: "PER_VIDEO",
};
const checkpoints = () =>
  mocks.tx.connectedAccount.update.mock.calls.map((c) => c[0].data.boostedFeedSyncState).filter(Boolean);

beforeEach(() => {
  vi.clearAllMocks();
  stored = undefined;
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mocks.tx));
  mocks.tx.$queryRaw.mockResolvedValue([{ id: "acct" }]);
  mocks.tx.connectedAccount.findUnique.mockImplementation(async () => ({ boostedFeedSyncState: stored }));
  mocks.tx.connectedAccount.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    if (data.boostedFeedSyncState) stored = data.boostedFeedSyncState;
    return {};
  });
  mocks.tx.platformPost.findMany.mockResolvedValue([]);
  mocks.tx.platformPost.findFirst.mockResolvedValue({ id: "row", platform: "INSTAGRAM" });
  mocks.tx.platformPost.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.platformPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.platformPost.update.mockResolvedValue({});
  mocks.pay.mockResolvedValue({ campaignViewFreezeDays: null, ...PAY });
  mocks.mirror.mockResolvedValue([{}]);
  mocks.snapshot.mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

/** Newest page (cursor null) answers; the history cursor fails `failures` times. */
function scraperFailingHistory(failures: number, cause = "http-503") {
  let left = failures;
  return {
    platform: "INSTAGRAM" as const,
    resolve: vi.fn(),
    posts: vi.fn(async (_id: string, cursor: string | null) => {
      if (cursor === null) return newestPage;
      if (left-- > 0) throw new BoostedFeedScraperError("transient", 60_000, cause);
      return lastPage;
    }),
  };
}
const run = (scraper: ReturnType<typeof scraperFailingHistory>, at: Date) =>
  refreshBoostedFeedAccount({
    account: account(stored),
    scraper,
    siteFreezeDays: 14,
    autoRefreshHour: 6,
    now: () => at,
  });

describe("a failing history page does not block the newest page", () => {
  it("the newest page's posts are stored on the FIRST run even though the history page fails", async () => {
    stored = failingHistory();
    const scraper = scraperFailingHistory(2);
    const result = await run(scraper, NOW);
    expect(result).toMatchObject({ errors: 1, discovered: 1, pages: 1 });
    // Newest page first (cursor null), then the history cursor.
    expect(scraper.posts.mock.calls.map((c) => c[1])).toEqual([null, HISTORY_CURSOR]);
    expect(mocks.tx.platformPost.createMany.mock.calls[0][0].data[0]).toMatchObject({ platformPostId: "NEW1" });
    // The history cursor survives, and the failed page left its retry gate.
    expect(stored).toMatchObject({ phase: "history", cursor: HISTORY_CURSOR, revision: 2 });
    expect((stored as BoostedFeedSyncState).retryAfterAt).toBe(minutes(1).toISOString());
  });

  it("fails twice then succeeds: new posts land every run, history finishes on the third", async () => {
    stored = failingHistory();
    const scraper = scraperFailingHistory(2);
    expect(await run(scraper, NOW)).toMatchObject({ errors: 1, discovered: 1 });
    expect(await run(scraper, minutes(5))).toMatchObject({ errors: 1, discovered: 1 });
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledTimes(2);
    // Third run: newest page again (the previous attempt failed), then history works.
    const third = await run(scraper, minutes(10));
    expect(third).toMatchObject({ errors: 0, discovered: 2, pages: 2 });
    expect(stored).toMatchObject({ phase: "refresh", cursor: null, retryAfterAt: null });
    // Once healthy, the next run does NOT repeat a newest-page pass on top of the scan.
    const refreshScraper = scraperFailingHistory(0);
    refreshScraper.posts.mockResolvedValue({ posts: [], cursor: null });
    stored = { ...(stored as object), nextSyncAt: minutes(-1).toISOString() };
    await run(refreshScraper, minutes(1500));
    expect(refreshScraper.posts).toHaveBeenCalledTimes(1);
  });

  it("a history page that never failed gets no extra newest-page request", async () => {
    stored = failingHistory({ retryAfterAt: null });
    const scraper = scraperFailingHistory(0);
    await run(scraper, NOW);
    expect(scraper.posts.mock.calls.map((c) => c[1])).toEqual([HISTORY_CURSOR]);
  });

  it("if the newest page itself fails, the history checkpoint is untouched but gets the retry gate", async () => {
    stored = failingHistory();
    const scraper = scraperFailingHistory(0);
    scraper.posts.mockRejectedValueOnce(new BoostedFeedScraperError("transient", 60_000, "timeout"));
    const result = await run(scraper, NOW);
    expect(result).toMatchObject({ errors: 1, discovered: 0 });
    expect(stored).toMatchObject({ phase: "history", cursor: HISTORY_CURSOR, revision: 1 });
    expect((stored as BoostedFeedSyncState).retryAfterAt).toBe(minutes(1).toISOString());
  });

  it("keepCheckpoint writes the posts but moves only the revision (the CAS counter)", async () => {
    const state = failingHistory();
    stored = state;
    const saved = await persistBoostedFeedPage({
      account: account(state),
      expected: state as unknown as Prisma.JsonValue,
      state,
      page: newestPage,
      now: NOW,
      siteFreezeDays: 14,
      keepCheckpoint: true,
    });
    expect(saved).toMatchObject({ saved: true, discovered: 1 });
    expect(checkpoints()).toHaveLength(1);
    expect(checkpoints()[0]).toMatchObject({ ...state, revision: 2 });
  });
});

describe("an empty stored caption is filled on update", () => {
  const stored1 = (caption: string | null | undefined) => ({
    id: "row",
    connectedAccountId: "acct",
    platform: "INSTAGRAM",
    caption,
    viewCount: 5,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    postedAt: NOW,
    viewsFrozen: false,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    scheduledPostTarget: null,
  });
  const persist = (page: BoostedFeedPostPage) =>
    persistBoostedFeedPage({
      account: account(null),
      expected: null,
      state: failingHistory({ cursor: null, retryAfterAt: null }),
      page,
      now: NOW,
      siteFreezeDays: 14,
    });
  beforeEach(() => {
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFeedSyncState: null });
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "row", platform: "INSTAGRAM" }]);
  });
  const captionWrites = () =>
    mocks.tx.platformPost.update.mock.calls.filter((c) => "caption" in c[0].data).map((c) => c[0]);

  it.each([[""], [null]])("a stored %j caption becomes the scraped one", async (empty) => {
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored1(empty));
    await persist({ posts: [post("X", "Title of the video")], cursor: null });
    expect(captionWrites()).toEqual([{ where: { id: "row" }, data: { caption: "Title of the video" } }]);
  });

  it("a non-empty stored caption is never overwritten", async () => {
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored1("my own words"));
    await persist({ posts: [post("X", "Title of the video")], cursor: null });
    expect(captionWrites()).toEqual([]);
  });

  it("an empty scraped caption writes nothing", async () => {
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored1(null));
    await persist({ posts: [post("X", "  ")], cursor: null });
    expect(captionWrites()).toEqual([]);
  });

  it("a frozen row still gets its caption", async () => {
    mocks.tx.platformPost.findUnique.mockResolvedValue({ ...stored1(""), viewsFrozen: true });
    await persist({ posts: [post("X", "Title of the video")], cursor: null });
    expect(captionWrites()).toHaveLength(1);
  });
});
