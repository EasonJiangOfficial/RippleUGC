import { beforeEach, expect, it, vi } from "vitest";
import recorded from "@/lib/sync/__tests__/fixtures/youtube-uploads-recorded.json";

const m = vi.hoisted(() => {
  const db: Record<string, any> = {
    swelloOperation: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
    postTarget: { findFirst: vi.fn() },
    scheduledPost: { findUnique: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { db, link: vi.fn(), budget: vi.fn(), redisGet: vi.fn() };
});
vi.mock("@/lib/prisma", () => ({ prisma: m.db }));
vi.mock("../platform-post-link", () => ({ linkSwelloPlatformPostInTx: m.link }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => ({ get: m.redisGet, set: vi.fn() }) }));
vi.mock("@/lib/capacity/instrument", () => ({ captureRapidApiHeaders: vi.fn(), meterRapidApiRequest: vi.fn(), meterYouTubeApiUnits: vi.fn() }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));
vi.mock("@/lib/scrape/youtube-data-budget", () => ({ ensureYouTubeUnitBudget: m.budget, burnRemainingYouTubeBudget: vi.fn() }));
import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { fillSwelloYouTubeLinks, matchYouTubeUpload, YOUTUBE_LINK_WINDOW_MS } from "../youtube-link-fallback";

const at = (iso: string) => new Date(iso);
const posted = at("2026-10-16T22:01:30.000Z"); // 32s after recorded upload AOVf1JmEeS8
const NOW = at("2026-10-17T02:20:00.000Z");
const channel = JSON.stringify({ actor: recorded.channels.items[0].id, playlist: recorded.channels.items[0].contentDetails.relatedPlaylists.uploads });

function candidate(over: Record<string, unknown> = {}) {
  return {
    id: "op-yt", version: 7, scheduledPostId: "post-1", remotePostId: "yt_1", remotePostedAt: posted, remoteObservedAt: at("2026-10-16T22:05:00Z"),
    scheduledPost: { campaignId: "camp-1" },
    accountMapping: { connectedAccountId: "acct-1", connectedAccount: { username: "creator", campaignId: "camp-1", boostedFeedSyncState: { platform: "YOUTUBE", campaignId: "camp-1", pageId: channel } } },
    ...over,
  };
}
const opRow = (over: Record<string, unknown> = {}) => ({ id: "op-yt", version: 7, action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remoteUrl: null, remotePostId: "yt_1", remotePostedAt: posted, accountMapping: { platform: "YOUTUBE", connectedAccountId: "acct-1" }, ...over });

/** Serves the recorded YouTube bodies; counts every request by endpoint. */
function youtube() {
  return vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    const body = url.pathname.endsWith("/channels") ? recorded.channels : url.pathname.endsWith("/playlistItems") ? recorded.playlistItems : recorded.videos;
    return new Response(JSON.stringify(body), { status: 200 });
  });
}
const run = (fetcher = youtube()) => fillSwelloYouTubeLinks({
  deadline: Date.now() + 5000, shouldContinue: () => true, now: () => NOW,
  scraper: () => createBoostedFeedScraper("YOUTUBE", { fetch: fetcher, maxRequests: 3 }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true"); vi.stubEnv("GOOGLE_API_KEY", "synthetic-key");
  m.redisGet.mockResolvedValue(null); m.budget.mockResolvedValue(undefined); m.link.mockResolvedValue(true);
  m.db.swelloOperation.findMany.mockResolvedValue([candidate()]);
  m.db.swelloOperation.findUnique.mockResolvedValue(opRow());
  m.db.platformPost.findMany.mockResolvedValue([]);
  m.db.platformPost.findFirst.mockResolvedValue(null);
  m.db.postTarget.findFirst.mockResolvedValue({ id: "target-1", status: "PUBLISHED", providerPostId: "yt_1" });
  m.db.scheduledPost.findUnique.mockResolvedValue({ userId: "user-1", campaignId: "camp-1" });
});

it("matches exactly one upload inside the window", () => {
  const uploads = [{ id: "AOVf1JmEeS8", postedAt: at("2026-10-16T22:00:58Z") }, { id: "AwMy11R3au0", postedAt: at("2026-10-16T19:00:30Z") }];
  expect(matchYouTubeUpload(posted, uploads)).toBe("AOVf1JmEeS8");
  expect(matchYouTubeUpload(posted, [])).toBeNull(); // none
  expect(matchYouTubeUpload(posted, [...uploads, { id: "Zz9_Zz9_Zz9", postedAt: at("2026-10-16T22:03:00Z") }])).toBeNull(); // two
  expect(matchYouTubeUpload(posted, [{ id: "AOVf1JmEeS8", postedAt: new Date(posted.getTime() + YOUTUBE_LINK_WINDOW_MS + 1) }])).toBeNull(); // outside
  expect(matchYouTubeUpload(posted, [{ id: "AOVf1JmEeS8", postedAt: new Date(posted.getTime() - YOUTUBE_LINK_WINDOW_MS) }])).toBe("AOVf1JmEeS8"); // edge is inside
  expect(matchYouTubeUpload(posted, uploads, false)).toBeNull(); // page did not reach the window start
  expect(matchYouTubeUpload(posted, [{ id: "not-a-video-id", postedAt: posted }])).toBeNull();
});

it("uses the PlatformPost row the Boosted refresh already stored, with no YouTube call", async () => {
  m.db.platformPost.findMany.mockResolvedValue([{ platformPostId: "PGzxs3YpV3Q", postedAt: new Date(posted.getTime() + 147_000) }]);
  const fetcher = youtube();
  expect(await run(fetcher)).toEqual({ checked: 1, linked: 1, apiReads: 0 });
  expect(fetcher).not.toHaveBeenCalled();
  expect(m.db.swelloOperation.update).toHaveBeenCalledWith({ where: { id: "op-yt" }, data: { remoteUrl: "https://www.youtube.com/shorts/PGzxs3YpV3Q", version: { increment: 1 } } });
  expect(m.link).toHaveBeenCalledWith(m.db, "op-yt", 8);
});

it("two stored uploads in the window store nothing and spend no quota", async () => {
  m.db.platformPost.findMany.mockResolvedValue([{ platformPostId: "PGzxs3YpV3Q", postedAt: posted }, { platformPostId: "th-8G_EbiiY", postedAt: posted }]);
  const fetcher = youtube();
  expect(await run(fetcher)).toEqual({ checked: 1, linked: 0, apiReads: 0 });
  expect(fetcher).not.toHaveBeenCalled(); expect(m.db.swelloOperation.update).not.toHaveBeenCalled();
});

it("reads the saved channel's uploads (recorded shapes) and stores the one match, 1 unit per request", async () => {
  const fetcher = youtube();
  expect(await run(fetcher)).toEqual({ checked: 1, linked: 1, apiReads: 1 });
  const paths = fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname);
  expect(paths).toEqual(["/youtube/v3/playlistItems", "/youtube/v3/videos"]); // saved channel: no channels.list
  expect(m.budget).toHaveBeenCalledTimes(2); expect(m.budget).toHaveBeenCalledWith("bulk", 1);
  expect(m.db.swelloOperation.update.mock.calls[0][0].data.remoteUrl).toBe("https://www.youtube.com/shorts/AOVf1JmEeS8");
  expect(m.link).not.toHaveBeenCalled();
});

it("resolves the channel from the account handle when no saved channel exists", async () => {
  m.db.swelloOperation.findMany.mockResolvedValue([candidate({ accountMapping: { connectedAccountId: "acct-1", connectedAccount: { username: "@creator", campaignId: "camp-1", boostedFeedSyncState: null } } })]);
  const fetcher = youtube();
  expect((await run(fetcher)).linked).toBe(1);
  const first = new URL(String(fetcher.mock.calls[0][0]));
  expect(first.pathname).toBe("/youtube/v3/channels"); expect(first.searchParams.get("forHandle")).toBe("@creator");
});

it("no upload in the window stores nothing", async () => {
  m.db.swelloOperation.findMany.mockResolvedValue([candidate({ remotePostedAt: at("2026-10-16T20:30:00Z") })]);
  expect((await run()).linked).toBe(0);
  expect(m.db.swelloOperation.update).not.toHaveBeenCalled();
});

it("a URL Swello stored in the meantime wins", async () => {
  m.db.swelloOperation.findUnique.mockResolvedValue(opRow({ remoteUrl: "https://www.youtube.com/shorts/SwelloOwn01" }));
  expect((await run()).linked).toBe(0);
  expect(m.db.swelloOperation.update).not.toHaveBeenCalled();
});

it("an exhausted YouTube budget makes no request and stores nothing", async () => {
  m.budget.mockRejectedValue(new Error("budget exhausted"));
  const fetcher = youtube();
  expect(await run(fetcher)).toEqual({ checked: 1, linked: 0, apiReads: 1 });
  expect(fetcher).not.toHaveBeenCalled(); expect(m.db.swelloOperation.update).not.toHaveBeenCalled();
});

it("spends no quota once status sync's one-day follow-up window has closed", async () => {
  m.db.swelloOperation.findMany.mockResolvedValue([candidate({ remoteObservedAt: at("2026-10-15T00:00:00Z") })]);
  const fetcher = youtube();
  expect((await run(fetcher)).apiReads).toBe(0); expect(fetcher).not.toHaveBeenCalled();
});

it("refuses a video another post already owns, and a target that is not published", async () => {
  m.db.platformPost.findFirst.mockResolvedValue({ scheduledPostTargetId: "other-target" });
  expect((await run()).linked).toBe(0);
  m.db.platformPost.findFirst.mockResolvedValue(null);
  m.db.postTarget.findFirst.mockResolvedValue({ id: "target-1", status: "SCHEDULED", providerPostId: "yt_1" });
  expect((await run()).linked).toBe(0);
  expect(m.db.swelloOperation.update).not.toHaveBeenCalled();
});

it("does nothing when status sync is off", async () => {
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false");
  expect(await run()).toEqual({ checked: 0, linked: 0, apiReads: 0 });
  expect(m.db.swelloOperation.findMany).not.toHaveBeenCalled();
});

it("reads at most one channel per tick", async () => {
  m.db.swelloOperation.findMany.mockResolvedValue([candidate(), candidate({ id: "op-yt-2" })]);
  m.db.swelloOperation.findUnique.mockResolvedValue(opRow({ remoteUrl: "https://www.youtube.com/shorts/SwelloOwn01" }));
  const fetcher = youtube();
  expect(await run(fetcher)).toEqual({ checked: 2, linked: 0, apiReads: 1 });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
