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

/**
 * Build a mock axios.get response for the search.list endpoint.
 */
function mockSearchResponse(videoIds: string[], nextPageToken?: string) {
  return {
    data: {
      items: videoIds.map((id) => ({ id: { videoId: id } })),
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

    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-abc"]))   // search.list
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
  });

  it("returns { synced: 0, errors: 0 } when channel has no videos", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(mockSearchResponse([]));

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result).toEqual({ synced: 0, errors: 0 });
    expect(prisma.platformPost.upsert).not.toHaveBeenCalled();
  });

  it("sends Authorization header with Bearer token on search.list call", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(mockSearchResponse([]));

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
      expect.stringContaining("googleapis.com/youtube/v3/search"),
      expect.objectContaining({
        headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` },
      }),
    );
  });
});

describe("syncYouTubePosts — deduplication (upsert semantics)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls upsert exactly once per unique video ID (no double-write)", async () => {
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-1", "vid-2"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-x"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-ok", "vid-fail"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-ok" }, { id: "vid-fail" }]));

    vi.mocked(prisma.platformPost.upsert)
      .mockResolvedValueOnce({} as never)          // vid-ok succeeds
      .mockRejectedValueOnce(new Error("DB error")); // vid-fail throws

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(result.synced).toBe(1);
    expect(result.errors).toBe(1);
  });

  it("returns all errors when every video fails", async () => {
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["v1", "v2"]))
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

    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["old-vid"]))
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

    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["new-vid"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["no-stats-vid"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-bad-stats"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["v"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["v"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["v"]))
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
    vi.mocked(axios.get)
      // Page 1 of search — returns token for page 2
      .mockResolvedValueOnce(mockSearchResponse(["vid-p1"], "page2token"))
      // Page 2 of search — no more pages
      .mockResolvedValueOnce(mockSearchResponse(["vid-p2"]))
      // videos.list for both ids (batched together)
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-p1" }, { id: "vid-p2" }]));

    vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);

    const result = await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    // Both pages are fetched (+ the trailing channels.list stats call)
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(4); // 2 search + 1 videos + 1 channels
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
    vi.mocked(axios.get).mockResolvedValueOnce(mockChannelsResponse("52"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(vi.mocked(axios.get)).toHaveBeenCalledWith(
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
    vi.mocked(axios.get).mockResolvedValueOnce(mockChannelsResponse("0"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 0 },
    });
  });

  it("skips the DB write when statistics are missing or non-numeric", async () => {
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockChannelsResponse(undefined))
      .mockResolvedValueOnce(mockChannelsResponse("N/A"));

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);
    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("never throws when the channels.list call fails", async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(new Error("quota exceeded"));

    await expect(
      syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN),
    ).resolves.toBeUndefined();
    expect(prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("never throws when the DB update fails", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(mockChannelsResponse("12"));
    vi.mocked(prisma.connectedAccount.update).mockRejectedValueOnce(
      new Error("db down"),
    );

    await expect(
      syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN),
    ).resolves.toBeUndefined();
  });

  // ── followersCount rides the SAME channels.list call (Audience tile) ──────

  it("writes subscriberCount as followersCount alongside mediaCount (zero extra quota)", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(
      mockChannelsResponse("52", { subscriberCount: "12300" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    // Still exactly ONE channels.list call — no extra quota spent.
    expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52, followersCount: 12_300 },
    });
  });

  it("records an honest 0 subscribers for a brand-new channel", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(
      mockChannelsResponse("0", { subscriberCount: "0" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 0, followersCount: 0 },
    });
  });

  it("skips followersCount when the channel hides its subscriber count", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(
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
    vi.mocked(axios.get).mockResolvedValueOnce(
      mockChannelsResponse("52", { subscriberCount: "N/A" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { mediaCount: 52 },
    });
  });

  it("writes only followersCount when videoCount is missing", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(
      mockChannelsResponse(undefined, { subscriberCount: "777" }),
    );

    await syncYouTubeChannelStats(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN);

    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: MOCK_ACCOUNT_ID },
      data: { followersCount: 777 },
    });
  });

  it("a failed channels.list never zeroes out stored counts", async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(new Error("quota exceeded"));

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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-historical"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-fresh"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-1"])) // search.list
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse([])) // search.list (empty)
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-1"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-snap"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-fresh"]))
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
    vi.mocked(axios.get)
      .mockResolvedValueOnce(mockSearchResponse(["vid-old"]))
      .mockResolvedValueOnce(mockVideosResponse([{ id: "vid-old", publishedAt: old }]));
    vi.mocked(prisma.platformPost.upsert).mockResolvedValueOnce({} as never);

    await syncYouTubePosts(MOCK_ACCOUNT_ID, MOCK_CHANNEL_ID, MOCK_ACCESS_TOKEN, 30);

    const call = vi.mocked(prisma.platformPost.upsert).mock.calls[0]![0];
    expect((call.update as Record<string, unknown>).viewsSyncedAt).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewCount).toBeUndefined();
    expect((call.update as Record<string, unknown>).viewsFrozen).toBe(true);
  });
});
