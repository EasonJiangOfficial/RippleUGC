/**
 * syncTikTokPosts must mirror each video's cover image to durable storage
 * BEFORE the upsert loop — same write-time fix as the Instagram sync path
 * (lib/sync/__tests__/instagram-sync-thumbnail-mirror.test.ts). TikTok's
 * `cover_image_url` is a signed CDN url that expires within hours; mirroring
 * at sync time (while the url is fresh, straight off the TikTok API
 * response) means PlatformPost.mediaUrl never depends on a viewer's request
 * happening to trigger /api/thumbnail's heal-on-serve recovery.
 *
 * Mock pattern mirrors lib/sync/__tests__/tiktok-views-synced-at.test.ts.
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
    platformPost: { upsert: vi.fn() },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
  },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(async () => ({})),
}));

const { mirrorThumbnailsMock } = vi.hoisted(() => ({
  mirrorThumbnailsMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});

import { prisma } from "@/lib/prisma";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";

function video(over: Record<string, unknown> = {}) {
  return {
    id: "tt-1",
    title: "clip",
    cover_image_url: "https://p16-sign.tiktokcdn-us.com/cover.jpg",
    create_time: Math.floor(Date.now() / 1000),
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
  mirrorThumbnailsMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? {
              url: `https://media.rippleugc.com/inspiration/example-videos/${it.key}.jpg`,
              durable: true,
            }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
});

describe("syncTikTokPosts — mirrors thumbnails at write time", () => {
  it("mirrors BEFORE the upsert loop, keyed platformpost-tiktok-<id>", async () => {
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video()]) as never);

    await syncTikTokPosts("acc-1", "token");

    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      {
        key: "platformpost-tiktok-tt-1",
        url: "https://p16-sign.tiktokcdn-us.com/cover.jpg",
      },
    ]);
  });

  it("stores the DURABLE mirrored url on BOTH create and update", async () => {
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video()]) as never);

    await syncTikTokPosts("acc-1", "token");

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/platformpost-tiktok-tt-1.jpg";
    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.mediaUrl).toBe(durable);
    expect((call.update as Record<string, unknown>).mediaUrl).toBe(durable);
  });

  it("does NOT throw and falls back to the original url when mirroring fails (fail-open)", async () => {
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    vi.mocked(axios.post).mockResolvedValueOnce(listResponse([video()]) as never);

    const result = await syncTikTokPosts("acc-1", "token");

    expect(result.errors).toBe(0);
    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.mediaUrl).toBe("https://p16-sign.tiktokcdn-us.com/cover.jpg");
    expect((call.update as Record<string, unknown>).mediaUrl).toBe(
      "https://p16-sign.tiktokcdn-us.com/cover.jpg",
    );
  });

  it("writes null (not undefined) when there is no cover image", async () => {
    vi.mocked(axios.post).mockResolvedValueOnce(
      listResponse([video({ cover_image_url: undefined })]) as never,
    );

    await syncTikTokPosts("acc-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(call.create.mediaUrl).toBeNull();
    expect((call.update as Record<string, unknown>).mediaUrl).toBeNull();
  });
});
