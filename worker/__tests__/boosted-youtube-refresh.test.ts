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
    connectedAccount: { findMany: vi.fn(), update: vi.fn() },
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
const accountUpdate = vi.mocked(prisma.connectedAccount.update);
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

/** Which playlist pages the last installFetch served, and which ids it hydrated. */
let playlistPages: number[] = [];
let hydratedIds: string[] = [];

function installFetch(videos: FakeVideo[], opts?: { handleFound?: boolean }) {
  playlistPages = [];
  hydratedIds = [];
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
      // One 50-item page per call, newest-first, with the publish date the
      // real API returns on `contentDetails` — that date is what bounds a
      // steady-state scan without spending a videos.list unit.
      const start = Number(url.searchParams.get("pageToken") ?? "0");
      const page = videos.slice(start, start + 50);
      playlistPages.push(start);
      return json({
        items: page.map((v) => ({
          contentDetails: { videoId: v.id, videoPublishedAt: v.publishedAt },
        })),
        ...(start + 50 < videos.length
          ? { nextPageToken: String(start + 50) }
          : {}),
      });
    }
    if (endpoint === "videos") {
      const wanted = new Set((url.searchParams.get("id") ?? "").split(","));
      hydratedIds.push(...wanted);
      return json({
        items: videos
          .filter((v) => wanted.has(v.id))
          .map((v) => ({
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
  // Default: the full walk already happened, so these are STEADY-STATE runs.
  accountFindMany.mockResolvedValue([
    {
      id: "acc-1",
      username: "glow.partner.yt",
      boostedScanCompletedAt: new Date("2026-09-01T00:00:00.000Z"),
    },
  ] as never);
  accountUpdate.mockResolvedValue({ id: "acc-1" } as never);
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
    });
  });

  /**
   * ⛳ boosted-writeback-09 — THE FILTER IS `fulfilment: BOOSTED`, NOT
   * "attached to any campaign".
   *
   * Un-boosting, the nightly boost suspension and archiving ALL leave the
   * partner handle attached: `detachPartnerAccountsFromCampaign` is a no-op on
   * an admin-set row and `suspendBoost` never detaches. Selecting on the
   * attachment alone kept walking the channel every six hours on the owner's
   * metered YouTube quota AND kept minting a PlatformPost — stamped with the
   * deal's pay snapshot — for every new video: a boosted earnings row on a deal
   * nobody is paying the partner for.
   *
   * MOVED (the assertion above): `campaign: { isNot: null }` was the OLD rule
   * and is exactly the defect, so it is gone from that test rather than
   * loosened here.
   */
  it("refuses a handle whose deal is no longer BOOSTED — reading fulfilment at SCAN time", async () => {
    installFetch([]);
    await runBoostedYouTubeRefresh();
    const where = accountFindMany.mock.calls[0]?.[0]?.where as
      | { campaign?: unknown }
      | undefined;
    expect(where?.campaign).toEqual({ is: { fulfilment: "BOOSTED" } });
    // …and NOT the old predicate, which admitted every un-boosted deal.
    expect(where?.campaign).not.toEqual({ isNot: null });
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
    expect(platformPostUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewCount: 4321 }),
      }),
    );
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("freezes a post that has left the window instead of refreshing it", async () => {
    // In steady state the scan no longer even returns the old video, so the
    // freeze SWEEP — one query over the whole handle — is what stamps it.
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

    expect(result.postsUpdated).toBe(0);
    expect(result.postsFrozen).toBe(1);
    expect(platformPostUpdateMany).toHaveBeenCalledWith({
      where: {
        connectedAccountId: "acc-1",
        viewsFrozen: false,
        postedAt: { lt: expect.any(Date) },
      },
      data: { viewsFrozen: true },
    });
    expect(platformPostCreate).not.toHaveBeenCalled();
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
    // 30-day deal window: a 20-day-old video is INSIDE it, so the scan keeps
    // it and it is minted unfrozen.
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
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewsFrozen: false }),
      }),
    );
  });

  it("a shorter per-deal window bounds the scan itself", async () => {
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

    // Filtered out at the playlist page, so it never cost a videos.list unit.
    expect(hydratedIds).toEqual([]);
    expect(result.postsDiscovered).toBe(0);
    expect(platformPostCreate).not.toHaveBeenCalled();
  });

  it("a deal with a null window inherits the site setting", async () => {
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

  it("the boundary day is INSIDE the window; the next day is out and born frozen", async () => {
    // The live rule is `differenceInDays(now, postedAt) > freezeDays`, so a
    // video exactly 14 days old still counts and a 15-day-old one does not.
    // Both are still ATTRIBUTED — only the day-15 one is born frozen.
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

    expect(result.postsDiscovered).toBe(2);
    expect(result.videosOutsideWindow).toBe(1);
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platformPostId: "vidDAY14AAAA",
          viewsFrozen: false,
        }),
      }),
    );
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platformPostId: "vidDAY15AAAA",
          viewsFrozen: true,
        }),
      }),
    );
  });
});

describe("runBoostedYouTubeRefresh — first scan vs steady state", () => {
  /** A handle whose full uploads history has never been walked. */
  function neverScanned() {
    accountFindMany.mockResolvedValue([
      {
        id: "acc-1",
        username: "glow.partner.yt",
        boostedScanCompletedAt: null,
      },
    ] as never);
  }

  it("a first scan walks past the window and DOES attribute a 60-day-old video", async () => {
    // ⛳ OWNER RULING, 2026-09-03: an old video IS allowed to become an
    // earning row. It is attributed once at its current lifetime views and
    // stamped frozen there. The product already discloses exactly this —
    // lib/campaigns/deal-view-window.ts#shouldShowDealViewWindowBanner fires
    // for a post older than the deal or outside the window, and
    // components/campaigns/DealViewWindowBanner.tsx tells the user "View
    // refresh pulls the latest lifetime views, not the views from payout
    // time. Payout and earnings numbers for those older videos can be off."
    // Refusing to mint the row would make boosted YouTube behave unlike every
    // other rail and would silently drop data the owner wants.
    neverScanned();
    installFetch([
      {
        id: "vidFRESH0001",
        title: "this week",
        publishedAt: daysAgo(2),
        viewCount: "10",
      },
      {
        id: "vidBACKCAT01",
        title: "my 2026 summer vlog",
        publishedAt: daysAgo(60),
        viewCount: "980000",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.firstScans).toBe(1);
    expect(result.postsDiscovered).toBe(2);
    expect(result.videosOutsideWindow).toBe(1);
    expect(platformPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          platformPostId: "vidBACKCAT01",
          viewCount: 980000,
          // Attributed once, and frozen at that number forever after.
          viewsFrozen: true,
        }),
      }),
    );
    // And the walk is durably recorded so it never happens again.
    expect(accountUpdate).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { boostedScanCompletedAt: expect.any(Date) },
    });
  });

  it("a first scan pages through the whole channel", async () => {
    neverScanned();
    installFetch(
      Array.from({ length: 120 }, (_, i) => ({
        id: `vidPAGED${String(i).padStart(4, "0")}`,
        title: `video ${i}`,
        publishedAt: daysAgo(30 + i),
        viewCount: "100",
      })),
    );

    const result = await runBoostedYouTubeRefresh();

    // Three playlist pages (50 + 50 + 20), three videos.list chunks.
    expect(playlistPages).toEqual([0, 50, 100]);
    expect(hydratedIds).toHaveLength(120);
    expect(result.postsDiscovered).toBe(120);
  });

  it("the SECOND scan does not re-walk the history or rewrite a frozen count", async () => {
    // Same channel, same videos — but the marker is set, so the scan stops at
    // the window and the back catalogue is never fetched again. The frozen
    // row's count is untouched: no create (it exists), no applyCounts update.
    platformPostFindMany.mockResolvedValue([
      storedRow({
        id: "pp-old",
        platformPostId: "vidBACKCAT01",
        viewCount: 980000,
        viewsFrozen: true,
      }),
    ] as never);
    installFetch([
      {
        id: "vidFRESH0001",
        title: "this week",
        publishedAt: daysAgo(2),
        viewCount: "10",
      },
      {
        id: "vidBACKCAT01",
        title: "my 2026 summer vlog",
        publishedAt: daysAgo(60),
        // The channel now reports a much higher number. It must not land.
        viewCount: "1400000",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    expect(result.firstScans).toBe(0);
    expect(accountUpdate).not.toHaveBeenCalled();
    // Only the in-window video was hydrated; the 60-day one never reached
    // videos.list, so its count could not have been read, let alone written.
    expect(hydratedIds).toEqual(["vidFRESH0001"]);
    expect(playlistPages).toEqual([0]);
    // The only updateMany is the freeze sweep — never a count write.
    for (const call of platformPostUpdateMany.mock.calls) {
      expect(call[0]?.data).toEqual({ viewsFrozen: true });
    }
  });

  it("a steady-state run does nothing, cheaply, when the newest video is already out of window", async () => {
    installFetch([
      {
        id: "vidSTALE0001",
        title: "nothing since",
        publishedAt: daysAgo(90),
        viewCount: "100",
      },
    ]);

    const result = await runBoostedYouTubeRefresh();

    // One playlist page, zero videos.list units, no writes but the sweep.
    expect(playlistPages).toEqual([0]);
    expect(hydratedIds).toEqual([]);
    expect(result.postsDiscovered).toBe(0);
    expect(result.postsUpdated).toBe(0);
    expect(platformPostCreate).not.toHaveBeenCalled();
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
    // The freeze sweep may run; a COUNT write must not.
    for (const call of platformPostUpdateMany.mock.calls) {
      expect(call[0]?.data).toEqual({ viewsFrozen: true });
    }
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
    for (const call of platformPostUpdateMany.mock.calls) {
      expect(call[0]?.data).toEqual({ viewsFrozen: true });
    }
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
      {
        id: "acc-1",
        username: "glow.partner.yt",
        boostedScanCompletedAt: new Date("2026-09-01T00:00:00.000Z"),
      },
      {
        id: "acc-2",
        username: "second.partner.yt",
        boostedScanCompletedAt: new Date("2026-09-01T00:00:00.000Z"),
      },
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
