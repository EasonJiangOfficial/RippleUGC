/**
 * Boosted YouTube view counts — the HTTP layer is mocked at `fetch`, so the
 * real client (lib/scrape/youtube-inspiration.ts) and the real matcher run.
 *
 * The load-bearing test is "a channel video that matches nothing Ripple sent
 * mints NO row": that is the difference between a view-count feature and
 * paying a creator for their whole back catalogue.
 *
 * Callers: vitest. Production: worker/index.ts registers runBoostedYouTubeRefresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: vi.fn() },
    postTarget: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn(), updateMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn().mockResolvedValue([]) },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-1" }),
    },
  },
}));

const trackPublishedPost = vi.fn(async (..._args: unknown[]) => ({
  platformPostRowId: "pp-new",
}));
vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: (...args: unknown[]) => trackPublishedPost(...args),
}));

const ensureYouTubeUnitBudget = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/scrape/youtube-data-budget", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/scrape/youtube-data-budget")
  >();
  return {
    ...actual,
    ensureYouTubeUnitBudget: (...args: unknown[]) =>
      ensureYouTubeUnitBudget(...args),
    burnRemainingYouTubeBudget: vi.fn(),
  };
});

vi.mock("@/lib/capacity/instrument", () => ({
  meterYouTubeApiUnits: vi.fn(),
}));

import { prisma } from "@/lib/prisma";
import { YouTubeUnitBudgetExhaustedError } from "@/lib/scrape/youtube-data-budget";
import {
  matchHandoffsToChannelVideos,
  normalizeVideoTitle,
  runBoostedYouTubeRefresh,
} from "../boosted-youtube-refresh";

const accountFindMany = vi.mocked(prisma.connectedAccount.findMany);
const targetFindMany = vi.mocked(prisma.postTarget.findMany);
const platformPostFindMany = vi.mocked(prisma.platformPost.findMany);
const platformPostUpdateMany = vi.mocked(prisma.platformPost.updateMany);

const CHANNEL_ID = "UCboostedchannelid00001";
const SCHEDULED_AT = new Date("2026-08-20T15:00:00.000Z");

interface FakeVideo {
  id: string;
  title: string;
  publishedAt: string;
  /** Omitted entirely = the channel hides this video's statistics. */
  viewCount?: string;
}

function installFetch(videos: FakeVideo[], opts?: { handleFound?: boolean }) {
  const fetchMock = vi.fn(async (input: URL | string) => {
    const url = new URL(String(input));
    const endpoint = url.pathname.split("/").pop();
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

    if (endpoint === "channels") {
      if (url.searchParams.has("forHandle") && opts?.handleFound === false) {
        return json({ items: [] });
      }
      return json({
        items: [
          {
            id: CHANNEL_ID,
            snippet: { title: "Glow Partner", customUrl: "@glow.partner.yt" },
            statistics: { subscriberCount: "1200" },
            contentDetails: { relatedPlaylists: { uploads: "UUuploads1" } },
          },
        ],
      });
    }
    if (endpoint === "playlistItems") {
      return json({
        items: videos.map((v) => ({ contentDetails: { videoId: v.id } })),
      });
    }
    if (endpoint === "videos") {
      return json({
        items: videos.map((v) => ({
          id: v.id,
          snippet: { title: v.title, publishedAt: v.publishedAt },
          statistics:
            v.viewCount === undefined
              ? {}
              : { viewCount: v.viewCount, likeCount: "5", commentCount: "1" },
        })),
      });
    }
    throw new Error(`unexpected endpoint ${endpoint}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function handedOffTarget(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "target-1",
    youtubeTitle: "Three Ways To Layer Glow Serum",
    scheduledPost: {
      scheduledAt: SCHEDULED_AT,
      description: "three ways to layer glow serum",
    },
    platformPost: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_API_KEY = "test-key";
  ensureYouTubeUnitBudget.mockResolvedValue(undefined);
  trackPublishedPost.mockResolvedValue({ platformPostRowId: "pp-new" });
  accountFindMany.mockResolvedValue([
    { id: "acc-1", username: "glow.partner.yt" },
  ] as never);
  targetFindMany.mockResolvedValue([handedOffTarget()] as never);
  platformPostFindMany.mockResolvedValue([] as never);
  platformPostUpdateMany.mockResolvedValue({ count: 1 } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_API_KEY;
});

describe("normalizeVideoTitle", () => {
  it("folds casing and punctuation but never merges different titles", () => {
    expect(normalizeVideoTitle("Three Ways: To Layer!! Glow")).toBe(
      "three ways to layer glow",
    );
    expect(normalizeVideoTitle("  ")).toBeNull();
    expect(normalizeVideoTitle(null)).toBeNull();
    expect(normalizeVideoTitle("glow serum")).not.toBe(
      normalizeVideoTitle("glow serum 2"),
    );
  });
});

describe("matchHandoffsToChannelVideos", () => {
  const video = (id: string, caption: string, postedAt: string) => ({
    platformVideoId: id,
    caption,
    postedAt: new Date(postedAt),
  });
  const candidate = (targetId: string, title: string | null, at: string) => ({
    targetId,
    title,
    scheduledAt: new Date(at),
  });

  it("matches on title AND window", () => {
    const matched = matchHandoffsToChannelVideos(
      [candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z")],
      [video("v1", "glow routine", "2026-08-20T18:00:00Z")],
      new Set(),
    );
    expect(matched.get("t1")).toBe("v1");
  });

  it("refuses a same-title video outside the window (the back catalogue)", () => {
    const matched = matchHandoffsToChannelVideos(
      [candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z")],
      [video("v1", "Glow Routine", "2024-01-01T00:00:00Z")],
      new Set(),
    );
    expect(matched.size).toBe(0);
  });

  it("refuses an in-window video with a title Ripple never sent", () => {
    const matched = matchHandoffsToChannelVideos(
      [candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z")],
      [video("v1", "my dog ate my keys", "2026-08-20T18:00:00Z")],
      new Set(),
    );
    expect(matched.size).toBe(0);
  });

  it("refuses when a post has no title to match on", () => {
    const matched = matchHandoffsToChannelVideos(
      [candidate("t1", null, "2026-08-20T15:00:00Z")],
      [video("v1", "", "2026-08-20T18:00:00Z")],
      new Set(),
    );
    expect(matched.size).toBe(0);
  });

  it("refuses both sides of an ambiguous pair rather than guessing", () => {
    const twoVideos = matchHandoffsToChannelVideos(
      [candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z")],
      [
        video("v1", "Glow Routine", "2026-08-20T18:00:00Z"),
        video("v2", "glow routine", "2026-08-21T18:00:00Z"),
      ],
      new Set(),
    );
    expect(twoVideos.size).toBe(0);

    const twoPosts = matchHandoffsToChannelVideos(
      [
        candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z"),
        candidate("t2", "Glow Routine", "2026-08-21T15:00:00Z"),
      ],
      [video("v1", "Glow Routine", "2026-08-20T18:00:00Z")],
      new Set(),
    );
    expect(twoPosts.size).toBe(0);
  });

  it("never re-claims a video another PlatformPost already holds", () => {
    const matched = matchHandoffsToChannelVideos(
      [candidate("t1", "Glow Routine", "2026-08-20T15:00:00Z")],
      [video("v1", "Glow Routine", "2026-08-20T18:00:00Z")],
      new Set(["v1"]),
    );
    expect(matched.size).toBe(0);
  });
});

describe("runBoostedYouTubeRefresh", () => {
  it("only ever selects premium-rail, handed-off posts", async () => {
    installFetch([]);
    await runBoostedYouTubeRefresh();
    const accountWhere = accountFindMany.mock.calls[0]?.[0]?.where as Record<
      string,
      unknown
    >;
    expect(accountWhere).toMatchObject({
      platform: "YOUTUBE",
      provider: "PARTNER",
      disconnectedAt: null,
      scheduledPosts: {
        some: { scheduledPost: { premiumRail: true, publishHandoff: { not: null } } },
      },
    });
  });

  it("writes the view count for a handed-off post that matches", async () => {
    installFetch([
      {
        id: "vidMATCH001",
        title: "Three ways to layer glow serum",
        publishedAt: "2026-08-20T18:00:00.000Z",
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(result.postsUpdated).toBe(1);
    expect(trackPublishedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postTargetId: "target-1",
        connectedAccountId: "acc-1",
        platform: "YOUTUBE",
        platformPostId: "vidMATCH001",
        permalinkUrl: "https://www.youtube.com/watch?v=vidMATCH001",
      }),
    );
    expect(platformPostUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewCount: 4321 }),
      }),
    );
  });

  it("mints NOTHING for a channel video that matches nothing Ripple sent", async () => {
    installFetch([
      {
        id: "vidOLD00001",
        title: "my 2019 vlog",
        publishedAt: "2019-05-02T10:00:00.000Z",
        viewCount: "980000",
      },
      {
        id: "vidOTHER001",
        title: "sponsored by someone else",
        publishedAt: "2026-08-20T17:00:00.000Z",
        viewCount: "12000",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(trackPublishedPost).not.toHaveBeenCalled();
    expect(platformPostUpdateMany).not.toHaveBeenCalled();
    expect(result.postsDiscovered).toBe(0);
    expect(result.postsUpdated).toBe(0);
  });

  it("writes nothing when the match is ambiguous", async () => {
    targetFindMany.mockResolvedValue([
      handedOffTarget(),
      handedOffTarget({
        id: "target-2",
        scheduledPost: {
          scheduledAt: new Date("2026-08-21T15:00:00.000Z"),
          description: "three ways to layer glow serum",
        },
      }),
    ] as never);
    installFetch([
      {
        id: "vidMATCH001",
        title: "Three ways to layer glow serum",
        publishedAt: "2026-08-20T18:00:00.000Z",
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(trackPublishedPost).not.toHaveBeenCalled();
    expect(result.postsDiscovered).toBe(0);
  });

  it("writes nothing when the handle resolves to no channel", async () => {
    installFetch([], { handleFound: false });
    const result = await runBoostedYouTubeRefresh();
    expect(result.status).toBe("ok");
    expect(result.errors).toBe(0);
    expect(trackPublishedPost).not.toHaveBeenCalled();
  });

  it("stops the pass when the quota runs out mid-run", async () => {
    accountFindMany.mockResolvedValue([
      { id: "acc-1", username: "glow.partner.yt" },
      { id: "acc-2", username: "second.partner.yt" },
    ] as never);
    installFetch([
      {
        id: "vidMATCH001",
        title: "Three ways to layer glow serum",
        publishedAt: "2026-08-20T18:00:00.000Z",
        viewCount: "4321",
      },
    ]);
    let calls = 0;
    ensureYouTubeUnitBudget.mockImplementation(async () => {
      calls++;
      // 4 units for the first handle, then the budget is gone.
      if (calls > 4) throw new YouTubeUnitBudgetExhaustedError("bulk", 9000, 9000);
    });

    const result = await runBoostedYouTubeRefresh();

    expect(result.status).toBe("quota-exhausted");
    expect(result.postsDiscovered).toBe(1);
  });

  it("never writes 0 for a video whose statistics are hidden", async () => {
    installFetch([
      {
        id: "vidMATCH001",
        title: "Three ways to layer glow serum",
        publishedAt: "2026-08-20T18:00:00.000Z",
        // no viewCount — hidden statistics
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(result.postsUpdated).toBe(0);
    expect(platformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("does not touch a normal-rail post sitting on a boosted deal", async () => {
    // The rail is resolved from the POST: a boosted deal's API-rail posts are
    // excluded by the same predicate on BOTH reads, so neither the refresh
    // rail nor the discovery rail can ever see one.
    installFetch([
      {
        id: "vidMATCH001",
        title: "Three ways to layer glow serum",
        publishedAt: "2026-08-20T18:00:00.000Z",
        viewCount: "4321",
      },
    ]);

    await runBoostedYouTubeRefresh();

    const premiumOnly = {
      scheduledPost: { premiumRail: true, publishHandoff: { not: null } },
    };
    expect(targetFindMany.mock.calls[0]?.[0]?.where).toMatchObject(premiumOnly);
    expect(
      (platformPostFindMany.mock.calls[0]?.[0]?.where as Record<string, unknown>)
        ?.scheduledPostTarget,
    ).toMatchObject(premiumOnly);
  });
});
