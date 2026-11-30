/**
 * Integration tests for lib/sync/youtube-sync.ts
 *
 * Tests the syncYouTubePosts function.
 * All HTTP (axios) and Prisma calls are mocked so no network or DB access occurs.
 *
 * Covered:
 *  1. syncYouTubePosts — happy path upsert for a single video
 *  2. syncYouTubePosts — deduplication: same (connectedAccountId, platformPostId) is upserted once
 *  3. syncYouTubePosts — returns { synced:0, errors:0 } when channel has no videos
 *  4. syncYouTubePosts — partial error: one video DB error counted, others still synced
 *  5. syncYouTubePosts — frozen view logic (publishedAt older than viewFreezeDays)
 *  6. syncYouTubePosts — missing statistics default to 0
 *  7. syncYouTubePosts — thumbnail priority: high > medium > default > null
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("axios");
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
      upsert: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    connectedAccount: {
      update: vi.fn(),
    },
  },
}));
// The CREATE path now snapshots the campaign pay rate (F2). Mock the loader so
// no DB read happens; default returns undefined (spread is a no-op) — the F2
// test below sets an explicit snapshot to assert it flows into the write.
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(),
}));

import axios from "axios";
import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import {
  syncYouTubePosts,
  syncYouTubeChannelStats,
} from "@/lib/sync/youtube-sync";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const MOCK_CHANNEL_ID = "UCchannel123";
const MOCK_ACCOUNT_ID = "acct-yt-001";
const MOCK_ACCESS_TOKEN = "ya29.decrypted-token";

const MOCK_UPLOADS_PLAYLIST = "UUchannel123";

/**
 * Every API call the sync makes AFTER the uploads-playlist lookup, in order:
 * playlistItems.list pages → videos.list → channels.list (statistics). Tests
 * arm this queue. The lookup itself (channels.list part=contentDetails, the
 * first call of every sync) is answered by the router below, so each test only
 * stages the calls it is about.
 */
const apiGet = vi.fn();

beforeEach(() => {
  vi.mocked(axios.get).mockImplementation((async (
    url: string,
    config?: { params?: Record<string, string> },
  ) => {
    if (url.includes("/youtube/v3/channels") && config?.params?.part === "contentDetails") {
      return {
        data: {
          items: [
            { contentDetails: { relatedPlaylists: { uploads: MOCK_UPLOADS_PLAYLIST } } },
          ],
        },
      };
    }
    return apiGet(url, config);
  }) as never);
});

/**
 * Build a mock axios.get response for one playlistItems.list page of the
 * channel's uploads playlist.
 */
function mockPlaylistItemsResponse(videoIds: string[], nextPageToken?: string) {
  return {
    data: {
      items: videoIds.map((id) => ({ contentDetails: { videoId: id } })),
      ...(nextPageToken ? { nextPageToken } : {}),
    },
  };
}

/**
 * Build a mock axios.get response for the videos.list endpoint.
 */
function mockVideosResponse(
  videos: Array<{
    id: string;
    title?: string;
    description?: string;
    publishedAt?: string;
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
    thumbnails?: { high?: { url: string }; medium?: { url: string }; default?: { url: string } };
  }>,
) {
  return {
    data: {
      items: videos.map((v) => ({
        id: v.id,
        snippet: {
          title: v.title ?? "Test Video",
          description: v.description ?? "A description",
          publishedAt: v.publishedAt ?? new Date().toISOString(),
          thumbnails: v.thumbnails ?? { high: { url: `https://img.yt/${v.id}/hq.jpg` } },
        },
        statistics: {
          viewCount: v.viewCount ?? "100",
          likeCount: v.likeCount ?? "10",
          commentCount: v.commentCount ?? "2",
        },
      })),
    },
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("syncYouTubePosts — happy path upsert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("upserts a single video with correct fields", async () => {
    const publishedAt = "2024-06-01T12:00:00Z";

    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-abc"]))   // playlistItems.list
      .mockResolvedValueOnce(
        mockVideosResponse([
          {
            id: "vid-abc",
            title: "My Short",
            publishedAt,
            viewCount: "500",
            likeCount: "42",
            commentCount: "7",
          },
        ]),
      );   // videos.list

    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(0);

    expect(prisma.platformPost.upsert).toHaveBeenCalledOnce();
    const upsertCall = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];

    expect(upsertCall.where).toEqual({
      connectedAccountId_platformPostId: {
        connectedAccountId: MOCK_ACCOUNT_ID,
        platformPostId: "vid-abc",
      },
    });
    expect(upsertCall.create).toMatchObject({
      connectedAccountId: MOCK_ACCOUNT_ID,
      platformPostId: "vid-abc",
      platform: "YOUTUBE",
      caption: "My Short",
      viewCount: 500,
      likeCount: 42,
      commentCount: 7,
    });
    // The cross-rail dedupe keys a YouTube clip on its video id: the login
    // copy must carry a permalink on create AND update to match its
    // tracking-only twin (lib/finances/cross-rail-dedupe.ts).
    expect(upsertCall.create.permalinkUrl).toBe("https://www.youtube.com/watch?v=vid-abc");
    expect((upsertCall.update as Record<string, unknown>).permalinkUrl).toBe(
      "https://www.youtube.com/watch?v=vid-abc",
    );
  });

  it("an empty title falls back to the description, and both empty is null (create and update)", async () => {
    for (const [title, description, expected] of [
      ["", "from the description", "from the description"],
      ["", "", null],
    ] as const) {
      vi.clearAllMocks();
      apiGet
        .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-cap"]))
        .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-cap", title, description }]));
      vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);
      await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);
      const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
      expect(call.create.caption).toBe(expected);
      expect((call.update as Record<string, unknown>).caption).toBe(expected);
    }
  });

  it("returns { synced: 0, errors: 0 } when channel has no videos", async () => {
    apiGet.mockResolvedValueOnce(mockPlaylistItemsResponse([]));

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result).toEqual({ synced: 0, errors: 0 });
    expect(prisma.platformPost.upsert).not.toHaveBeenCalled();
  });

  it("walks the channel's uploads playlist, with the Bearer token, and never search.list", async () => {
    apiGet.mockResolvedValueOnce(mockPlaylistItemsResponse([]));

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
      expect.stringContaining("googleapis.com/youtube/v3/channels"),
      expect.objectContaining({
        params: { part: "contentDetails", id: MOCK_CHANNEL_ID },
        headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` },
      }),
    );
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining("googleapis.com/youtube/v3/playlistItems"),
      expect.objectContaining({
        params: expect.objectContaining({ playlistId: MOCK_UPLOADS_PLAYLIST }),
        headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` },
      }),
    );
    const urls = vi.mocked(axios.get).mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/youtube/v3/search"))).toBe(false);
  });
});

describe("syncYouTubePosts — deduplication (upsert semantics)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls upsert exactly once per unique video ID (no double-write)", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-1", "vid-2"]))
      .mockResolvedValueOnce(
        mockVideosResponse([
          { id: "vid-1" },
          { id: "vid-2" },
        ]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.platformPost.upsert).toHaveBeenCalledTimes(2);
    expect(result.synced).toBe(2);
  });

  it("uses a compound unique key (connectedAccountId + platformPostId) in upsert where clause", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-x"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-x" }]));
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts("acct-different", MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const whereKey = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].where;
    expect(whereKey).toEqual({
      connectedAccountId_platformPostId: {
        connectedAccountId: "acct-different",
        platformPostId: "vid-x",
      },
    });
  });
});

describe("syncYouTubePosts — error handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("counts DB errors per video without aborting remaining videos", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-ok", "vid-fail"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-ok" }, { id: "vid-fail" }]));

    vi.mocked(prisma.platformPost.upsert)
      .mockResolvedValueOnce({} as never)          // vid-ok succeeds
      .mockRejectedValueOnce(new Error("DB error")); // vid-fail throws

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(1);
  });

  it("returns all errors when every video fails", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["v1", "v2"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "v1" }, { id: "v2" }]));

    vi.mocked(prisma.platformPost.upsert).mockRejectedValue(new Error("DB down"));

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result.synced).toBe(0);
    expect(result.errors).toBe(2);
  });
});

describe("syncYouTubePosts — view freeze logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks a video as viewsFrozen=true when publishedAt > viewFreezeDays ago", async () => {
    // Published 60 days ago; freeze threshold is 30 days
    const oldDate = new Date();
    oldDate.setDate(oldDate.getDate() - 60);

    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["old-vid"]))
      .mockResolvedValueOnce(
        mockVideosResponse([{ id: "old-vid", publishedAt: oldDate.toISOString() }]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.viewsFrozen).toBe(true);
  });

  it("does NOT freeze a recently published video", async () => {
    const recentDate = new Date();
    recentDate.setDate(recentDate.getDate() - 5); // 5 days ago, threshold 30

    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["new-vid"]))
      .mockResolvedValueOnce(
        mockVideosResponse([{ id: "new-vid", publishedAt: recentDate.toISOString() }]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.viewsFrozen).toBe(false);
  });
});

describe("syncYouTubePosts — missing statistics default to 0", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defaults viewCount, likeCount, commentCount to 0 when statistics are absent", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["no-stats-vid"]))
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: "no-stats-vid",
              snippet: {
                title: "No Stats",
                publishedAt: new Date().toISOString(),
                thumbnails: {},
              },
              // No statistics field
            },
          ],
        },
      });
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.viewCount).toBe(0);
    expect(createArg.likeCount).toBe(0);
    expect(createArg.commentCount).toBe(0);
  });

  it("defaults to 0 for non-numeric stat strings", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-bad-stats"]))
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: "vid-bad-stats",
              snippet: { title: "Bad Stats", publishedAt: new Date().toISOString() },
              statistics: { viewCount: "N/A", likeCount: undefined, commentCount: null },
            },
          ],
        },
      });
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.viewCount).toBe(0);
    expect(createArg.likeCount).toBe(0);
    expect(createArg.commentCount).toBe(0);
  });
});

describe("syncYouTubePosts — thumbnail URL priority", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("picks high-quality thumbnail when available", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["v"]))
      .mockResolvedValueOnce(
        mockVideosResponse([
          {
            id: "v",
            thumbnails: {
              high: { url: "https://img/hq.jpg" },
              medium: { url: "https://img/mq.jpg" },
              default: { url: "https://img/dq.jpg" },
            },
          },
        ]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.mediaUrl).toBe("https://img/hq.jpg");
  });

  it("falls back to medium when high is absent", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["v"]))
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: "v",
              snippet: {
                title: "T",
                publishedAt: new Date().toISOString(),
                thumbnails: { medium: { url: "https://img/mq.jpg" } },
              },
              statistics: {},
            },
          ],
        },
      });
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.mediaUrl).toBe("https://img/mq.jpg");
  });

  it("returns null mediaUrl when no thumbnails present", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["v"]))
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: "v",
              snippet: { title: "T", publishedAt: new Date().toISOString(), thumbnails: {} },
              statistics: {},
            },
          ],
        },
      });
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const createArg = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0].create;
    expect(createArg.mediaUrl).toBeNull();
  });
});

describe("syncYouTubePosts — pagination (nextPageToken)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches all pages when nextPageToken is present", async () => {
    apiGet
      // Page 1 of the uploads playlist — returns token for page 2
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-p1"], "page2token"))
      // Page 2 of the uploads playlist — no more pages
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-p2"]))
      // videos.list for both ids (batched together)
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-p1" }, { id: "vid-p2" }]));

    vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    // Both pages are fetched (+ the trailing channels.list stats call)
    expect(apiGet).toHaveBeenCalledTimes(4); // 2 playlistItems + 1 videos + 1 channels
    expect(result.synced).toBe(2);
  });
});

describe("syncYouTubeChannelStats — platform-true mediaCount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockChannelsResponse(
    videoCount: string | undefined,
    extraStats: Record<string, unknown> = {},
  ) {
    return {
      data: {
        items: [
          {
            statistics:
              videoCount === undefined
                ? { ...extraStats }
                : { videoCount, ...extraStats },
          },
        ],
      },
    };
  }

  it("persists the channel's total video count as mediaCount", async () => {
    apiGet.mockResolvedValueOnce(mockChannelsResponse("52"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining("googleapis.com/youtube/v3/channels"),
      expect.objectContaining({
        params: { part: "statistics", id: MOCK_CHANNEL_ID },
        headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` },
      }),
    );
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52 },
    });
  });

  it("records an honest 0 for an empty channel", async () => {
    apiGet.mockResolvedValueOnce(mockChannelsResponse("0"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 0 },
    });
  });

  it("skips the DB write when statistics are missing or non-numeric", async () => {
    apiGet
      .mockResolvedValueOnce(mockChannelsResponse(undefined))
      .mockResolvedValueOnce(mockChannelsResponse("N/A"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);
    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("never throws when the channels.list call fails", async () => {
    apiGet.mockRejectedValueOnce(new Error("quota exceeded"));

    await expect(
      syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN),
    ).resolves.toBeUndefined();
    expect(prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("never throws when the DB update fails", async () => {
    apiGet.mockResolvedValueOnce(mockChannelsResponse("12"));
    vi.mocked(prisma.connectedAccount.update).mockRejectedValueOnce(
      new Error("db down"),
    );

    await expect(
      syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN),
    ).resolves.toBeUndefined();
  });

  // ── followersCount rides the SAME channels.list call (Audience tile) ──────

  it("writes subscriberCount as followersCount alongside mediaCount (zero extra quota)", async () => {
    apiGet.mockResolvedValueOnce(
      mockChannelsResponse("52", { subscriberCount: "12300" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    // Still exactly ONE channels.list call — no extra quota spent.
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52, followersCount: 12_300 },
    });
  });

  it("records an honest 0 subscribers for a brand-new channel", async () => {
    apiGet.mockResolvedValueOnce(
      mockChannelsResponse("0", { subscriberCount: "0" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 0, followersCount: 0 },
    });
  });

  it("skips followersCount when the channel hides its subscriber count", async () => {
    apiGet.mockResolvedValueOnce(
      mockChannelsResponse("52", {
        subscriberCount: "12300",
        hiddenSubscriberCount: true,
      }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52 },
    });
  });

  it("writes only mediaCount when subscriberCount is missing or non-numeric (keeps last-known-good)", async () => {
    apiGet.mockResolvedValueOnce(
      mockChannelsResponse("52", { subscriberCount: "N/A" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52 },
    });
  });

  it("writes only followersCount when videoCount is missing", async () => {
    apiGet.mockResolvedValueOnce(
      mockChannelsResponse(undefined, { subscriberCount: "777" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { followersCount: 777 },
    });
  });

  it("a failed channels.list never zeroes out stored counts", async () => {
    apiGet.mockRejectedValueOnce(new Error("quota exceeded"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).not.toHaveBeenCalled();
  });
});

describe("syncYouTubePosts — milestone marker seeding (CREATE only)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("a video first seen at 60k views seeds the 50k marker on CREATE only", async () => {
    // A historical post discovered by the first sync is NOT a fresh
    // milestone crossing — without the seed, the congrats cron would email
    // it (the 2026-06-11 incident).
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-historical"]))
      .mockResolvedValueOnce(
        mockVideosResponse([{ id: "vid-historical", viewCount: "60000" }]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const upsertCall = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(upsertCall.create.milestoneEmailedViews).toBe(50_000);
    // The UPDATE branch must never touch the marker — growth crossings on
    // existing rows are exactly what the cron emails.
    expect(upsertCall.update).not.toHaveProperty("milestoneEmailedViews");
  });

  it("a sub-5k video seeds null (stays eligible for future crossings)", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-fresh"]))
      .mockResolvedValueOnce(
        mockVideosResponse([{ id: "vid-fresh", viewCount: "4999" }]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    const upsertCall = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect(upsertCall.create.milestoneEmailedViews).toBeNull();
    expect(upsertCall.update).not.toHaveProperty("milestoneEmailedViews");
  });
});

describe("syncYouTubePosts — mediaCount population during sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sets mediaCount from channel statistics after syncing videos", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-1"])) // playlistItems.list
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-1" }])) // videos.list
      .mockResolvedValueOnce({
        data: { items: [{ statistics: { videoCount: "37" } }] },
      }); // channels.list
    vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result.synced).toBe(1);
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 37 },
    });
  });

  it("sets mediaCount even when the channel has zero videos", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse([])) // playlistItems.list (empty)
      .mockResolvedValueOnce({
        data: { items: [{ statistics: { videoCount: "0" } }] },
      }); // channels.list

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result).toEqual({ synced: 0, errors: 0 });
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 0 },
    });
  });

  it("a failing stats call does not fail an otherwise-successful sync", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-1"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-1" }]))
      .mockRejectedValueOnce(new Error("channels.list 403"));
    vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(0);
  });
});

describe("syncYouTubePosts — campaign pay snapshot on CREATE (F2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const SNAP = {
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "COMBINED_FLAT",
  };

  it("stamps the FULL pay snapshot (incl. tierEvaluationMode) on CREATE, never on UPDATE", async () => {
    vi.mocked(loadCampaignPaySnapshot).mockResolvedValue(SNAP as never);
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-snap"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-snap", viewCount: "500000" }]));
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    // Loaded ONCE for the account (not per-post).
    expect(loadCampaignPaySnapshot).toHaveBeenCalledTimes(1);
    expect(loadCampaignPaySnapshot).toHaveBeenCalledWith(MOCK_ACCOUNT_ID);

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    const create = call.create as Record<string, unknown>;
    // Every snapshot column flows into CREATE — the tier-evaluation mode is the
    // one this fix exists for; its presence pins the row to the deal at sync.
    expect(create.tierEvaluationModeSnapshot).toBe("COMBINED_FLAT");
    expect(create.viewBonusModeSnapshot).toBe("REPLACE");
    expect(create.cpmModeSnapshot).toBe("ADD");
    // UPDATE (re-sync) must NEVER overwrite the locked-in snapshot.
    expect(call.update).not.toHaveProperty("tierEvaluationModeSnapshot");
    expect(call.update).not.toHaveProperty("cpmModeSnapshot");
  });
});

describe("syncYouTubePosts — viewsSyncedAt stamp (test 12, YouTube path)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stamps viewsSyncedAt on BOTH create and the non-frozen update branch", async () => {
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-fresh"]))
      .mockResolvedValueOnce(
        mockVideosResponse([
          { id: "vid-fresh", publishedAt: new Date().toISOString(), viewCount: "1234" },
        ]),
      );
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect((call.create as Record<string, unknown>).viewsSyncedAt).toBeInstanceOf(Date);
    expect((call.create as Record<string, unknown>).viewCount).toBe(1234);
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeInstanceOf(Date);
    expect((call.update as Record<string, unknown>).viewCount).toBe(1234);
  });

  it("does NOT stamp viewsSyncedAt on the FROZEN update branch", async () => {
    const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    apiGet
      .mockResolvedValueOnce(mockPlaylistItemsResponse(["vid-old"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-old", publishedAt: old }]));
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewCount).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewsFrozen).toBe(true);
  });
});
