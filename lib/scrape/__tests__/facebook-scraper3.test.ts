import { beforeEach, describe, expect, it, vi } from "vitest";
const cooldown = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => cooldown }));
vi.mock("@/lib/capacity/instrument", () => ({ meterRapidApiRequest: vi.fn(), captureRapidApiHeaders: vi.fn() }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn().mockResolvedValue({ ok: true }) }));
import { createFacebookScraper, createFacebookResourceScraper, parseFacebookPostPage, facebookRetryDelay } from "../facebook-scraper3";
import { meterUsage } from "@/lib/usage/meter";
it("does not spend a provider request after an advisory was cancelled", async () => {
  const controller = new AbortController(); controller.abort();
  const fetch = vi.fn();
  await expect(createFacebookResourceScraper("PROFILE", { signal: controller.signal, fetch }).resolveAccount("handle")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
const post = (over = {}) => ({ post_id: "900", url: "https://www.facebook.com/reel/100/", timestamp: 1788548524, author: { id: "123" }, video: "https://www.facebook.com/reel/100/", video_view_count: 150, reactions_count: 10, comments_count: 2, reshare_count: 1, ...over });
beforeEach(() => { vi.clearAllMocks(); cooldown.get.mockResolvedValue(null); cooldown.set.mockResolvedValue("OK"); });
describe("Facebook Scraper3 public payload", () => {
  it("uses permalink reel ID rather than the different feed post ID", () => {
    const p = parseFacebookPostPage({ results: [post()], cursor: "next" }, "123");
    expect(p.posts[0]).toMatchObject({ id: "100", sourceId: "900", views: 150, likes: 10, mediaType: "VIDEO" });
    expect(p.cursor).toBe("next");
  });
  it("preserves hidden metrics as null, including invalid/overflow counts", () => {
    const p = parseFacebookPostPage({ results: [post({ video_view_count: null, reactions_count: -1, comments_count: 3e20 })], cursor: null }, "123");
    expect(p.posts[0]).toMatchObject({ views: null, likes: null, comments: null });
  });
  it("deduplicates page overlaps and keeps highest observed counts", () => {
    const p = parseFacebookPostPage({ results: [post(), post({ video_view_count: 120, reactions_count: 20 })], cursor: null }, "123");
    expect(p.posts).toHaveLength(1);
    expect(p.posts[0]).toMatchObject({ views: 150, likes: 20 });
  });
  it.each([{ results: [] }, { results: null, cursor: null }, { results: [post({ timestamp: null })] }, { results: [post({ author: { id: "other" } })] }, { results: [post({ url: "https://evil.example/reel/100" })] }])("rejects invalid pages without turning them into empty completed scans", value => {
    expect(() => parseFacebookPostPage(value, "123")).toThrow("payload");
  });
  it("accepts terminal empty feeds", () => expect(parseFacebookPostPage({ results: [], cursor: null }, "123")).toEqual({ posts: [], cursor: null }));
});
describe("documented requests and retries", () => {
  it("resolves a handle and forwards the opaque cursor and UTC date bounds", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ page_id: "123" }))).mockResolvedValueOnce(new Response(JSON.stringify({ results: [post()], cursor: "next" })));
    const client = createFacebookScraper({ apiKey: "synthetic-key", fetch });
    expect(await client.resolvePage("facebook")).toBe("123");
    await client.posts("123", "opaque+/=", "2026-08-01");
    expect(String(fetch.mock.calls[0][0])).toContain("/page/page_id?url=https%3A%2F%2Ffacebook.com%2Ffacebook");
    const url = new URL(fetch.mock.calls[1][0]);
    expect(url.pathname).toBe("/page/posts");
    expect(url.searchParams.get("cursor")).toBe("opaque+/=");
    expect(url.searchParams.get("start_date")).toBe("2026-08-01");
    expect(fetch.mock.calls[1][1]).toMatchObject({ redirect: "error", headers: { "X-RapidAPI-Host": "facebook-scraper3.p.rapidapi.com" } });
    expect(meterUsage).toHaveBeenCalledTimes(2);
  });
  it("429 preserves Retry-After and performs no immediate retry", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "120" } }));
    await expect(createFacebookScraper({ apiKey: "test", fetch }).posts("123", null)).rejects.toMatchObject({ kind: "rate-limit", retryAfterMs: 120000 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(meterUsage).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 500, 503])("classifies HTTP %i without exposing provider response bodies", async status => {
    const fetch = vi.fn().mockResolvedValue(new Response("private provider data", { status }));
    await expect(createFacebookScraper({ apiKey: "test", fetch }).posts("123", null)).rejects.toMatchObject({ kind: status < 500 ? "config" : "transient" });
  });
  it("rejects repeated cursors instead of declaring history complete", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [], cursor: "same" })));
    await expect(createFacebookScraper({ apiKey: "test", fetch }).posts("123", "same")).rejects.toMatchObject({ kind: "payload" });
  });
  it("shares a persisted Retry-After cooldown across accounts before any request", async () => {
    cooldown.get.mockResolvedValue(String(Date.parse("2026-09-07T08:02:00Z")));
    const fetch = vi.fn();
    await expect(createFacebookScraper({ apiKey: "test", fetch, now: () => new Date("2026-09-07T08:00:00Z") }).posts("other-account", null)).rejects.toMatchObject({ kind: "rate-limit", retryAfterMs: 120000 });
    expect(fetch).not.toHaveBeenCalled();
    expect(meterUsage).not.toHaveBeenCalled();
  });
  it("supports HTTP-date Retry-After", () => expect(facebookRetryDelay("Mon, 07 Sep 2026 08:02:00 GMT", new Date("2026-09-07T08:00:00Z"))).toBe(120000));
});

describe("public profile provider contract", () => {
  it.each(["opaque_profile_id", "pfbid0abc-XYZ_123"])("accepts an opaque resolved resource id %s", async resourceId => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ profile_id: resourceId })));
    await expect(createFacebookResourceScraper("PROFILE", { apiKey: "synthetic", fetch }).resolveAccount("public-handle")).resolves.toBe(resourceId);
  });
  it("passes a validated public-profile URL to the resolver without query tracking", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ profile_id: "opaque_profile_id" })));
    await createFacebookResourceScraper("PROFILE", { apiKey: "synthetic", fetch }).resolveAccount("https://m.facebook.com/profile.php?id=123&utm_source=x");
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("url")).toBe("https://www.facebook.com/profile.php?id=123");
  });
  it("uses verified profile resolver and cursor endpoint without page fallback", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ profile_id: "4" }))).mockResolvedValueOnce(new Response(JSON.stringify({ results: [post({author:{id:"4"},video_view_count:null})], cursor:"opaque-next" })));
    const client=createFacebookResourceScraper("PROFILE",{apiKey:"synthetic",fetch});
    expect(await client.resolveAccount("public-handle")).toBe("4");
    const result=await client.posts("4","opaque+/=","2026-09-01");
    const resolver=new URL(fetch.mock.calls[0][0]);const feed=new URL(fetch.mock.calls[1][0]);
    expect(resolver.pathname).toBe("/profile/profile_id");expect(resolver.searchParams.get("url")).toBe("https://facebook.com/public-handle");
    expect(feed.pathname).toBe("/profile/posts");expect(feed.searchParams.get("profile_id")).toBe("4");expect(feed.searchParams.get("cursor")).toBe("opaque+/=");expect(feed.searchParams.get("start_date")).toBe("2026-09-01");
    expect(result.posts[0].views).toBeNull();expect(result.cursor).toBe("opaque-next");
  });
  it.each([undefined,{id:"another"}])("refuses unverified profile authors",async author=>{
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({results:[post({author})],cursor:null})));
    await expect(createFacebookResourceScraper("PROFILE",{apiKey:"synthetic",fetch}).posts("4",null)).rejects.toMatchObject({kind:"payload"});
  });
  it("keeps numeric source identity for unstable pfbid links",()=>{
    const p=parseFacebookPostPage({results:[post({url:"https://facebook.com/user/posts/pfbidABC",post_id:"321"})],cursor:null},"123",true);
    expect(p.posts[0].id).toBe("321");
  });
});
