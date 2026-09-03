/**
 * lib/scrape/youtube-inspiration.ts — the YouTube Data API v3 source for the
 * public-creator inspiration corpus.
 *
 * The HTTP layer is mocked throughout; NOTHING here touches the real API. The
 * repo has one 10,000-unit daily grant and a test suite that spent it would
 * break the feature for the rest of the day.
 *
 * The load-bearing case is `search.list is NEVER called` — at 100 units it is
 * 100x every other endpoint, so a single careless search loop burns the whole
 * day. That is asserted on every path, not just the happy one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { videoFindMany, accountFindFirst, accountFindMany, ensureBudget } =
  vi.hoisted(() => ({
    videoFindMany: vi.fn(),
    accountFindFirst: vi.fn(),
    accountFindMany: vi.fn(),
    ensureBudget: vi.fn(),
  }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: { findMany: videoFindMany },
    connectedAccount: { findFirst: accountFindFirst, findMany: accountFindMany },
  },
}));
vi.mock("@/lib/capacity/instrument", () => ({ meterYouTubeApiUnits: vi.fn() }));
vi.mock("../youtube-data-budget", () => ({
  ensureYouTubeUnitBudget: ensureBudget,
  burnRemainingYouTubeBudget: vi.fn(),
}));

import {
  fetchYouTubeCreatorVideos,
  resolveYouTubeChannelByHandle,
  channelCorroboratesUsername,
  youtubeChannelCreatorFields,
  YT_UNIT_COST,
} from "../youtube-inspiration";

const fetchMock = vi.fn();

/** Every URL the module fetched, in order. */
function fetchedUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

function jsonOk(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const CHANNEL_OK = {
  items: [
    {
      id: "UCX6OQ3DkcsbYNE6H8uQQuVA",
      snippet: {
        title: "MrBeast",
        customUrl: "@mrbeast",
        thumbnails: { high: { url: "https://yt/ch.jpg" } },
      },
      statistics: { subscriberCount: "441000000" },
      contentDetails: { relatedPlaylists: { uploads: "UUX6OQ3DkcsbYNE6H8uQQuVA" } },
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_API_KEY = "test-key-not-a-real-secret";
  ensureBudget.mockResolvedValue(undefined);
  videoFindMany.mockResolvedValue([]);
  accountFindFirst.mockResolvedValue(null);
  accountFindMany.mockResolvedValue([]);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_API_KEY;
});

describe("the 3-unit happy path", () => {
  beforeEach(() => {
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(
        jsonOk({
          items: [
            { contentDetails: { videoId: "vid1" } },
            { contentDetails: { videoId: "vid2" } },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonOk({
          items: [
            {
              id: "vid1",
              snippet: {
                title: "I gave away $1,000,000",
                publishedAt: "2026-08-01T10:00:00Z",
                thumbnails: { maxres: { url: "https://yt/vid1.jpg" } },
              },
              statistics: {
                viewCount: "12000000",
                likeCount: "500000",
                commentCount: "20000",
              },
            },
            {
              id: "vid2",
              snippet: {
                title: "Second video",
                publishedAt: "2026-08-02T10:00:00Z",
                thumbnails: { high: { url: "https://yt/vid2.jpg" } },
              },
              statistics: { viewCount: "7", likeCount: "1", commentCount: "0" },
            },
          ],
        }),
      );
  });

  it("calls channels.list → playlistItems.list → videos.list, in that order", async () => {
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UCX6OQ3DkcsbYNE6H8uQQuVA" },
      "bulk",
    );

    const urls = fetchedUrls();
    expect(urls).toHaveLength(3);
    expect(urls[0]).toContain("/youtube/v3/channels");
    expect(urls[1]).toContain("/youtube/v3/playlistItems");
    expect(urls[2]).toContain("/youtube/v3/videos");
    expect(result.skipped).toBeNull();
    expect(result.videos).toHaveLength(2);
  });

  it("costs exactly 3 quota units, and charges the budget for each one", async () => {
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UCX6OQ3DkcsbYNE6H8uQQuVA" },
      "bulk",
    );
    expect(result.unitsSpent).toBe(3);
    expect(
      YT_UNIT_COST.channels + YT_UNIT_COST.playlistItems + YT_UNIT_COST.videos,
    ).toBe(3);
    expect(ensureBudget).toHaveBeenCalledTimes(3);
    for (const call of ensureBudget.mock.calls) {
      expect(call[0]).toBe("bulk");
      expect(call[1]).toBe(1);
    }
  });

  it("maps ids, titles, thumbnails, view counts and published dates", async () => {
    const { videos, channel } = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UCX6OQ3DkcsbYNE6H8uQQuVA" },
      "bulk",
    );
    expect(videos[0]).toMatchObject({
      platformVideoId: "vid1",
      caption: "I gave away $1,000,000",
      thumbnailUrl: "https://yt/vid1.jpg",
      postUrl: "https://www.youtube.com/watch?v=vid1",
      viewCount: 12_000_000,
      likeCount: 500_000,
      commentCount: 20_000,
      mediaUrl: null,
    });
    expect(videos[0].postedAt.toISOString()).toBe("2026-08-01T10:00:00.000Z");
    expect(channel?.channelId).toBe("UCX6OQ3DkcsbYNE6H8uQQuVA");
    expect(channel?.subscriberCount).toBe(441_000_000);
  });

  it("batches every video id into ONE videos.list call (50 ids = 1 unit)", async () => {
    const urls = fetchedUrls();
    await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UCX6OQ3DkcsbYNE6H8uQQuVA" },
      "bulk",
    );
    void urls;
    const videosUrl = fetchedUrls().find((u) => u.includes("/videos"))!;
    expect(new URL(videosUrl).searchParams.get("id")).toBe("vid1,vid2");
  });
});

describe("⛔ search.list is never called", () => {
  it("not on the happy path", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(jsonOk({ items: [{ contentDetails: { videoId: "v" } }] }))
      .mockResolvedValueOnce(jsonOk({ items: [] }));
    await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UC123" },
      "bulk",
    );
    expect(fetchedUrls().some((u) => u.includes("/search"))).toBe(false);
  });

  it("not when the row has no stored channel id and must resolve a handle", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(jsonOk({ items: [] }));
    await fetchYouTubeCreatorVideos({ id: "c1", username: "mrbeast" }, "bulk");
    const urls = fetchedUrls();
    expect(urls.some((u) => u.includes("/search"))).toBe(false);
    // …and the handle lookup is a 1-unit channels.list, not a 100-unit search.
    expect(urls[0]).toContain("/youtube/v3/channels");
    expect(new URL(urls[0]).searchParams.get("forHandle")).toBe("@mrbeast");
  });

  it("`search` is not even in the allowed-endpoint cost table", () => {
    expect(Object.keys(YT_UNIT_COST).sort()).toEqual([
      "channels",
      "playlistItems",
      "videos",
    ]);
    expect((YT_UNIT_COST as Record<string, number>).search).toBeUndefined();
  });
});

describe("identity: skip, never guess", () => {
  it("SKIPS a title that matches two distinct channels, writing nothing", async () => {
    accountFindMany.mockResolvedValue([
      { platformUserId: "UCmaria_one" },
      { platformUserId: "UCmaria_two" },
    ]);

    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "maria" },
      "bulk",
    );

    expect(result.skipped).toBe("ambiguous-title");
    expect(result.videos).toEqual([]);
    expect(result.channel).toBeNull();
    // Nothing was fetched, so nothing was spent and nothing can be written.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.unitsSpent).toBe(0);
  });

  it("uses the single locally-known channel id when exactly one matches", async () => {
    accountFindMany.mockResolvedValue([
      { platformUserId: "UConly" },
      { platformUserId: "UConly" },
    ]);
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(jsonOk({ items: [] }));
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "Some Channel Title" },
      "bulk",
    );
    expect(new URL(fetchedUrls()[0]).searchParams.get("id")).toBe("UConly");
    expect(result.skipped).toBe("no-uploads");
  });

  it("refuses a forHandle hit whose channel does not corroborate the name", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonOk({
        items: [
          {
            id: "UCsomeoneElse",
            snippet: { title: "Completely Different", customUrl: "@someoneelse" },
            statistics: { subscriberCount: "10" },
            contentDetails: { relatedPlaylists: { uploads: "UUsomeoneElse" } },
          },
        ],
      }),
    );
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "maria" },
      "bulk",
    );
    expect(result.skipped).toBe("unresolvable-username");
    expect(result.videos).toEqual([]);
    // The lookup cost 1 unit; the playlist/videos calls never happened.
    expect(result.unitsSpent).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("channelCorroboratesUsername accepts a handle OR a title match, case-folded", () => {
    expect(
      channelCorroboratesUsername("MrBeast", { customUrl: "@mrbeast", title: "MrBeast" }),
    ).toBe(true);
    expect(
      channelCorroboratesUsername("maria", { customUrl: "@mariacooks", title: "Maria" }),
    ).toBe(true);
    expect(
      channelCorroboratesUsername("maria", { customUrl: "@other", title: "Other" }),
    ).toBe(false);
  });

  it("skips a title-shaped username with no local identity and no handle to try", async () => {
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "Eason Jiang" },
      "bulk",
    );
    expect(result.skipped).toBe("unresolvable-username");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("never write 0 over a real value", () => {
  it("carries a stored view count forward when a video hides its statistics", async () => {
    videoFindMany.mockResolvedValue([
      { platformVideoId: "vid1", viewCount: 500, likeCount: 12, commentCount: 3 },
    ]);
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(jsonOk({ items: [{ contentDetails: { videoId: "vid1" } }] }))
      .mockResolvedValueOnce(
        jsonOk({
          items: [
            {
              id: "vid1",
              snippet: { title: "Stats hidden", publishedAt: "2026-08-01T00:00:00Z" },
              // statistics omitted entirely — the channel hides them.
            },
          ],
        }),
      );

    const { videos } = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UC1" },
      "bulk",
    );
    expect(videos[0].viewCount).toBe(500);
    expect(videos[0].likeCount).toBe(12);
    expect(videos[0].commentCount).toBe(3);
  });

  it("leaves followerCount alone when the channel hides its subscriber count", async () => {
    const fields = youtubeChannelCreatorFields(
      {
        channelId: "UC1",
        title: "Hidden Subs",
        subscriberCount: null,
        uploadsPlaylistId: "UU1",
        thumbnailUrl: null,
      },
      { ytChannelId: "UC1", displayName: "Hidden Subs" },
    );
    expect(fields).not.toHaveProperty("followerCount");
  });

  it("persists the resolved channel id and never blanks an existing displayName", () => {
    const fields = youtubeChannelCreatorFields(
      {
        channelId: "UCnew",
        title: "API Title",
        subscriberCount: 1234,
        uploadsPlaylistId: "UUnew",
        thumbnailUrl: "https://yt/ch.jpg",
      },
      { ytChannelId: null, displayName: "Admin Edited Name" },
    );
    expect(fields.ytChannelId).toBe("UCnew");
    expect(fields.followerCount).toBe(1234);
    expect(fields).not.toHaveProperty("displayName");
  });
});

describe("failure modes never throw a red error at a user", () => {
  it("skips cleanly with no API key, spending nothing", async () => {
    delete process.env.GOOGLE_API_KEY;
    const result = await fetchYouTubeCreatorVideos({ id: "c1", username: "x" }, "bulk");
    expect(result).toMatchObject({ skipped: "no-api-key", unitsSpent: 0, videos: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips a deleted / private channel (channels.list returns no items)", async () => {
    fetchMock.mockResolvedValueOnce(jsonOk({ items: [] }));
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "gone", ytChannelId: "UCgone" },
      "bulk",
    );
    expect(result.skipped).toBe("channel-not-found");
    expect(result.videos).toEqual([]);
  });

  it("skips a channel with zero uploads", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonOk(CHANNEL_OK))
      .mockResolvedValueOnce(jsonOk({ items: [] }));
    const result = await fetchYouTubeCreatorVideos(
      { id: "c1", username: "MrBeast", ytChannelId: "UC1" },
      "bulk",
    );
    expect(result.skipped).toBe("no-uploads");
    expect(result.videos).toEqual([]);
  });

  it("turns a 403 quotaExceeded into a typed error, not a 0-video success", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }),
      json: async () => ({}),
    } as unknown as Response);

    await expect(
      fetchYouTubeCreatorVideos({ id: "c1", username: "x", ytChannelId: "UC1" }, "bulk"),
    ).rejects.toThrow(/quotaExceeded/);
  });

  it("never puts the API key in an error message", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: async () => "upstream boom",
      json: async () => ({}),
    } as unknown as Response);

    await expect(
      fetchYouTubeCreatorVideos({ id: "c1", username: "x", ytChannelId: "UC1" }, "bulk"),
    ).rejects.toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining("test-key-not-a-real-secret"),
      }) as Error,
    );
  });
});

describe("entry-time resolution (adding a creator)", () => {
  it("resolves a real handle to its UC… id for 1 unit, with no search.list", async () => {
    fetchMock.mockResolvedValueOnce(jsonOk(CHANNEL_OK));
    const result = await resolveYouTubeChannelByHandle("@MrBeast");
    expect(result).toMatchObject({
      status: "ok",
      channel: { channelId: "UCX6OQ3DkcsbYNE6H8uQQuVA" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchedUrls()[0]).toContain("/youtube/v3/channels");
    expect(fetchedUrls().some((u) => u.includes("/search"))).toBe(false);
    expect(ensureBudget).toHaveBeenCalledWith("interactive", 1);
  });

  it("reports not-found instead of saving a row that can never fill", async () => {
    fetchMock.mockResolvedValueOnce(jsonOk({ items: [] }));
    expect(await resolveYouTubeChannelByHandle("@nosuchchannel")).toEqual({
      status: "not-found",
    });
  });

  it("reports ambiguous instead of picking one", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonOk({ items: [{ id: "UCa" }, { id: "UCb" }] }),
    );
    expect(await resolveYouTubeChannelByHandle("@maria")).toEqual({
      status: "ambiguous",
      count: 2,
    });
  });

  it("reports unavailable (and spends nothing) with no API key", async () => {
    delete process.env.GOOGLE_API_KEY;
    expect(await resolveYouTubeChannelByHandle("@mrbeast")).toEqual({
      status: "unavailable",
      reason: "no-api-key",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
