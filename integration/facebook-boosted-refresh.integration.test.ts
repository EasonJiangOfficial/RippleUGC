import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
const failure = vi.hoisted(() => ({ snapshot: false }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: async () => ({ viewFreezeDays: 14 }) }));
vi.mock("@/lib/inspiration/thumbnail-mirror", () => ({
  mirrorThumbnails: async (items: unknown[]) => items.map(() => ({ url: null, durable: false })),
  platformPostThumbnailFields: () => ({ mediaUrl: null, thumbnailMirroredAt: null }),
}));
vi.mock("@/lib/analytics/view-snapshots", async original => {
  const real = await original<typeof import("@/lib/analytics/view-snapshots")>();
  return { ...real, appendViewSnapshot: async (...args: Parameters<typeof real.appendViewSnapshot>) => {
    if (failure.snapshot) throw new Error("injected snapshot failure");
    return real.appendViewSnapshot(...args);
  } };
});
import { prisma as workerDb } from "@/lib/prisma";
import { persistFacebookPage, runBoostedFacebookRefresh, type FacebookSyncState } from "@/lib/sync/boosted-facebook-refresh";
import type { FacebookPostPage } from "@/lib/scrape/facebook-scraper3";
const db = makeTestPrisma();
const NOW = new Date("2026-09-07T08:00:00Z");
const prefix = `fb-race-${process.pid}-${Date.now()}`;
let counter = 0;
const users: string[] = [];
async function fixture() {
  const id = `${prefix}-${++counter}`; users.push(id);
  await db.user.create({ data: { id, email: `${id}@ripple.test`, role: "CREATOR" } });
  const campaign = await db.campaign.create({ data: { userId: id, name: "Facebook test deal", fulfilment: "BOOSTED", paymentPerVideo: 3 } });
  const account = await db.connectedAccount.create({ data: { userId: id, campaignId: campaign.id, platform: "INSTAGRAM", provider: "PARTNER", username: "sample", platformUserId: "partner:sample", accessToken: "", boostedFacebookScrapeUrl: "https://www.facebook.com/sample" }, include: { campaign: { select: { viewFreezeDays: true } } } });
  const state: FacebookSyncState = { v: 1, campaignId: campaign.id, handle: "https://www.facebook.com/sample", pageId: "123", phase: "history", cursor: null, previousCursor: null, startDate: null, completedAt: null, nextSyncAt: NOW.toISOString(), revision: 0 };
  return { account, state };
}
function page(id = "100", cursor: string | null = null): FacebookPostPage {
  return { cursor, posts: [{ id, sourceId: `source-${id}`, url: `https://www.facebook.com/reel/${id}/`, postedAt: NOW, caption: null, thumbnail: null, mediaType: "VIDEO", views: 150, likes: 10, comments: 2, shares: null }] };
}
beforeAll(async () => db.$connect());
beforeEach(() => { failure.snapshot = false; });
afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect(); await workerDb.$disconnect();
});
describe("Facebook page transaction against disposable Postgres", () => {
  it("eight concurrent retries create one post, one snapshot and one checkpoint", async () => {
    const f = await fixture();
    const args = { ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 };
    const result = await Promise.all(Array.from({ length: 8 }, () => persistFacebookPage(args)));
    expect(result.filter(r => r.saved)).toHaveLength(1);
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(1);
    expect(await db.connectedAccount.count({ where: { userId: f.account.userId, platform: "FACEBOOK" } })).toBe(0);
    expect(await db.postViewSnapshot.count({ where: { platformPost: { connectedAccountId: f.account.id } } })).toBe(1);
    const row = await db.platformPost.findFirstOrThrow({ where: { connectedAccountId: f.account.id } });
    expect(Number(row.paymentPerVideoSnapshot)).toBe(3);
    const checkpoint = (await db.connectedAccount.findUniqueOrThrow({ where: { id: f.account.id } })).boostedFacebookSyncState as unknown as FacebookSyncState;
    expect(checkpoint).toMatchObject({ revision: 1, phase: "refresh", completedAt: NOW.toISOString() });
  });
  it("snapshot failure rolls back post and cursor, then retry completes once", async () => {
    const f = await fixture();
    const args = { ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 };
    failure.snapshot = true;
    await expect(persistFacebookPage(args)).rejects.toThrow("injected snapshot failure");
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(0);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: f.account.id } })).boostedFacebookSyncState).toBeNull();
    failure.snapshot = false;
    expect(await persistFacebookPage(args)).toMatchObject({ saved: true, discovered: 1 });
    expect(await db.postViewSnapshot.count({ where: { platformPost: { connectedAccountId: f.account.id } } })).toBe(1);
  });
  it("rejects unboosting or detach between the scrape and write", async () => {
    const f = await fixture();
    await db.campaign.update({ where: { id: f.account.campaignId! }, data: { fulfilment: "NORMAL" } });
    expect(await persistFacebookPage({ ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 })).toMatchObject({ saved: false });
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(0);
    await db.campaign.update({ where: { id: f.account.campaignId! }, data: { fulfilment: "BOOSTED" } });
    await db.connectedAccount.update({ where: { id: f.account.id }, data: { disconnectedAt: NOW } });
    expect(await persistFacebookPage({ ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 })).toMatchObject({ saved: false });
  });
  it("rejects ownership transfer after provider fetch", async () => {
    const f = await fixture();
    const other = await fixture();
    await db.connectedAccount.delete({ where: { id: other.account.id } });
    await db.connectedAccount.update({ where: { id: f.account.id }, data: { userId: other.account.userId } });
    expect(await persistFacebookPage({ ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 })).toMatchObject({ saved: false });
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(0);
  });
  it("uses the existing reel row and keeps concurrently higher stored metrics", async () => {
    const f = await fixture();
    const row = await db.platformPost.create({ data: { connectedAccountId: f.account.id, platform: "FACEBOOK", platformPostId: "100", permalinkUrl: page().posts[0].url, postedAt: NOW, viewCount: 300, likeCount: 20, commentCount: 5 } });
    expect(await persistFacebookPage({ ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14 })).toMatchObject({ discovered: 0, updated: 1 });
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(1);
    expect(await db.platformPost.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ viewCount: 300, likeCount: 20, commentCount: 5 });
  });
  it("revalidates a same-owner PFM Facebook source while persisting onto the IG analytics owner", async () => {
    const f = await fixture();
    const source = await db.connectedAccount.create({ data: { userId: f.account.userId, platform: "FACEBOOK", provider: "POST_FOR_ME", username: "page-source", platformUserId: "123", providerAccountId: "pfm-123", accessToken: "synthetic-credential" } });
    const trustedSource = { id: source.id, userId: source.userId, platformUserId: source.platformUserId, providerAccountId: source.providerAccountId };
    expect(await persistFacebookPage({ ...f, expected: null, page: page(), now: NOW, siteFreezeDays: 14, trustedSource })).toMatchObject({ saved: true, discovered: 1 });
    expect(await db.platformPost.findFirstOrThrow({ where: { connectedAccountId: f.account.id } })).toMatchObject({ platform: "FACEBOOK", platformPostId: "100" });
    expect(await db.connectedAccount.count({ where: { userId: f.account.userId, platform: "FACEBOOK", provider: "PARTNER" } })).toBe(0);

    const next = (await db.connectedAccount.findUniqueOrThrow({ where: { id: f.account.id } })).boostedFacebookSyncState;
    await db.connectedAccount.update({ where: { id: source.id }, data: { userId: (await fixture()).account.userId } });
    expect(await persistFacebookPage({ account: f.account, expected: next, state: { ...f.state, revision: 1 }, page: page("200"), now: NOW, siteFreezeDays: 14, trustedSource })).toMatchObject({ saved: false });
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(1);
  });
  it("resumes beyond a bounded first pass and only finishes on the terminal page", async () => {
    const f = await fixture();
    // Hide earlier fixtures from the worker's roster; their own rows remain for cleanup.
    await db.connectedAccount.updateMany({ where: { id: { not: f.account.id }, userId: { in: users } }, data: { disconnectedAt: NOW } });
    const scraper = { resolvePage: vi.fn().mockResolvedValue("123"), posts: vi.fn().mockResolvedValueOnce(page("100", "page2")).mockResolvedValueOnce(page("200", null)) };
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 })).toMatchObject({ pages: 1, discovered: 1 });
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: f.account.id } })).boostedFacebookSyncState).toMatchObject({ cursor: "page2", completedAt: null });
    expect(await runBoostedFacebookRefresh({ scraper, now: () => NOW, maxPages: 1 })).toMatchObject({ pages: 1, discovered: 1 });
    expect(scraper.posts).toHaveBeenLastCalledWith("123", "page2", undefined);
    expect(await db.platformPost.count({ where: { connectedAccountId: f.account.id } })).toBe(2);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: f.account.id } })).boostedFacebookSyncState).toMatchObject({ cursor: null, completedAt: NOW.toISOString() });
  });
});

describe("public profile identity on the existing boosted rail",()=>{
 it("commits one profile checkpoint across concurrent retries and rejects changed selection",async()=>{
  const f=await fixture();const expected={v:0,resourceKind:"PROFILE"};
  await db.connectedAccount.update({where:{id:f.account.id},data:{boostedFacebookSyncState:expected}});
  const state={...f.state,resourceKind:"PROFILE" as const};
  const results=await Promise.all(Array.from({length:4},()=>persistFacebookPage({account:f.account,expected,state,page:page(),now:NOW,siteFreezeDays:14})));
  expect(results.filter(x=>x.saved)).toHaveLength(1);
  expect((await db.connectedAccount.findUniqueOrThrow({where:{id:f.account.id}})).boostedFacebookSyncState).toMatchObject({resourceKind:"PROFILE",revision:1});
  await db.connectedAccount.update({where:{id:f.account.id},data:{boostedFacebookSyncState:{v:0,resourceKind:"PAGE"}}});
  expect(await persistFacebookPage({account:f.account,expected,state,page:page("200"),now:NOW,siteFreezeDays:14})).toMatchObject({saved:false});
  expect(await db.platformPost.count({where:{connectedAccountId:f.account.id}})).toBe(1);
 });
 it("does not write profile discovery onto authenticated PostForMe accounts",async()=>{
  const f=await fixture();await db.connectedAccount.update({where:{id:f.account.id},data:{provider:"POST_FOR_ME",accessToken:"synthetic-credential"}});
  expect(await persistFacebookPage({...f,expected:null,page:page(),now:NOW,siteFreezeDays:14})).toMatchObject({saved:false});
  expect(await db.platformPost.count({where:{connectedAccountId:f.account.id}})).toBe(0);
 });
});
