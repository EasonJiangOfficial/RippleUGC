import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  tx: { $queryRaw: vi.fn(), connectedAccount: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() }, platformPost: { findMany: vi.fn(), findUnique: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() } },
  findAccounts: vi.fn(), transaction: vi.fn(), snapshot: vi.fn(), pay: vi.fn(), mirror: vi.fn(), counterpart: vi.fn(), providerSync: vi.fn(), bridgePage: vi.fn(), lockProof: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: mocks.findAccounts }, $transaction: mocks.transaction } }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: vi.fn().mockResolvedValue({ viewFreezeDays: 14, refreshOrchestratorHour: null, autoRefreshHour: 6, autoRefreshEnabled: true }) }));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({ loadCampaignPaySnapshot: mocks.pay }));
vi.mock("@/lib/analytics/view-snapshots", () => ({ appendViewSnapshot: mocks.snapshot }));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({ mirrorThumbnails: mocks.mirror, platformPostThumbnailFields: () => ({ mediaUrl: null, thumbnailMirroredAt: null }) }));
vi.mock("@/lib/capacity/instrument", () => ({ meterRapidApiRequest: vi.fn(), captureRapidApiHeaders: vi.fn() }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn() }));
vi.mock("@/lib/swello/status-sync", () => ({ syncSwelloPostStatuses: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/sync/pfm-boosted-bridge", () => ({
  createPfmBoostedBridgeContext: () => ({ syncs: new Map() }),
  findPfmBoostedCounterpart: mocks.counterpart,
  syncPfmBoostedSource: mocks.providerSync,
  buildCompletePfmBoostedPage: mocks.bridgePage,
  lockValidAnalyticsLinkProof: mocks.lockProof,
}));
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
  mocks.tx.connectedAccount.findFirst.mockResolvedValue({ id: "pfm-fb" });
  mocks.tx.connectedAccount.update.mockResolvedValue({});
  mocks.tx.platformPost.findMany.mockImplementation(async ({ where }: { where: { OR?: unknown; platformPostId?: string } }) => where.OR ? [] : where.platformPostId === "reel" ? [{ id: "new" }] : []);
  mocks.tx.platformPost.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.platformPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.platformPost.findUnique.mockResolvedValue({ id: "new" });
  mocks.pay.mockResolvedValue({ campaignViewFreezeDays: null, paymentPerVideoSnapshot: null, basePayMinViewsSnapshot: 0 });
  mocks.mirror.mockResolvedValue([{}]); mocks.snapshot.mockResolvedValue(undefined);
  mocks.findAccounts.mockResolvedValue([account()]);
  mocks.counterpart.mockResolvedValue(null);
  mocks.providerSync.mockResolvedValue({ synced: 1, errors: 0, feedCoverage: { complete: true, platformPostIds: ["reel"], observedAt: NOW.toISOString() } });
  mocks.bridgePage.mockResolvedValue(page());
  mocks.lockProof.mockResolvedValue(true);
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
  it("uses an exact same-owner PFM Facebook identity without buying the public feed", async () => {
    const pfm = { id: "pfm-fb", userId: "owner", platform: "FACEBOOK", platformUserId: "123", providerAccountId: "pfm-123", provider: "POST_FOR_ME", accessToken: "token", disconnectedAt: null };
    mocks.counterpart.mockResolvedValue(pfm);
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn() };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 })).toMatchObject({ pages: 1, discovered: 1, errors: 0 });
    expect(mocks.counterpart).toHaveBeenCalledWith(expect.objectContaining({ id: "account", userId: "owner", platform: "INSTAGRAM" }), "123", "FACEBOOK");
    expect(mocks.providerSync).toHaveBeenCalledWith(pfm, expect.objectContaining({ syncs: expect.any(Map) }), 14);
    expect(mocks.bridgePage).toHaveBeenCalledWith(expect.objectContaining({ id: "account" }), pfm, expect.anything(), "FACEBOOK", { targetFreezeDays: 14 });
    expect(scraper.posts).not.toHaveBeenCalled();
    expect(scraper.resolvePage).toHaveBeenCalledTimes(1);
    expect(mocks.tx.connectedAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "pfm-fb", userId: "owner", platform: "FACEBOOK", platformUserId: "123" }) }));
  });
  it("falls back only for incomplete PFM coverage, not an identity/source database failure", async () => {
    const saved = state();
    const pfm = { id: "pfm-fb", userId: "owner", platform: "FACEBOOK", platformUserId: "123", providerAccountId: "pfm-123" };
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: saved });
    mocks.counterpart.mockResolvedValue(pfm);
    mocks.bridgePage.mockResolvedValue(null);
    const scraper = { resolvePage: vi.fn(), posts: vi.fn().mockResolvedValue(page()) };
    await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.posts).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    mocks.counterpart.mockRejectedValue(new Error("db unavailable"));
    await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 });
    expect(scraper.posts).not.toHaveBeenCalled();
  });
  it("does not count a public page rejected by the persistence CAS", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);
    const saved = state();
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: saved });
    const result = await runBoostedFacebookRefresh({ scraper: { resolvePage: vi.fn(), posts: vi.fn().mockResolvedValue(page()) }, now: () => NOW, maxPages: 1 });
    expect(result).toMatchObject({ pages: 0, discovered: 0, updated: 0 });
  });
  it("rotates a complete PFM page after persistence throws", async () => {
    const saved = state();
    mocks.findAccounts.mockResolvedValue([{ ...account(), boostedFacebookSyncState: saved }]);
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: saved });
    mocks.counterpart.mockResolvedValue({ id: "pfm", userId: "owner", platform: "FACEBOOK", platformUserId: "123", providerAccountId: "pfm-123" });
    mocks.mirror.mockRejectedValueOnce(new Error("asset store unavailable"));
    await runBoostedFacebookRefresh({ scraper: { resolvePage: vi.fn(), posts: vi.fn() }, now: () => NOW, maxPages: 1 });
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledWith(expect.objectContaining({ data: { boostedFacebookSyncState: expect.objectContaining({ retryAfterUntil: "2026-09-07T08:01:00.000Z" }) } }));
  });
  it("reaches newly attached accounts beyond 100 accounts waiting for refresh", async () => {
    const waiting = Array.from({ length: 100 }, (_, i) => ({ ...account(), id: `waiting-${i}`, boostedFacebookSyncState: { ...state(), nextSyncAt: "2026-09-07T14:00:00Z" } }));
    mocks.findAccounts.mockResolvedValueOnce(waiting).mockResolvedValueOnce([account()]);
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn().mockResolvedValue(page()) };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW })).toMatchObject({ pages: 1, discovered: 1 });
    expect(scraper.resolvePage).toHaveBeenCalledTimes(1);
    expect(mocks.findAccounts).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: { id: "waiting-99" }, skip: 1 }));
  });
  it("bounds PFM identity failures before provider work across a large due account set", async () => {
    const due = Array.from({ length: 100 }, (_, i) => ({ ...account(), id: `due-${i}`, boostedFacebookSyncState: { ...state(), pageId: `native-${i}` } }));
    mocks.findAccounts.mockResolvedValue(due);
    mocks.tx.connectedAccount.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({ boostedFacebookSyncState: due.find(row => row.id === where.id)?.boostedFacebookSyncState ?? null }));
    mocks.counterpart.mockRejectedValue(new Error("identity database unavailable"));
    const scraper = { resolvePage: vi.fn(), posts: vi.fn() };
    const result = await runBoostedFacebookRefresh({ scraper, now: () => NOW });
    expect(mocks.counterpart).toHaveBeenCalledTimes(30);
    expect(result).toMatchObject({ pages: 0, errors: 30 });
    expect(mocks.providerSync).not.toHaveBeenCalled();
    expect(scraper.posts).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).toHaveBeenCalledTimes(30);
    expect(mocks.findAccounts).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ updatedAt: "asc" }, { id: "asc" }] }));
  });

  it("rotates checkpointed PFM failures behind untouched accounts on the next pass", async () => {
    const roster = Array.from({ length: 100 }, (_, i) => ({ ...account(), id: `row-${String(i).padStart(3, "0")}`, updatedAt: new Date(0), boostedFacebookSyncState: { ...state(), pageId: `native-${i}` } }));
    mocks.findAccounts.mockImplementation(async () => [...roster].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id)).slice(0, 100));
    mocks.tx.connectedAccount.findUnique.mockResolvedValue({ boostedFacebookSyncState: state() });
    mocks.counterpart.mockRejectedValue(new Error("source unavailable"));
    await runBoostedFacebookRefresh({ scraper: { resolvePage: vi.fn(), posts: vi.fn() }, now: () => NOW });
    for (const call of mocks.counterpart.mock.calls.slice(0, 30)) roster.find(row => row.id === call[0].id)!.updatedAt = NOW;
    await runBoostedFacebookRefresh({ scraper: { resolvePage: vi.fn(), posts: vi.fn() }, now: () => new Date(NOW.getTime() + 61_000) });
    expect(mocks.counterpart).toHaveBeenCalledTimes(60);
    expect(mocks.counterpart.mock.calls.slice(30).map(call => call[0].id)).toEqual(roster.slice(30, 60).map(row => row.id));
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
  it("writes neither Facebook metrics nor cursor when its link is revoked before persistence", async () => {
    mocks.lockProof.mockResolvedValue(false);
    const saved = await persist({ trustedSource: {
      id: "pfm-fb", userId: "owner", platformUserId: "123", providerAccountId: "pfm-123",
      analyticsLinkProof: { kind: "linked", id: "link", targetAccountId: "account", sourceAccountId: "pfm-fb", metricPlatform: "FACEBOOK", updatedAt: new Date("2026-09-07T07:00:00Z") },
    } });
    expect(saved).toEqual({ saved: false, discovered: 0, updated: 0 });
    expect(mocks.tx.platformPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.connectedAccount.update).not.toHaveBeenCalled();
  });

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
  it("persists trusted finalized discovery with its source watermark and no fresh snapshot", async () => {
    const finalized = page();
    finalized.posts = [{ ...finalized.posts[0], postedAt: new Date("2026-07-01T08:00:00Z"), metricsObservedAt: new Date("2026-07-15T08:00:00Z"), metricsFinal: true } as typeof finalized.posts[number]];
    await persist({ page: finalized, trustedSource: { id: "pfm", userId: "owner", platformUserId: "123", providerAccountId: "pfm-123" } });
    expect(mocks.tx.platformPost.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ viewsFrozen: true, viewsSyncedAt: new Date("2026-07-15T08:00:00Z") })] }));
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it("does not copy finalized source counts into an existing active target row", async () => {
    const finalized = page();
    finalized.posts = [{ ...finalized.posts[0], postedAt: new Date("2026-07-01T08:00:00Z"), metricsObservedAt: new Date("2026-07-15T08:00:00Z"), metricsFinal: true } as typeof finalized.posts[number]];
    mocks.tx.platformPost.findMany.mockResolvedValueOnce([{ id: "stored" }]);
    mocks.tx.platformPost.findUnique.mockResolvedValueOnce(stored({ postedAt: new Date("2026-09-01T08:00:00Z") }));
    await persist({ page: finalized, trustedSource: { id: "pfm", userId: "owner", platformUserId: "123", providerAccountId: "pfm-123" } });
    expect(mocks.tx.platformPost.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: "stored" } }));
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});

describe("explicit profile selection",()=>{
 it("routes profile marker through profile endpoint and preserves selection in checkpoint",async()=>{
  vi.stubEnv("RAPIDAPI_KEY", "");
  const selection={v:0,resourceKind:"PROFILE"};mocks.findAccounts.mockResolvedValue([{...account(),boostedFacebookSyncState:selection}]);mocks.tx.connectedAccount.findUnique.mockResolvedValue({boostedFacebookSyncState:selection});
  const scraper={resolvePage:vi.fn(),posts:vi.fn()};const profileScraper={resolveAccount:vi.fn().mockResolvedValue("4"),posts:vi.fn().mockResolvedValue(page("next"))};
  expect(await runBoostedFacebookRefresh({scraper,profileScraper,now:()=>NOW,maxPages:1})).toMatchObject({pages:1,discovered:1});
  expect(scraper.resolvePage).not.toHaveBeenCalled();expect(scraper.posts).not.toHaveBeenCalled();
  expect(profileScraper.resolveAccount).toHaveBeenCalledWith("https://www.facebook.com/sample");
  expect(mocks.counterpart).not.toHaveBeenCalled();
  expect(mocks.tx.connectedAccount.update.mock.calls[0][0].data.boostedFacebookSyncState).toMatchObject({resourceKind:"PROFILE",pageId:"4",cursor:"next"});
  expect(mocks.findAccounts.mock.calls[0][0].where).toMatchObject({provider:"PARTNER",campaign:{is:{fulfilment:"BOOSTED"}}});
  vi.unstubAllEnvs();
 });
 it("a resource selection changed during fetch cannot persist stale posts",async()=>{
  const selection={v:0,resourceKind:"PROFILE"};mocks.tx.connectedAccount.findUnique.mockResolvedValue({boostedFacebookSyncState:{v:0,resourceKind:"PAGE"}});
  expect(await persist({expected:selection,state:{...state(),resourceKind:"PROFILE"}})).toMatchObject({saved:false});expect(mocks.tx.platformPost.createMany).not.toHaveBeenCalled();
 });
});
