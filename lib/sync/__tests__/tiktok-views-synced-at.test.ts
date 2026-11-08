/**
 * viewsSyncedAt freshness stamp — TikTok direct sync (test 12, TikTok path).
 * Create + non-frozen update stamp; frozen update does not.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import axios from "axios";

vi.mock("axios");
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    connectedAccount: { findUnique: vi.fn().mockResolvedValue(null) },
    platformPost: { upsert: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
  },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(async () => ({})),
}));

import { prisma } from "@/lib/prisma";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";

function video(over: Record<string, unknown> = {}) {
  return {
    id: "tt-1",
    title: "clip",
    cover_image_url: "https://x/c.jpg",
    create_time: Math.floor(Date.now() / 1000), // recent → not frozen
    view_count: 8000,
    like_count: 5,
    comment_count: 1,
    share_count: 2,
    ...over,
  };
}

function listResponse(videos: Record<string, unknown>[]) {
  return { data: { data: { videos, has_more: false, cursor: null } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);
});

describe("syncTikTokPosts — viewsSyncedAt stamp", () => {
  it("stamps viewsSyncedAt on BOTH create and the non-frozen update branch", async () => {
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video()]) as never);

    await syncTikTokPosts("acc-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.viewsSyncedAt).toBeInstanceOf(Date);
    expect(call.create.viewCount).toBe(8000);
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeInstanceOf(Date);
    expect((call.update as Record<string, unknown>).viewCount).toBe(8000);
  });

  it("keeps the cutoff-second video and stops before fetching older pages", async () => {
    const boundary = Math.floor(Date.now() / 1000) - 14 * 86_400;
    vi.mocked(axios.post).mockResolvedValueOnce({
      data: { data: {
        videos: [
          video({ id: "boundary", create_time: boundary, cover_image_url: undefined }),
          video({ id: "old", create_time: boundary - 1 }),
        ],
        has_more: true,
        cursor: (boundary - 1) * 1000,
      } },
    });

    const result = await syncTikTokPosts("acc-1", "token", {
      orgRefreshAt: new Date((boundary + 14 * 86_400) * 1000),
      viewFreezeDays: 7,
    });

    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.platformPost.upsert).mock.calls.map(([args]) => args.create.platformPostId))
      .toEqual(["boundary"]);
  });

  it("does NOT stamp viewsSyncedAt on the FROZEN update branch", async () => {
    const oldTime = Math.floor((Date.now() - 100 * 24 * 60 * 60 * 1000) / 1000);
    vi.mocked(axios.post).mockResolvedValueOnce(
      listResponse([video({ create_time: oldTime })]) as never,
    );

    await syncTikTokPosts("acc-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewCount).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewsFrozen).toBe(true);
  });
});

// The cross-rail dedupe (lib/finances/cross-rail-dedupe.ts) keys a TikTok clip
// on the numeric id in its permalink. A login copy with no permalink can never
// match its tracking-only twin, so the login sync must write one.
describe("syncTikTokPosts — permalinkUrl for the cross-rail dedupe", () => {
  it("asks TikTok for share_url and writes it on create and update", async () => {
    const share = "https://www.tiktok.com/@maya.ugc/video/7301234567890123456?is_from_webapp=1";
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video({ id: "7301234567890123456", share_url: share })]) as never);

    await syncTikTokPosts("acc-1", "token");

    const [, , config] = vi.mocked(axios.post).mock.calls[0]!;
    expect(String((config as { params: { fields: string } }).params.fields).split(",")).toContain("share_url");
    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.permalinkUrl).toBe(share);
    expect((call.update as Record<string, unknown>).permalinkUrl).toBe(share);
  });

  it.each([
    ["no share_url", undefined],
    ["a vm.tiktok.com short link with no id", "https://vm.tiktok.com/ZMabc123/"],
  ])("falls back to the id-keyed canonical form on %s", async (_l, share_url) => {
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video({ id: "7301234567890123456", share_url })]) as never);

    await syncTikTokPosts("acc-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.permalinkUrl).toBe("https://www.tiktok.com/@_/video/7301234567890123456");
  });
});

