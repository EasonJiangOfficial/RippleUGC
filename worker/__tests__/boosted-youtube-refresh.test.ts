/**
 * Boosted YouTube view counts — the HTTP layer is mocked at `fetch`, so the
 * real client (lib/scrape/youtube-inspiration.ts) and the real window rule
 * (lib/view-freeze.ts) run.
 *
 * The load-bearing test is "a channel video published 60 days ago never
 * becomes an earning row": the freeze window stops UPDATES to a view count, it
 * does NOT stop the FIRST one, so a naive "scrape everything then freeze what
 * is old" would credit the creator's whole back catalogue once at its lifetime
 * views. That is the difference between a view-count feature and a silent
 * one-off overpayment.
 *
 * Callers: vitest. Production: worker/index.ts registers runBoostedYouTubeRefresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: vi.fn() },
    platformPost: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    publicCreatorVideo: { findMany: vi.fn().mockResolvedValue([]) },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-1" }),
    },
  },
}));

const loadCampaignPaySnapshot = vi.fn(async (..._args: unknown[]) => ({
  paymentPerVideoSnapshot: null,
  basePayMinViewsSnapshot: 0,
  campaignViewFreezeDays: null as number | null,
}));
vi.mock("@/lib/sync/campaign-pay-snapshot", () => ({
  loadCampaignPaySnapshot: (...args: unknown[]) =>
    loadCampaignPaySnapshot(...args),
}));

const getSiteSettings = vi.fn(async () => ({ viewFreezeDays: 14 }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => getSiteSettings(),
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
import { runBoostedYouTubeRefresh } from "../boosted-youtube-refresh";

const accountFindMany = vi.mocked(prisma.connectedAccount.findMany);
const platformPostFindMany = vi.mocked(prisma.platformPost.findMany);
const platformPostUpdateMany = vi.mocked(prisma.platformPost.updateMany);
const platformPostCreate = vi.mocked(prisma.platformPost.create);

const CHANNEL_ID = "UCboostedchannelid00001";
/** Frozen clock so "N days ago" is exact in every assertion below. */
const NOW = new Date("2026-09-03T12:00:00.000Z");

/** An ISO timestamp exactly `days` days before NOW. */
function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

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

/** An existing PlatformPost row on the boosted handle, as the pass reads it. */
function storedRow(over: Record<string, unknown> = {}) {
  return {
    id: "pp-1",
    platformPostId: "vidINWINDOW1",
    viewCount: 100,
    likeCount: 1,
    commentCount: 0,
    viewsFrozen: false,
    scheduledPostTarget: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  process.env.GOOGLE_API_KEY = "test-key";
  ensureYouTubeUnitBudget.mockResolvedValue(undefined);
  getSiteSettings.mockResolvedValue({ viewFreezeDays: 14 });
  loadCampaignPaySnapshot.mockResolvedValue({
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    campaignViewFreezeDays: null,
  });
  accountFindMany.mockResolvedValue([
    { id: "acc-1", username: "glow.partner.yt" },
  ] as never);
  platformPostFindMany.mockResolvedValue([] as never);
  platformPostUpdateMany.mockResolvedValue({ count: 1 } as never);
  platformPostCreate.mockResolvedValue({ id: "pp-new" } as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_API_KEY;
});

describe("runBoostedYouTubeRefresh — selection", () => {
  it("scans every boosted YouTube handle attached to a deal", async () => {
    installFetch([]);
    await runBoostedYouTubeRefresh();
    expect(accountFindMany.mock.calls[0]?.[0]?.where).toMatchObject({
      platform: "YOUTUBE",
      provider: "PARTNER",
      disconnectedAt: null,
      campaign: { isNot: null },
    });
  });
});

describe("runBoostedYouTubeRefresh — the deal's freeze window", () => {
  it("refreshes a boosted post inside the window", async () => {
    platformPostFindMany.mockResolvedValue([storedRow()] as never);
    installFetch([
      {
        id: "vidINWINDOW1",
        title: "Three ways to layer glow serum",
        publishedAt: daysAgo(3),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsUpdated).toBe(1);
    expect(result.postsFrozen).toBe(0);
    expect(platformPostUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewCount: 4321 }),
      }),
    );
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("does not refresh a post outside the window, and never re-attributes it", async () => {
    platformPostFindMany.mockResolvedValue([
      storedRow({ platformPostId: "vidOLDROW001" }),
    ] as never);
    installFetch([
      {
        id: "vidOLDROW001",
        title: "Three ways to layer glow serum",
        publishedAt: daysAgo(40),
        viewCount: "999999",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    // Frozen, not refreshed: the flag is DERIVED from the window, not asserted.
    expect(result.postsUpdated).toBe(0);
    expect(result.postsDiscovered).toBe(0);
    expect(result.postsFrozen).toBe(1);
    expect(platformPostUpdateMany).toHaveBeenCalledWith({
      where: { id: "pp-1", viewsFrozen: false },
      data: { viewsFrozen: true },
    });
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("⛔ NEVER mints an earning row for a video published 60 days ago", async () => {
    // The whole point. The scan SEES the back catalogue (videosSeen counts it)
    // but a first sighting outside the window mints nothing at all — no row,
    // no view count, no earnings. Minting-then-freezing would credit its full
    // lifetime views once and lock them in.
    installFetch([
      {
        id: "vidBACKCAT01",
        title: "my 2026 summer vlog",
        publishedAt: daysAgo(60),
        viewCount: "980000",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.videosSeen).toBe(1);
    expect(result.videosOutsideWindow).toBe(1);
    expect(result.postsDiscovered).toBe(0);
    expect(platformPostCreate).not.toHaveBeenCalled();
    expect(platformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("mints an in-window video the deal never handed off", async () => {
    installFetch([
      {
        id: "vidFRESH0001",
        title: "glow serum routine",
        publishedAt: daysAgo(2),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          connectedAccountId: "acc-1",
          platformPostId: "vidFRESH0001",
          platform: "YOUTUBE",
          viewCount: 4321,
          viewsFrozen: false,
          permalinkUrl: "https://www.youtube.com/watch?v=vidFRESH0001",
        }),
      }),
    );
  });

  it("honours an explicit per-deal viewFreezeDays over the 14-day default", async () => {
    // 30-day deal window: a 20-day-old video is INSIDE it, where the default
    // would have refused the row entirely.
    loadCampaignPaySnapshot.mockResolvedValue({
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      campaignViewFreezeDays: 30,
    });
    installFetch([
      {
        id: "vidDAY20AAAA",
        title: "glow serum routine",
        publishedAt: daysAgo(20),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(result.videosOutsideWindow).toBe(0);
  });

  it("a shorter per-deal window excludes a video the default would have taken", async () => {
    loadCampaignPaySnapshot.mockResolvedValue({
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      campaignViewFreezeDays: 3,
    });
    installFetch([
      {
        id: "vidDAY10AAAA",
        title: "glow serum routine",
        publishedAt: daysAgo(10),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.videosOutsideWindow).toBe(1);
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("a deal with a null window inherits the site setting", async () => {
    // campaignViewFreezeDays stays null (the beforeEach default); the site
    // says 21, so a 20-day-old video is in-window.
    getSiteSettings.mockResolvedValue({ viewFreezeDays: 21 });
    installFetch([
      {
        id: "vidDAY20BBBB",
        title: "glow serum routine",
        publishedAt: daysAgo(20),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(result.videosOutsideWindow).toBe(0);
  });

  it("the boundary day is INSIDE the window; the next day is out", async () => {
    // The live rule is `differenceInDays(now, postedAt) > freezeDays`, so a
    // video exactly 14 days old still counts and a 15-day-old one does not.
    installFetch([
      {
        id: "vidDAY14AAAA",
        title: "day fourteen",
        publishedAt: daysAgo(14),
        viewCount: "100",
      },
      {
        id: "vidDAY15AAAA",
        title: "day fifteen",
        publishedAt: daysAgo(15),
        viewCount: "100",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsDiscovered).toBe(1);
    expect(result.videosOutsideWindow).toBe(1);
    expect(platformPostCreate).toHaveBeenCalledTimes(1);
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ platformPostId: "vidDAY14AAAA" }),
      }),
    );
  });
});

describe("runBoostedYouTubeRefresh — write guards", () => {
  it("never writes 0 over a stored count for a hidden-stats video", async () => {
    platformPostFindMany.mockResolvedValue([storedRow()] as never);
    installFetch([
      {
        id: "vidINWINDOW1",
        title: "Three ways to layer glow serum",
        publishedAt: daysAgo(3),
        // no viewCount — the channel hides this video's statistics
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsUpdated).toBe(0);
    expect(platformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("does not touch a normal-rail post sitting on a boosted deal", async () => {
    platformPostFindMany.mockResolvedValue([
      storedRow({
        scheduledPostTarget: {
          scheduledPost: { premiumRail: false, publishHandoff: null },
        },
      }),
    ] as never);
    installFetch([
      {
        id: "vidINWINDOW1",
        title: "Three ways to layer glow serum",
        publishedAt: daysAgo(3),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsUpdated).toBe(0);
    expect(platformPostUpdateMany).not.toHaveBeenCalled();
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("refreshes a handed-off premium-rail post", async () => {
    platformPostFindMany.mockResolvedValue([
      storedRow({
        scheduledPostTarget: {
          scheduledPost: { premiumRail: true, publishHandoff: { sheet: "x" } },
        },
      }),
    ] as never);
    installFetch([
      {
        id: "vidINWINDOW1",
        title: "Three ways to layer glow serum",
        publishedAt: daysAgo(3),
        viewCount: "4321",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.postsUpdated).toBe(1);
  });
});

describe("runBoostedYouTubeRefresh — failure modes", () => {
  it("writes nothing when the handle resolves to no channel", async () => {
    installFetch([], { handleFound: false });
    const result = await runBoostedYouTubeRefresh();
    expect(result.status).toBe("ok");
    expect(result.errors).toBe(0);
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("stops the pass when the quota runs out mid-run", async () => {
    accountFindMany.mockResolvedValue([
      { id: "acc-1", username: "glow.partner.yt" },
      { id: "acc-2", username: "second.partner.yt" },
    ] as never);
    installFetch([
      {
        id: "vidFRESH0001",
        title: "glow serum routine",
        publishedAt: daysAgo(2),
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
});
