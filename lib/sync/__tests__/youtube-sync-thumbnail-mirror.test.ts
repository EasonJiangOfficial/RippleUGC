/**
 * syncYouTubePosts must mirror each video's thumbnail to durable storage
 * BEFORE the upsert loop — closing the LAST PlatformPost producer that stored
 * a third-party URL directly (the IG, TikTok and PFM paths already mirror).
 *
 * Unlike IG/TikTok, `i.ytimg.com` URLs are not signed and do not expire, so
 * this is not fixing a live rot bug for YouTube — it makes the invariant
 * "every stored thumbnail lives on OUR storage" hold for the whole
 * PlatformPost model instead of three quarters of it, which is what stops a
 * future ingest path from quietly reintroducing the hole.
 *
 * Mock pattern mirrors lib/sync/__tests__/tiktok-sync-thumbnail-mirror.test.ts.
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
    connectedAccount: { update: vi.fn() },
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
  // Keep the REAL pure helpers so the mediaUrl/thumbnailMirroredAt mapping
  // under test is production code, not a re-implementation.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});

import { prisma } from "@/lib/prisma";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";

const YT_THUMB = "https://i.ytimg.com/vi/vid-1/hqdefault.jpg";
const DURABLE =
  "https://media.rippleugc.com/inspiration/example-videos/platformpost-youtube-vid-1.jpg";

function videoItem(over: Record<string, unknown> = {}) {
  return {
    id: "vid-1",
    snippet: {
      title: "clip",
      publishedAt: new Date().toISOString(),
      thumbnails: { high: { url: YT_THUMB } },
    },
    statistics: { viewCount: "8000", likeCount: "5", commentCount: "1" },
    ...over,
  };
}

/**
 * syncYouTubePosts issues: channels.list (uploads playlist) → playlistItems.list
 * (ids) → videos.list (details) → channels.list (stats). Stage them in order.
 */
function stageApi(items: Array<Record<string, unknown>>) {
  vi.mocked(axios.get)
    .mockResolvedValueOnce({
      data: { items: [{ contentDetails: { relatedPlaylists: { uploads: "UUchan-1" } } }] },
    } as never)
    .mockResolvedValueOnce({
      data: { items: items.map((i) => ({ contentDetails: { videoId: i.id } })) },
    } as never)
    .mockResolvedValueOnce({ data: { items } } as never)
    .mockResolvedValue({ data: { items: [{ statistics: {} }] } } as never);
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

describe("syncYouTubePosts — mirrors thumbnails at write time", () => {
  it("mirrors BEFORE the upsert loop, keyed platformpost-youtube-<id>", async () => {
    stageApi([videoItem()]);

    await syncYouTubePosts("acc-1", "chan-1", "token");

    // ONE bounded batch for the whole page — not a per-video call.
    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    expect(mirrorThumbnailsMock.mock.calls[0][0]).toEqual([
      { key: "platformpost-youtube-vid-1", url: YT_THUMB },
    ]);
  });

  it("stores the DURABLE mirrored url + a mirroredAt stamp on BOTH create and update", async () => {
    stageApi([videoItem()]);

    await syncYouTubePosts("acc-1", "chan-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const create = call.create as Record<string, unknown>;
    const update = call.update as Record<string, unknown>;
    expect(create.mediaUrl).toBe(DURABLE);
    expect(update.mediaUrl).toBe(DURABLE);
    // The stamp is what makes a never-mirrored row findable; a durable write
    // must set it, or a healthy row looks broken to the sweep.
    expect(create.thumbnailMirroredAt).toBeInstanceOf(Date);
    expect(update.thumbnailMirroredAt).toBeInstanceOf(Date);
  });

  it("falls back to the original url with a NULL stamp when mirroring fails (fail-open)", async () => {
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    stageApi([videoItem()]);

    // The sync must COMPLETE cleanly — a mirror failure can never abort it.
    const result = await syncYouTubePosts("acc-1", "chan-1", "token");
    expect(result).toEqual({ synced: 1, errors: 0 });

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const create = call.create as Record<string, unknown>;
    expect(create.mediaUrl).toBe(YT_THUMB);
    // NOT stamped — this row is exactly what the sweep must surface.
    expect(create.thumbnailMirroredAt).toBeNull();
  });

  it("writes null (not undefined) when the snippet carries no thumbnail", async () => {
    stageApi([
      videoItem({
        snippet: { title: "clip", publishedAt: new Date().toISOString() },
      }),
    ]);

    await syncYouTubePosts("acc-1", "chan-1", "token");

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect((call.create as Record<string, unknown>).mediaUrl).toBeNull();
  });
});
