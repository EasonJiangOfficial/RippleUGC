/**
 * POST_FOR_ME syncPosts — the YouTube default-thumbnail fix.
 *
 * ROOT CAUSE (owner screenshots: broken-image icons on YT rows while
 * TikTok/IG rows of the SAME video render): PFM's YouTube feed items rarely
 * carry a usable `media[0].thumbnail_url`, and `media[0].url` is the VIDEO
 * FILE — the old generic `thumbnail_url ?? url ?? null` mapping therefore
 * stored a non-image URL (broken <img>) or null (no thumbnail at all).
 *
 * FIX UNDER TEST: for YOUTUBE accounts, a feed item with no/blank thumbnail
 * defaults mediaUrl to the deterministic, never-expiring
 * `https://i.ytimg.com/vi/{videoId}/hqdefault.jpg` — on the CREATE branch,
 * the UPDATE branch, and the Ripple-phantom PROMOTION path. A real
 * `thumbnail_url` still wins, and non-YouTube platforms keep the original
 * mapping byte-identical.
 *
 * Mock pattern mirrors lib/providers/__tests__/post-for-me-permalink.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();
const mockPlatformPostFindUnique = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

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
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: (...args: unknown[]) => mockPlatformPostFindMany(...args),
      findUnique: (...args: unknown[]) => mockPlatformPostFindUnique(...args),
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-yt-001",
    userId: "user-001",
    campaignId: null,
    platform: "YOUTUBE",
    platformUserId: "yt-user-123",
    username: "alice",
    accessToken: "encrypted-placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: "sa_yt123",
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as unknown as ConnectedAccount;
}

const YT_ID = "dQw4w9WgXcQ";
const YT_FALLBACK = `https://i.ytimg.com/vi/${YT_ID}/hqdefault.jpg`;

function feedResponse(items: Array<Record<string, unknown>>) {
  return { data: { data: items, meta: { cursor: null, has_more: false } } };
}

function ytItem(over: Record<string, unknown> = {}) {
  return {
    platform: "youtube",
    platform_post_id: YT_ID,
    posted_at: "2026-06-01T10:00:00Z",
    caption: "my short",
    metrics: { views: 10 },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  mockPlatformPostUpsert.mockResolvedValue({});
  mockPlatformPostFindMany.mockResolvedValue([]);
  mockPlatformPostFindUnique.mockResolvedValue(null);
  mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

/** The CREATE + UPDATE mediaUrl of the first (only) upsert call. */
function upsertMediaUrls(): { create: unknown; update: unknown } {
  const { create, update } = mockPlatformPostUpsert.mock.calls[0][0] as {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  };
  return { create: create.mediaUrl, update: update.mediaUrl };
}

describe("POST_FOR_ME syncPosts — YouTube default thumbnail (i.ytimg)", () => {
  it("EMPTY media array → CREATE and UPDATE both pin the i.ytimg fallback", async () => {
    mockAxiosGet.mockResolvedValueOnce(feedResponse([ytItem({ media: [] })]));
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());
    expect(result).toEqual({ synced: 1, errors: 0 });

    expect(upsertMediaUrls()).toEqual({
      create: YT_FALLBACK,
      update: YT_FALLBACK,
    });
  });

  it("media[0].url WITHOUT thumbnail_url → i.ytimg, never the raw video file", async () => {
    // The exact broken-image case from the owner screenshots: the generic
    // `thumbnail_url ?? url` fallback used to store the mp4 URL here.
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        ytItem({ media: [{ url: "https://cdn.pfm/video-file.mp4" }] }),
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(upsertMediaUrls()).toEqual({
      create: YT_FALLBACK,
      update: YT_FALLBACK,
    });
  });

  it("a BLANK thumbnail_url counts as missing (the old ?? chain kept the empty string)", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        ytItem({
          media: [{ url: "https://cdn.pfm/video-file.mp4", thumbnail_url: "  " }],
        }),
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(upsertMediaUrls()).toEqual({
      create: YT_FALLBACK,
      update: YT_FALLBACK,
    });
  });

  it("a REAL thumbnail_url still wins over the deterministic fallback", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        ytItem({
          media: [
            {
              url: "https://cdn.pfm/video-file.mp4",
              thumbnail_url: "https://cdn.pfm/real-thumb.jpg",
            },
          ],
        }),
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(upsertMediaUrls()).toEqual({
      create: "https://cdn.pfm/real-thumb.jpg",
      update: "https://cdn.pfm/real-thumb.jpg",
    });
  });

  it("the Ripple-phantom PROMOTION path carries the i.ytimg fallback too", async () => {
    // The phantom read is identified by scheduledPostTargetId + viewsSyncedAt
    // rather than an id prefix — see the promotion comment in post-for-me.ts.
    mockPlatformPostFindMany.mockImplementation(async (args: unknown) => {
      const where = (args as { where?: { scheduledPostTargetId?: unknown } })
        .where;
      if (where && where.scheduledPostTargetId) {
        return [
          {
            id: "phantom-yt-1",
            caption: "my short",
            postedAt: new Date("2026-06-01T10:00:00Z"),
            platformPostId: "v_pub_file~v2-1.767489104274261812",
          },
        ];
      }
      return []; // incremental-sync known-ids read
    });
    mockAxiosGet.mockResolvedValueOnce(feedResponse([ytItem({ media: [] })]));
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());
    expect(result).toEqual({ synced: 1, errors: 0 });

    expect(mockPlatformPostUpdateMany).toHaveBeenCalledTimes(1);
    const { data } = mockPlatformPostUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.mediaUrl).toBe(YT_FALLBACK);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("non-YouTube platforms keep the original thumbnail_url ?? url mapping", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "tt-1",
          posted_at: "2026-06-01T10:00:00Z",
          caption: "tiktok clip",
          media: [{ url: "https://cdn.pfm/tt-cover.jpeg" }],
          metrics: { view_count: 5 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(
      makeAccount({ platform: "TIKTOK", id: "acc-tt-001" } as never),
    );

    // TikTok still falls back to media[0].url (often a usable cover image
    // there) — and NEVER an i.ytimg URL.
    expect(upsertMediaUrls()).toEqual({
      create: "https://cdn.pfm/tt-cover.jpeg",
      update: "https://cdn.pfm/tt-cover.jpeg",
    });
  });
});
