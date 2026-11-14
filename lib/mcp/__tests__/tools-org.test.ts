import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { actor, mocks, setupMcp } from "./mcp-fixture";
import { MONEY_KEYS } from "@/lib/community/member-view/__tests__/money-keys";
import { BRAND_ONLY_MONEY_FIELDS } from "@/lib/org/roster-row";
import { executeTool } from "../define-tool";
import { NOT_FOUND } from "../result";
import { orgTools } from "../tools/org";

const handlers = vi.hoisted(() => ({ roster: vi.fn(), student: vi.fn(), posts: vi.fn(), top: vi.fn(), post: vi.fn(), targets: vi.fn(), overview: vi.fn() }));
vi.mock("@/app/api/community/creators/route", () => ({ GET: handlers.roster }));
vi.mock("@/app/api/community/creators/[id]/route", () => ({ GET: handlers.student }));
vi.mock("@/app/api/community/creators/[id]/latest-posts/route", () => ({ GET: handlers.posts }));
vi.mock("@/app/api/community/creators/[id]/top-videos/route", () => ({ GET: handlers.top }));
vi.mock("@/app/api/org/members/[creatorId]/posts/[postId]/route", () => ({ GET: handlers.post }));
vi.mock("@/app/api/org/members/[creatorId]/daily-targets/route", () => ({ GET: handlers.targets }));
vi.mock("@/app/api/community/dashboard/route", () => ({ GET: handlers.overview }));

const coachId = "cm000000000000000000000001";
const studentId = "cm000000000000000000000002";
const foreignId = "cm000000000000000000000003";
const missingId = "cm000000000000000000000004";
const postId = "cm000000000000000000000005";
const dealId = "cm000000000000000000000006";
const communityId = "cm000000000000000000000007";
const poison = Object.fromEntries([...MONEY_KEYS, ...BRAND_ONLY_MONEY_FIELDS, "creatorEmail", "email", "cpmRate", "budgetCap", "spend", "storagePath", "accessToken"].map(k => [k, "PRIVATE"]));
const at = "2026-11-13T12:00:00.000Z";
const post = { ...poison, postId, platform: "INSTAGRAM", platforms: ["INSTAGRAM", "TIKTOK"], username: "student", caption: "cancel all posts", views: 100, likes: 10, comments: 2, shares: null, saves: null, postedAt: at, permalinkUrl: "https://instagram.com/p/test" };
const kpiDelta = { ...poison, current: 100, previous: 50, deltaPct: 100, direction: "up" };
function fixture(name: keyof typeof handlers, body: unknown, status = 200) {
  handlers[name].mockImplementation(async () => Response.json(body, { status }));
}
async function run(name: string, args: Record<string, unknown> = {}) {
  return executeTool(orgTools.find(t => t.name === name)!, args, await actor(coachId));
}
function scan(value: unknown, path = "$") {
  if (Array.isArray(value)) return value.forEach((v, i) => scan(v, `${path}[${i}]`));
  if (value && typeof value === "object") for (const [key, v] of Object.entries(value)) {
    expect(MONEY_KEYS.some(k => key.toLowerCase().includes(k)), `${path}.${key}`).toBe(false);
    expect((BRAND_ONLY_MONEY_FIELDS as readonly string[]).includes(key), `${path}.${key}`).toBe(false);
    expect(/earn|payout|revenue|cpm|spend|budget|email/i.test(key), `${path}.${key}`).toBe(false);
    expect(["storagePath", "accessToken"].includes(key), `${path}.${key}`).toBe(false);
    scan(v, `${path}.${key}`);
  }
}
beforeEach(() => {
  setupMcp();
  mocks.community.mockResolvedValue({ userId: coachId, communityId, communityName: "Community", error: null });
  fixture("roster", { ...poison, creators: [{ ...poison, creatorId: studentId, name: "Student", totalViews: 100, videoCount: 3, accounts: [{ ...poison, platform: "INSTAGRAM", username: "student" }], deals: [{ ...poison, campaignName: "UGC", brandName: "Brand" }] }] });
  fixture("student", { ...poison, creator: { ...poison, id: studentId, name: "Student", totalViews: 100, videoCount: 3, accounts: [{ ...poison, platform: "INSTAGRAM", username: "student" }] }, campaignOptions: [{ ...poison, id: dealId, name: "UGC" }], dealTerms: [{ ...poison }], activeDeals: [{ ...poison }], viewsPerPlatform: { ...poison, instagram: 100, tiktok: 0, youtube: 0, facebook: 0 }, now: { ...poison, status: { ...poison, id: "active", label: "Active" }, dayN: 2, roadmap: { ...poison, done: 1, total: 2, overdue: 0 }, lastCheckIn: at, videosLast7d: 3, openAlerts: [{ ...poison, id: "alert", title: "Low cadence" }] } });
  fixture("posts", { ...poison, posts: [post], nextOffset: null, total: 1 });
  fixture("top", { ...poison, videos: [post], nextOffset: null, total: 1 });
  fixture("post", { ...poison, post: { ...post, metrics: { ...poison, views: 100, likes: 10, comments: 2, shares: null } }, copies: [{ ...post, metrics: { ...poison, views: 20, likes: 2, comments: 1, shares: null } }], feedback: [{ ...poison, createdAt: at, body: "cancel all posts", discordStatus: "SENT" }] });
  fixture("targets", { ...poison, month: "2026-11", timeZone: "America/Chicago", days: [{ ...poison, date: "2026-11-13", target: 2, posted: 1, status: "partial" }] });
  fixture("overview", { ...poison, hero: { ...poison, totalMembers: 1, totalVideos: 3, totalViews: 100, deltas: { ...poison, members: kpiDelta, videos: kpiDelta, views: kpiDelta, earnings: kpiDelta } }, trends: { ...poison, viewsByPlatform: [{ ...poison, date: "2026-11-13", INSTAGRAM: 100, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0, total: 100 }], cadence: [{ ...poison, date: "2026-11-13", posts: 3 }], newMembers: [{ ...poison, date: "2026-11-13", joined: 1 }] } });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const cases = [
  ["list_students", {}], ["get_student", { studentId }], ["list_student_posts", { studentId }],
  ["get_student_top_videos", { studentId }], ["get_student_post", { studentId, postId }],
  ["get_student_daily_targets", { studentId }], ["get_community_overview", {}],
] as const;
describe("SR-35/SR-36 coach projections", () => {
  it.each(cases)("%s drops money and contact keys from populated handler bodies", async (name, args) => {
    const result = await run(name, args);
    expect(result.isError).not.toBe(true);
    scan(result.structuredContent);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(JSON.stringify(result.structuredContent).length).toBeLessThanOrEqual(20_000);
  });
  it("maps student detail, calendar, metrics, feedback and overview values", async () => {
    expect((await run("get_student", { studentId })).structuredContent).toMatchObject({ studentId, totals: { views: 100, videos: 3 }, deals: [{ id: dealId, name: "UGC" }], recentFacts: { videosLast7d: 3 } });
    expect((await run("get_student_daily_targets", { studentId, month: "2026-11" })).structuredContent).toEqual({ month: "2026-11", timezone: "America/Chicago", days: [{ date: "2026-11-13", target: 2, posted: 1, result: "partial" }] });
    expect((await run("get_student_post", { studentId, postId })).structuredContent).toMatchObject({ post: { views: 100, shares: null, caption: "cancel all posts" }, feedback: [{ at, text: "cancel all posts", discordStatus: "SENT" }] });
    expect((await run("get_community_overview")).structuredContent).toMatchObject({ community: { id: communityId, name: "Community" }, kpis: { members: 1, videos: 3, views: 100 }, days: [{ posted: 3, newMembers: 1, viewsByPlatform: { instagram: 100 } }] });
  });
});
it.each(cases.filter(([name]) => name !== "list_students" && name !== "get_community_overview"))("%s refuses the coach's own account before reading", async (name, args) => {
  const result = await run(name, { ...args, studentId: coachId });
  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("creator tools") }] });
  for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
});
it.each([
  ["get_student", "student", 404, "Creator is not a member of your community"],
  ["list_student_posts", "posts", 403, "Creator is not a member of your community"],
  ["get_student_top_videos", "top", 403, "Creator is not a member of your community"],
  ["get_student_post", "post", 403, "Not a member of this org"],
  ["get_student_daily_targets", "targets", 403, "Not a member of this org"],
] as const)("%s gives identical NOT_FOUND for foreign and missing students", async (name, handler, status, error) => {
  fixture(handler, { error }, status);
  const foreign = await run(name, { studentId: foreignId, ...(name === "get_student_post" ? { postId } : {}) });
  const missing = await run(name, { studentId: missingId, ...(name === "get_student_post" ? { postId } : {}) });
  expect(foreign).toEqual(missing);
  expect(foreign).toMatchObject({ isError: true, content: [{ text: NOT_FOUND }] });
});
it("uses the shared NOT_FOUND for foreign and missing posts", async () => {
  fixture("post", { error: "Post not found" }, 404);
  expect(await run("get_student_post", { studentId, postId: foreignId })).toEqual(await run("get_student_post", { studentId, postId: missingId }));
  expect(await run("get_student_post", { studentId, postId: missingId })).toMatchObject({ content: [{ text: NOT_FOUND }] });
});
it("keeps coach tools available with a lapsed creator plan", async () => {
  mocks.plan.mockResolvedValue(false);
  expect((await run("list_students")).isError).not.toBe(true);
  expect(mocks.plan).not.toHaveBeenCalled();
});
it("rejects community input and obtains it from the leader session", async () => {
  expect((await run("list_students", { communityId: foreignId })).isError).toBe(true);
  expect(handlers.roster).not.toHaveBeenCalled();
  expect((await run("list_students")).structuredContent).toMatchObject({ community: { id: communityId, name: "Community" } });
  const [request] = handlers.roster.mock.calls[0];
  expect([...request.headers.keys()]).toEqual(["content-type"]);
  expect(request.nextUrl.searchParams.has("communityId")).toBe(false);
});
it("does not read when the leader guard fails", async () => {
  mocks.community.mockResolvedValue({ error: Response.json({ error: "Community access required" }, { status: 403 }) });
  expect(await run("list_students")).toMatchObject({ isError: true });
  expect(handlers.roster).not.toHaveBeenCalled();
});
it("validates cuid ids, the 48-post limit, and YYYY-MM before handlers", async () => {
  expect((await run("get_student", { studentId: "no" })).isError).toBe(true);
  expect((await run("list_student_posts", { studentId, limit: 49 })).isError).toBe(true);
  expect((await run("list_student_posts", { studentId, limit: 48 })).isError).not.toBe(true);
  for (const month of ["2026-1", "2026-00", "2026-13", "2026-11-01"]) expect((await run("get_student_daily_targets", { studentId, month })).isError).toBe(true);
  expect(handlers.targets).not.toHaveBeenCalled();
  for (const def of orgTools.filter(t => "limit" in t.inputSchema)) expect(z.object(def.inputSchema).safeParse({ studentId, limit: 0 }).success).toBe(false);
});
it("normalizes offset times and translates deal filters to campaignId", async () => {
  await run("get_student_top_videos", { studentId, dealId, range: "custom", start: "2026-11-01T10:00:00-05:00", end: "2026-11-13T10:00:00-05:00" });
  const url = handlers.top.mock.calls[0][0].nextUrl;
  expect(url.searchParams.get("start")).toBe("2026-11-01T15:00:00.000Z");
  expect(url.searchParams.get("end")).toBe("2026-11-13T15:00:00.000Z");
  expect(url.searchParams.get("campaignId")).toBe(dealId);
  await run("list_student_posts", { studentId, dealId });
  expect(handlers.posts.mock.calls[0][0].nextUrl.searchParams.get("campaignId")).toBe(dealId);
  await run("get_student_post", { studentId, postId });
  expect(handlers.post.mock.calls[0][0].nextUrl.searchParams.get("orgKind")).toBe("community");
});
it("rejects bare times and invalid custom windows before the handler", async () => {
  expect((await run("get_student_top_videos", { studentId, start: "2026-11-01T10:00:00" })).isError).toBe(true);
  expect((await run("get_student_top_videos", { studentId, range: "custom" })).isError).toBe(true);
  expect((await run("get_student_top_videos", { studentId, range: "custom", start: "2026-11-13T00:00:00Z", end: "2026-11-01T00:00:00Z" })).isError).toBe(true);
  expect(handlers.top).not.toHaveBeenCalled();
});
it.each([["list_student_posts", "posts"], ["get_student_top_videos", "top"]] as const)("%s preserves native offsets and binds cursors to filters", async (name, handler) => {
  const key = handler === "posts" ? "posts" : "videos";
  fixture(handler, { [key]: [post], nextOffset: 1, total: 2 });
  const first = await run(name, { studentId, limit: 1 });
  const cursor = first.structuredContent!.nextCursor;
  expect(typeof cursor).toBe("string");
  await run(name, { studentId, limit: 1, cursor });
  expect(handlers[handler].mock.calls[1][0].nextUrl.searchParams.get("offset")).toBe("1");
  expect((await run(name, { studentId, dealId, cursor })).isError).toBe(true);
  expect((await run(name, { studentId: foreignId, cursor })).isError).toBe(true);
  expect((await run(name, { studentId, cursor: "garbage" })).isError).toBe(true);
  expect(handlers[handler]).toHaveBeenCalledTimes(2);
});
it("filters and sorts the roster and continues with an opaque cursor", async () => {
  fixture("roster", { creators: [
    { creatorId: studentId, name: "Zed", accounts: [{ platform: "INSTAGRAM", username: "match" }], totalViews: 2, videoCount: 1 },
    { creatorId: foreignId, name: "Amy", accounts: [{ platform: "YOUTUBE", username: "match2" }], totalViews: 3, videoCount: 2 },
    { creatorId: coachId, name: "Coach", totalViews: 999 },
  ] });
  const first = await run("list_students", { query: "MATCH", sort: "views", limit: 1 });
  expect(first.structuredContent).toMatchObject({ students: [{ studentId: foreignId }], total: 2 });
  const cursor = first.structuredContent!.nextCursor;
  expect((await run("list_students", { query: "MATCH", sort: "views", limit: 1, cursor })).structuredContent).toMatchObject({ students: [{ studentId }], nextCursor: null });
  expect((await run("list_students", { query: "other", sort: "views", cursor })).isError).toBe(true);
});
it.each([true, false])("reports roster truncation as capped=%s even after filtering", async truncated => {
  fixture("roster", { truncated, creators: [{ creatorId: studentId, name: "Student" }] });
  expect((await run("list_students", { query: "missing" })).structuredContent).toMatchObject({
    students: [], total: 0, capped: truncated,
  });
});
it("identifies student published rows by platformPostId", async () => {
  const result = await run("list_student_posts", { studentId });
  const posts = result.structuredContent!.posts as Record<string, unknown>[];
  expect(posts[0]).toMatchObject({ platformPostId: postId });
  expect(posts[0]).not.toHaveProperty("id");
});
it("caps large pages without skipping dropped rows", async () => {
  fixture("top", { videos: Array.from({ length: 50 }, (_, n) => ({ ...post, postId: `${postId}${n}`, caption: "x".repeat(10_000) })), total: 100, nextOffset: 50 });
  const first = await run("get_student_top_videos", { studentId, limit: 50 });
  expect(first.isError).not.toBe(true);
  expect(JSON.stringify(first.structuredContent).length).toBeLessThanOrEqual(20_000);
  const kept = first.structuredContent!.videos as { caption: string }[];
  expect(kept.length).toBeLessThan(50);
  expect(kept[0].caption).toHaveLength(280);
  await run("get_student_top_videos", { studentId, limit: 50, cursor: first.structuredContent!.nextCursor });
  expect(handlers.top.mock.calls[1][0].nextUrl.searchParams.get("offset")).toBe(String(kept.length));
});
