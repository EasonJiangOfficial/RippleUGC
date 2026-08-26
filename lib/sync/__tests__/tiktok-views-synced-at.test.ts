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
    }, platformPost: { upsert: vi.fn() } },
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
