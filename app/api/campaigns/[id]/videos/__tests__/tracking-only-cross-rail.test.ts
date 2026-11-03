/**
 * GET /api/campaigns/[id]/videos — one clip on a tracking-only handle row AND
 * the student's login row for the same account is ONE video card (owner
 * 2026-11-03, D10). The deal page's per-platform post counts read this list.
 *
 * Harness lifted from route.test.ts in this directory. Prisma is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  platformPost: { findMany: vi.fn() },
  siteSettings: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";
import { invalidateSettingsCache } from "@/lib/site-settings";

const params = Promise.resolve({ id: "c1" });

function platformPost(overrides: Record<string, unknown>) {
  return {
    platform: "INSTAGRAM",
    platformPostId: "pp",
    caption: "caption",
    mediaUrl: "https://cdn/thumb.jpg",
    mediaType: "VIDEO",
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-11-01T00:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    manualEarningsOverride: null,
    paymentPerVideoSnapshot: null,
    connectedAccount: { username: "maya", platform: "INSTAGRAM" },
    unifiedVideoLink: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  invalidateSettingsCache();
  mockPrisma.siteSettings.findUnique.mockResolvedValue({ id: "default", viewFreezeDays: 14 });
  mockPrisma.campaign.findFirst.mockResolvedValue({
    connectedAccounts: [{ id: "handle-ig" }, { id: "login-ig" }, { id: "login-tt" }],
  });
});

async function videos() {
  const res = await GET(new NextRequest("http://localhost/api/campaigns/c1/videos"), { params });
  expect(res.status).toBe(200);
  return (await res.json()).videos as Array<{
    id: string;
    totalViews: number;
    posts: Array<{ id: string; platform: string }>;
  }>;
}

describe("a clip on both the handle row and the login row", () => {
  it("is one card, and the kept copy keeps its cross-platform group", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      // The handle row's scrape of the reel: no group yet.
      platformPost({ id: "pp-handle", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/ABC/", viewCount: 900 }),
      // The login row's copy of the same reel, matched with a TikTok post.
      platformPost({ id: "pp-login", connectedAccountId: "login-ig", permalinkUrl: "https://instagram.com/p/ABC", viewCount: 1000, unifiedVideoLink: { unifiedVideoId: "uv-1" } }),
      platformPost({ id: "pp-tt", platform: "TIKTOK", connectedAccountId: "login-tt", permalinkUrl: "https://www.tiktok.com/@maya/video/1", viewCount: 500, unifiedVideoLink: { unifiedVideoId: "uv-1" }, connectedAccount: { username: "maya", platform: "TIKTOK" } }),
    ]);
    const list = await videos();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("uv-1");
    expect(list[0].posts.map((p) => p.id).sort()).toEqual(["pp-login", "pp-tt"]);
    // A video's views are its best platform (#1876): IG 1000 vs TikTok 500,
    // with the handle row's 900 copy dropped as a cross-rail duplicate.
    expect(list[0].totalViews).toBe(1000);
    const instagram = list.flatMap((v) => v.posts).filter((p) => p.platform === "INSTAGRAM");
    expect(instagram).toHaveLength(1);
  });

  it("selects the fields the dedupe reads", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([]);
    await videos();
    const select = mockPrisma.platformPost.findMany.mock.calls[0][0].select;
    expect(select).toMatchObject({ connectedAccountId: true, permalinkUrl: true });
  });

  it("two different clips stay two cards", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValueOnce([
      platformPost({ id: "pp-a", connectedAccountId: "handle-ig", permalinkUrl: "https://www.instagram.com/reel/AAA/" }),
      platformPost({ id: "pp-b", connectedAccountId: "login-ig", permalinkUrl: "https://www.instagram.com/reel/BBB/" }),
    ]);
    expect(await videos()).toHaveLength(2);
  });
});
