import { afterEach, expect, it, vi } from "vitest";
import live from "../../lib/swello/__tests__/fixtures/swello-live-2026-10-19.json";

// The script reads GET /v1/posts through the STRICT posts() page. The live feed
// carries six Snapchat rows (date-only posted_at, the new `late` field); they
// must parse and simply not match an Instagram operation.
const f = vi.hoisted(() => ({
  ops: vi.fn(), target: vi.fn(), platformPosts: vi.fn(), sync: vi.fn(), disconnect: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  swelloOperation: { findMany: f.ops }, postTarget: { findFirst: f.target },
  platformPost: { findMany: f.platformPosts }, $disconnect: f.disconnect,
} }));
vi.mock("@/lib/swello/config", () => ({ swelloConfig: () => ({ apiKey: "sw_test" }), SWELLO_ORIGIN: "https://api.swello.ai", validateSwelloConfig: (c: unknown) => c }));
vi.mock("@/lib/swello/status-sync", () => ({ safeSwelloPostUrl: (url: string | null) => url, syncSwelloPostStatuses: f.sync }));
vi.mock("@/lib/swello/native-post-identity", () => ({ swelloNativePostIdentity: (url: string | null) => url ? "DQ1" : null, swelloNativePostUrlAliases: (url: string) => [url] }));

afterEach(() => { vi.unstubAllGlobals(); process.exitCode = undefined; });

it("a feed page with the live Snapchat rows does not break the backfill", async () => {
  const instagram = { object: "post", id: "instagram_1", platform: "instagram", account: "kentinvests", account_id: 749, content_id: 20001, status: "posted",
    url: "https://www.instagram.com/reel/DQ1/", posted_at: "2026-10-18T15:00:00Z", stats: { views: 1, likes: 0, comments: 0 } };
  const page = { ...live.snapchatPostsPage, total: 7, posts: [...live.snapchatPostsPage.posts, instagram] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: page }), { status: 200 })));
  f.ops.mockResolvedValue([{ id: "op1", clientReference: "ref1", remotePostId: "instagram_1", remoteAccountId: 749, remoteContentId: 20001, scheduledPostId: "p1", accountMapping: { platform: "INSTAGRAM", connectedAccountId: "ig" } }]);
  f.target.mockResolvedValue({ id: "t1", status: "PUBLISHED", platformPostId: null, platformPost: null });
  f.platformPosts.mockResolvedValue([{ id: "pp1", scheduledPostTargetId: null }]);
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { logs.push(String(line)); });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  await import("../backfill-swello-posted-urls");
  await vi.waitFor(() => expect(f.disconnect).toHaveBeenCalled());
  expect(errors).not.toHaveBeenCalled();
  expect(process.exitCode).toBeUndefined();
  expect(logs.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)).toEqual([
    { operation: "op1", target: "t1", platform: "INSTAGRAM", remotePostId: "instagram_1", verdict: "WOULD_LINK", platformPost: "pp1" },
  ]);
});
