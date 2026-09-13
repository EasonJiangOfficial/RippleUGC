import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  tx: { $queryRaw: vi.fn(), connectedAccount: { findUnique: vi.fn(), update: vi.fn() }, platformPost: { findMany: vi.fn(), findUnique: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() } },
  findAccounts: vi.fn(), transaction: vi.fn(), snapshot: vi.fn(), pay: vi.fn(), mirror: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: mocks.findAccounts }, $transaction: mocks.transaction } }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: vi.fn().mockResolvedValue({ viewFreezeDays: 14, refreshOrchestratorHour: null, autoRefreshHour: 6, autoRefreshEnabled: true }) }));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({ loadCampaignPaySnapshot: mocks.pay }));
vi.mock("@/lib/analytics/view-snapshots", () => ({ appendViewSnapshot: mocks.snapshot }));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({ mirrorThumbnails: mocks.mirror, platformPostThumbnailFields: () => ({ mediaUrl: null, thumbnailMirroredAt: null }) }));
vi.mock("@/lib/capacity/instrument", () => ({ meterRapidApiRequest: vi.fn(), captureRapidApiHeaders: vi.fn() }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));
vi.mock("@/lib/swello/status-sync", () => ({ syncSwelloPostStatuses: vi.fn().mockResolvedValue({}) }));
import { checkpointFacebookPage, persistFacebookPage, refreshBoostedFacebookAccount, runBoostedFacebookRefresh, type FacebookSyncState } from "../boosted-facebook-refresh";
import { FacebookScraperError, type FacebookPostPage } from "@/lib/scrape/facebook-scraper3";
const NOW = new Date("2026-09-07T08:00:00Z");
const state = (): FacebookSyncState => ({ v: 1, campaignId: "campaign", handle: "https://www.facebook.com/sample", pageId: "123", phase: "history", cursor: null, previousCursor: null, startDate: null, completedAt: null, nextSyncAt: NOW.toISOString(), revision: 0 });
const account = () => ({ id: "account", userId: "owner", username: "sample", campaignId: "campaign", boostedFacebookScrapeUrl: "https://www.facebook.com/sample", campaign: { viewFreezeDays: null }, boostedFacebookSyncState: null });
const page = (cursor: string | null = null): FacebookPostPage => ({ cursor, posts: [{ id: "reel", sourceId: "source", url: "https://facebook.com/reel/123/", postedAt: NOW, caption: null, thumbnail: null, mediaType: "VIDEO", views: 150, likes: 10, comments: null, shares: 3 }] });
const stored = (over = {}) => ({ id: "stored", viewCount: 200, likeCount: 20, commentCount: 5, shareCount: 7, postedAt: NOW, viewsFrozen: false, excludeFromEarnings: false, markedIrrelevantAt: null, scheduledPostTarget: null, ...over });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mocks.tx));
  mocks.tx.$queryRaw.mockResolvedValue([{ id: "account" }]);
  mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: null });
  mocks.tx.connectedAccount.update.mockResolvedValue({});
  mocks.tx.platformPost.findMany.mockImplementation(async ({ where }: { where: { OR?: unknown; platformPostId?: string } }) => where.OR ? [] : where.platformPostId === "reel" ? [{ id: "new" }] : []);
  mocks.tx.platformPost.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.platformPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.platformPost.findUnique.mockResolvedValue({ id: "new" });
  mocks.pay.mockResolvedValue({ campaignViewFreezeDays: null, paymentPerVideoSnapshot: null, basePayMinViewsSnapshot: 0 });
  mocks.mirror.mockResolvedValue([{}]); mocks.snapshot.mockResolvedValue(undefined);
  mocks.findAccounts.mockResolvedValue([account()]);
});
const persist = (over = {}) => persistFacebookPage({ account: account(), expected: null, state: state(), page: page(), now: NOW, siteFreezeDays: 14, autoRefreshHour: 6, ...over });
describe("durable Facebook pagination", () => {
  it("manual refresh queries only the authenticated Instagram account", async () => {
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn().mockResolvedValue(page()) };
    await refreshBoostedFacebookAccount({ userId: "owner", accountId: "account" }, { scraper, now: () => NOW, maxPages: 1 });
    expect(mocks.findAccounts).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "account", userId: "owner", platform: "INSTAGRAM", boostedFacebookScrapeUrl: { not: null } }) }));
  });
  it("manual refresh bypasses the daily window but not a provider Retry-After", async () => {
    const scraper = { resolvePage: vi.fn(), posts: vi.fn().mockResolvedValue(page()) };
    const future = { ...state(), phase: "refresh" as const, completedAt: NOW.toISOString(), nextSyncAt: "2026-09-08T06:00:00Z" };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: future }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: future });
    await refreshBoostedFacebookAccount({ userId: "owner", accountId: "account" }, { scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.posts).toHaveBeenCalledTimes(1);

    const cooldown = { ...future, retryAfterUntil: "2026-09-07T08:02:00Z" };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: cooldown }]);
    scraper.posts.mockClear();
    await refreshBoostedFacebookAccount({ userId: "owner", accountId: "account" }, { scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.posts).not.toHaveBeenCalled();
  });
  it("reaches newly attached accounts beyond 100 accounts waiting for refresh", async () => {
    const waiting = Array.from({ length: 100 }, (_, i) => ({ ...account(), id: `waiting-${i}`, boostedFacebookSyncState: { ...state(), nextSyncAt: "2026-09-07T14:00:00Z" } }));
    mocks.findAccounts.mockResolvedValueOnce(waiting).mockResolvedValueOnce([account()]);
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn().mockResolvedValue(page()) };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW })).toMatchObject({ pages: 1, discovered: 1 });
    expect(scraper.resolvePage).toHaveBeenCalledTimes(1);
    expect(mocks.findAccounts).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: { id: "waiting-99" }, skip: 1 }));
  });

  it("does not mark history complete at a per-pass page budget", async () => {
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn().mockResolvedValue(page("next")) };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 })).toMatchObject({ pages: 1, discovered: 1 });
    const checkpoint = mocks.tx.connectedAccount.update.mock.calls.at(-1)![0].data.boostedFacebookSyncState;
    expect(checkpoint).toMatchObject({ cursor: "next", phase: "history", completedAt: null, nextSyncAt: NOW.toISOString() });
  });
  it("resumes the persisted cursor on the next pass", async () => {
    const saved = { ...state(), cursor: "resume", revision: 1 };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    // JSONB key order differs from JS insertion order; equality must ignore order.
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: Object.fromEntries(Object.entries(saved).reverse()) });
    const scraper = { resolvePage: vi.fn(), posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }) };
    await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.resolvePage).not.toHaveBeenCalled();
    expect(scraper.posts).toHaveBeenCalledWith("123", "resume", undefined);
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledWith(expect.objectContaining({ data: { boostedFacebookSyncState: expect.objectContaining({ phase: "refresh", completedAt: NOW.toISOString(), nextSyncAt: "2026-09-08T06:00:00.000Z" }) } }));
  });
  it("steady refresh uses the deal's date window and does not rewalk all history", async () => {
    const saved = { ...state(), phase: "refresh", completedAt: NOW.toISOString() };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved, campaign: { viewFreezeDays: 3 } }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: saved });
    const scraper = { resolvePage: vi.fn(), posts: vi.fn().mockResolvedValue({ posts: [], cursor: null }) };
    await runBoostedFacebookRefresh({ scraper, now: () => NOW });
    expect(scraper.posts).toHaveBeenCalledWith("123", null, "2026-09-03");
  });
  it("leaves failed page at its cursor and honors Retry-After", async () => {
    const saved = { ...state(), cursor: "resume", revision: 1 };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: saved });
    const scraper = { resolvePage: vi.fn(), posts: vi.fn().mockRejectedValue(new FacebookScraperError("rate-limit", 120000)) };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW })).toMatchObject({ status: "rate-limit", errors: 1 });
    expect(mocks.tx.connectedAccount.update.mock.calls[0][0].data.boostedFacebookSyncState).toMatchObject({ cursor: "resume", completedAt: null, nextSyncAt: "2026-09-07T08:02:00.000Z", retryAfterUntil: "2026-09-07T08:02:00.000Z" });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("rejects repeated/cyclic cursor pages", () => {
    expect(() => checkpointFacebookPage({ ...state(), cursor: "A", previousCursor: "B" }, page("B"), NOW, 6)).toThrow("payload");
  });
});
describe("page write invariants", () => {
  it("commits posts, initial history and checkpoint inside the same transaction", async () => {
    await persist();
    expect(mocks.pay).toHaveBeenCalledWith("account", mocks.tx);
    expect(mocks.snapshot).toHaveBeenCalledWith("new", { views: 150, likes: 10, comments: null }, mocks.tx);
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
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
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: { ...state(), revision: 2 } });
    expect(await persist()).toMatchObject({ saved: false });
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
  });
  it("refreshes existing permalink/source ID match without creating another earning row", async () => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored());
    await persist();
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.update).toHaveBeenCalledWith({ where: { id: "stored" }, data: { viewCount: 200, likeCount: 20, commentCount: 5, shareCount: 7, viewsSyncedAt: NOW } });
  });
  it.each([{ viewsFrozen: true }, { excludeFromEarnings: true }, { markedIrrelevantAt: NOW }, { scheduledPostTarget: { scheduledPost: { premiumRail: false, publishHandoff: null } } }])("preserves frozen/excluded/irrelevant/normal rail rows", async overrides => {
    mocks.tx.platformPost.findMany.mockResolvedValue([{ id: "stored" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValue(stored(overrides));
    await persist();
    expect(mocks.tx.platformPost.update).not.toHaveBeenCalled();
  });
  it("never stamps an unavailable view count as a fresh zero", async () => {
    const incoming = page(); incoming.posts[0].views = null;
    await persist({ page: incoming });
    expect(mocks.tx.platformPost.createMany.mock.calls[0][0].data[0]).toMatchObject({ viewsSyncedAt: null });
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});

describe("explicit profile selection",()=>{
 it("routes profile marker through profile endpoint and preserves selection in checkpoint",async()=>{
  const selection={v:0,resourceKind:"PROFILE"};mocks.findAccounts.mockResolvedValue([{...account(),boostedFacebookSyncState:selection}]);mocks.tx.connectedAccount.findUnique.mockResolvedValue({boostedFacebookSyncState:selection});
  const scraper={resolvePage:vi.fn(),posts:vi.fn()};const profileScraper={resolveAccount:vi.fn().mockResolvedValue("4"),posts:vi.fn().mockResolvedValue(page("next"))};
  expect(await runBoostedFacebookRefresh({scraper,profileScraper,now:()=>NOW,maxPages:1})).toMatchObject({pages:1,discovered:1});
  expect(scraper.resolvePage).not.toHaveBeenCalled();expect(scraper.posts).not.toHaveBeenCalled();
  expect(profileScraper.resolveAccount).toHaveBeenCalledWith("https://www.facebook.com/sample");
  expect(mocks.tx.connectedAccount.update.mock.calls[0][0].data.boostedFacebookSyncState).toMatchObject({resourceKind:"PROFILE",pageId:"4",cursor:"next"});
  expect(mocks.findAccounts.mock.calls[0][0].where).toMatchObject({provider:"PARTNER",campaign:{is:{fulfilment:"BOOSTED"}}});
 });
 it("a resource selection changed during fetch cannot persist stale posts",async()=>{
  const selection={v:0,resourceKind:"PROFILE"};mocks.tx.connectedAccount.findUnique.mockResolvedValue({boostedFacebookSyncState:{v:0,resourceKind:"PAGE"}});
  expect(await persist({expected:selection,state:{...state(),resourceKind:"PROFILE"}})).toMatchObject({saved:false});expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
 });
});
