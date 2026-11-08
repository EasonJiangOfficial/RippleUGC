/**
 * syncYouTubePosts against RECORDED YouTube Data API response bodies.
 *
 * WHY. The first sync used search.list (100 units per page). Every page of
 * every direct channel's sync would have come out of Ripple's own 10,000
 * daily units once creators move onto YOUTUBE_DIRECT. It now reads
 * channels.list (contentDetails.relatedPlaylists.uploads) + playlistItems.list,
 * 1 unit per page. The fixture is the real wire shape (recorded 2026-10-16,
 * see its `_recorded` note), so this proves the parser reads what Google
 * actually sends, not a hand-written guess.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("axios");
vi.mock("@/lib/prisma", () => ({
  prisma: {
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: { upsert: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    connectedAccount: { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
  },
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: vi.fn(async () => ({})),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: vi.fn(async (items: unknown[]) =>
      items.map(() => actual.NO_THUMBNAIL_MIRROR),
    ),
  };
});

import axios from "axios";
import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { mirrorThumbnails, NO_THUMBNAIL_MIRROR } from "@/lib/inspiration/thumbnail-mirror";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";

const recorded = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures/youtube-uploads-recorded.json"), "utf8"),
);
const CHANNEL = recorded.channels.items[0].id as string;
const UPLOADS = recorded.channels.items[0].contentDetails.relatedPlaylists.uploads as string;
const RECORDED_IDS = (recorded.playlistItems.items as Array<{ contentDetails: { videoId: string } }>).map(
  (i) => i.contentDetails.videoId,
);

type Call = { url: string; params: Record<string, string> };
let calls: Call[];

/** Route each GET by endpoint, the way Google would answer it. */
function serve(opts: { firstPage?: unknown; secondPage?: unknown; videos?: unknown } = {}) {
  vi.mocked(axios.get).mockImplementation((async (
    url: string,
    config: { params: Record<string, string> },
  ) => {
    calls.push({ url, params: config.params });
    if (url.endsWith("/channels") && config.params.part === "contentDetails") {
      return { data: recorded.channels };
    }
    if (url.endsWith("/playlistItems")) {
      // The recorded first page carries a real nextPageToken; page 2 ends it.
      return {
        data: config.params.pageToken
          ? (opts.secondPage ?? { kind: "youtube#playlistItemListResponse", items: [] })
          : (opts.firstPage ?? recorded.playlistItems),
      };
    }
    if (url.endsWith("/videos")) return { data: opts.videos ?? recorded.videos };
    if (url.endsWith("/channels")) {
      return { data: { items: [{ statistics: { videoCount: "1643", subscriberCount: "1000" } }] } };
    }
    throw new Error(`unexpected GET ${url}`);
  }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  vi.mocked(prisma.platformPost.upsert).mockResolvedValue({} as never);
});

describe("syncYouTubePosts on the uploads playlist (recorded shapes)", () => {
  it("costs 1 unit per call: channels → playlistItems pages → videos → channels, never search", async () => {
    serve();
    await syncYouTubePosts("acc-1", CHANNEL, "tok", 30);

    expect(calls.map((c) => c.url.split("/v3/")[1])).toEqual([
      "channels",
      "playlistItems",
      "playlistItems",
      "videos",
      "channels",
    ]);
    expect(calls[0].params).toEqual({ part: "contentDetails", id: CHANNEL });
    expect(calls[1].params).toEqual({ part: "contentDetails", playlistId: UPLOADS, maxResults: "50" });
    expect(calls[2].params.pageToken).toBe(recorded.playlistItems.nextPageToken);
    expect(calls[3].params).toEqual({ part: "snippet,statistics,status", id: RECORDED_IDS.join(",") });
    expect(calls.some((c) => c.url.includes("/search"))).toBe(false);
  });

  it("writes the same PlatformPost rows search.list did: video id, title, counts, publish time", async () => {
    serve();
    const res = await syncYouTubePosts("acc-1", CHANNEL, "tok", 30);

    expect(res).toEqual({ synced: RECORDED_IDS.length, errors: 0 });
    const upserts = vi.mocked(prisma.platformPost.upsert).mock.calls.map((c) => c[0]);
    expect(upserts.map((u) => u.where.connectedAccountId_platformPostId)).toEqual(
      RECORDED_IDS.map((platformPostId) => ({ connectedAccountId: "acc-1", platformPostId })),
    );
    const v0 = recorded.videos.items[0];
    const create = upserts[0].create as Record<string, unknown>;
    expect(create).toMatchObject({
      platformPostId: v0.id,
      platform: "YOUTUBE",
      caption: v0.snippet.title,
      mediaType: "VIDEO",
      viewCount: Number(v0.statistics.viewCount),
      likeCount: Number(v0.statistics.likeCount),
      commentCount: Number(v0.statistics.commentCount),
      postedAt: new Date(v0.snippet.publishedAt),
    });
    // The channel total still lands as mediaCount on the account.
    expect(prisma.connectedAccount.update).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { mediaCount: 1643, followersCount: 1000 },
    });
  });

  it("uses the actual publication date and excludes undated and older uploads", async () => {
    const [first, second] = recorded.videos.items;
    const cutoff = new Date(first.snippet.publishedAt);
    serve({
      firstPage: { items: [
        { contentDetails: { videoId: first.id, videoPublishedAt: cutoff.toISOString() } },
        { contentDetails: { videoId: "OldPlaylistItem", videoPublishedAt: new Date(cutoff.getTime() - 1).toISOString() } },
        { contentDetails: { videoId: second.id } },
        { contentDetails: { videoId: "UndatedVideo" } },
      ] },
      videos: { items: [
        first,
        { ...second, snippet: { ...second.snippet, publishedAt: new Date(cutoff.getTime() - 1).toISOString() } },
        { ...second, id: "UndatedVideo", snippet: { ...second.snippet, publishedAt: undefined } },
      ] },
    });

    const orgRefreshAt = new Date(cutoff.getTime() + 14 * 86_400_000);
    const result = await syncYouTubePosts("acc-1", CHANNEL, "tok", 7, orgRefreshAt);

    expect(calls.find((call) => call.url.endsWith("/videos"))?.params.id.split(","))
      .toEqual([first.id, second.id, "UndatedVideo"]);
    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(vi.mocked(prisma.platformPost.upsert).mock.calls.map(([args]) => args.create.platformPostId))
      .toEqual([first.id]);
  });

  it("rechecks the campaign if its counting window is shortened during thumbnail mirroring", async () => {
    const [video] = recorded.videos.items;
    const orgRefreshAt = new Date(Date.parse(video.snippet.publishedAt) + 45 * 86_400_000);
    vi.mocked(prisma.connectedAccount.findUnique).mockResolvedValueOnce({
      campaign: { viewFreezeDays: 60 },
    } as never);
    serve({ firstPage: { items: [{ contentDetails: { videoId: video.id } }] }, videos: { items: [video] } });
    vi.mocked(mirrorThumbnails).mockImplementationOnce(async (items) => {
      vi.mocked(loadCampaignPaySnapshot).mockResolvedValueOnce({ campaignViewFreezeDays: 14 } as never);
      return items.map(() => NO_THUMBNAIL_MIRROR);
    });

    expect(await syncYouTubePosts("acc-1", CHANNEL, "tok", 14, orgRefreshAt)).toEqual({ synced: 0, errors: 0 });
    expect(mirrorThumbnails).toHaveBeenCalledWith([expect.objectContaining({ key: `platformpost-youtube-${video.id}` })]);
    expect(prisma.platformPost.upsert).not.toHaveBeenCalled();
  });

  it("drops the owner's private and unlisted uploads, which search never returned", async () => {
    const [pub, other] = recorded.videos.items;
    serve({
      videos: {
        ...recorded.videos,
        items: [
          pub,
          { ...other, status: { ...other.status, privacyStatus: "unlisted" } },
          { ...other, id: "PrivVideo01", status: { ...other.status, privacyStatus: "private" } },
        ],
      },
    });
    const res = await syncYouTubePosts("acc-1", CHANNEL, "tok", 30);

    expect(res.synced).toBe(1);
    const ids = vi
      .mocked(prisma.platformPost.upsert)
      .mock.calls.map((c) => c[0].where.connectedAccountId_platformPostId?.platformPostId);
    expect(ids).toEqual([pub.id]);
  });

  it("a channel with no uploads playlist syncs nothing and spends no page calls", async () => {
    vi.mocked(axios.get).mockImplementation((async (url: string, config: { params: Record<string, string> }) => {
      calls.push({ url, params: config.params });
      return url.endsWith("/channels") && config.params.part === "contentDetails"
        ? { data: { kind: "youtube#channelListResponse", items: [] } }
        : { data: { items: [] } };
    }) as never);
    const res = await syncYouTubePosts("acc-1", CHANNEL, "tok", 30);

    expect(res).toEqual({ synced: 0, errors: 0 });
    expect(calls.some((c) => c.url.endsWith("/playlistItems"))).toBe(false);
  });

  it("a video listed on two pages is fetched and written once", async () => {
    serve({
      secondPage: { items: [recorded.playlistItems.items[0]] },
    });
    await syncYouTubePosts("acc-1", CHANNEL, "tok", 30);
    expect(calls.find((c) => c.url.endsWith("/videos"))!.params.id).toBe(RECORDED_IDS.join(","));
  });
});
