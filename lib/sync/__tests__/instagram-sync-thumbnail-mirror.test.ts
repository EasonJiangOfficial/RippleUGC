/**
 * syncInstagramPosts must mirror each post's thumbnail to durable storage
 * BEFORE the upsert loop — the write-time counterpart to the sync path's
 * heal-on-serve fallback. IG's `thumbnail_url`/`media_url` are signed CDN
 * urls that expire within hours; once expired, PlatformPost.mediaUrl renders
 * blank until a viewer's request happens to trigger /api/thumbnail's
 * heal-on-serve recovery. Mirroring at sync time (while the url is fresh,
 * straight off the Graph API response) removes that window.
 *
 * Mock pattern mirrors lib/scrape/__tests__/refresh-public-creator-thumbnail-mirror.test.ts
 * (the established mirror-before-upsert test shape) and
 * lib/sync/__tests__/instagram-permalink.test.ts (the instagram-sync mock shape).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
  };
});

const mockConnectedAccountFindUnique = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockOverrideFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockConnectedAccountFindUnique(...args),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    creatorPaymentOverride: {
      findFirst: (...args: unknown[]) => mockOverrideFindFirst(...args),
    },
  },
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

import { syncInstagramPosts } from "@/lib/sync/instagram-sync";

function igMediaResponse(items: Array<Record<string, unknown>>) {
  return { data: { data: items, paging: {} } };
}

/** Read a specific platformPost.upsert call's create/update mediaUrl. */
function upsertMediaUrls(callIndex = 0): {
  create: string | null;
  update: string | null;
} {
  const call = mockPlatformPostUpsert.mock.calls[callIndex][0] as {
    create: { mediaUrl: string | null };
    update: { mediaUrl: string | null };
  };
  return { create: call.create.mediaUrl, update: call.update.mediaUrl };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockConnectedAccountFindUnique.mockResolvedValue({
    userId: "creator-1",
    campaign: null,
  });
  mockOverrideFindFirst.mockResolvedValue(null);
  mockPlatformPostUpsert.mockResolvedValue({});
  // Default: mirror succeeds, returning a durable media.rippleugc.com url.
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

describe("syncInstagramPosts — mirrors thumbnails at write time", () => {
  it("mirrors BEFORE the upsert loop, keyed platformpost-instagram-<id>", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          thumbnail_url: "https://scontent.cdninstagram.com/thumb.jpg",
          view_count: 10,
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    const items = mirrorThumbnailsMock.mock.calls[0][0];
    expect(items).toEqual([
      {
        key: "platformpost-instagram-18354684430209500",
        url: "https://scontent.cdninstagram.com/thumb.jpg",
      },
    ]);
  });

  it("stores the DURABLE mirrored url on BOTH create and update", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          thumbnail_url: "https://scontent.cdninstagram.com/thumb.jpg",
          view_count: 10,
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const durable =
      "https://media.rippleugc.com/inspiration/example-videos/platformpost-instagram-18354684430209500.jpg";
    const { create, update } = upsertMediaUrls();
    expect(create).toBe(durable);
    expect(update).toBe(durable);
  });

  it("falls back to media_url when thumbnail_url is absent", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209501",
          media_type: "IMAGE",
          timestamp: new Date().toISOString(),
          media_url: "https://scontent.cdninstagram.com/media.jpg",
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const items = mirrorThumbnailsMock.mock.calls[0][0];
    expect(items[0].url).toBe("https://scontent.cdninstagram.com/media.jpg");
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
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209500",
          media_type: "REELS",
          timestamp: new Date().toISOString(),
          thumbnail_url: "https://scontent.cdninstagram.com/thumb.jpg",
          view_count: 10,
        },
      ]),
    );

    const result = await syncInstagramPosts("acc-1", "ig-user-1", "token");

    expect(result).toEqual({ synced: 1, errors: 0 });
    const { create, update } = upsertMediaUrls();
    expect(create).toBe("https://scontent.cdninstagram.com/thumb.jpg");
    expect(update).toBe("https://scontent.cdninstagram.com/thumb.jpg");
  });

  it("writes null (not undefined) when there is no thumbnail at all", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      igMediaResponse([
        {
          id: "18354684430209502",
          media_type: "IMAGE",
          timestamp: new Date().toISOString(),
        },
      ]),
    );

    await syncInstagramPosts("acc-1", "ig-user-1", "token");

    const { create, update } = upsertMediaUrls();
    expect(create).toBeNull();
    expect(update).toBeNull();
  });
});
