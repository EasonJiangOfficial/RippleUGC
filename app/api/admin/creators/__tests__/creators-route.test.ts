/**
 * Tests for /api/admin/creators — the consolidated creators hub's API.
 *
 * The two things that matter here:
 *
 *  1. THE WIDENING. The admin list this hub replaces read
 *     `GET /api/admin/inspiration`, which returns `take: 50` ordered by
 *     `lastScrapedAt desc`. Everything outside that slice — most of the
 *     connected-account rows — could not be refreshed from the UI at all.
 *     GET here returns the whole corpus and POST accepts any id in it.
 *
 *  2. THE PERMISSION DID NOT MOVE WITH THE UI. The hub renders on
 *     /inspiration, a Pro-gated page. Both handlers must still be admin-only,
 *     or relocating the tools would have handed every Pro user a rescrape
 *     button and a view of the entire corpus.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const queueAddMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  scrapeQueue: { add: (...args: unknown[]) => queueAddMock(...args) },
}));

const getSiteSettingsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...args: unknown[]) => getSiteSettingsMock(...args),
}));

const findManyMock = vi.hoisted(() => vi.fn());
const countMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findMany: (...args: unknown[]) => findManyMock(...args),
      count: (...args: unknown[]) => countMock(...args),
    },
  },
}));

import { GET, POST } from "@/app/api/admin/creators/route";

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/creators");
}

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/creators", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function forbidden() {
  return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
}

/** One prisma row in the shape the GET projection expects. */
function dbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    platform: "TIKTOK",
    username: "alpha",
    displayName: null,
    source: "ADMIN",
    sourcedFromConnectedAccountId: null,
    autoActive: true,
    isPopular: false,
    excludedByAdmin: false,
    maxVideoViews: 0,
    lastScrapedAt: null,
    scrapeError: null,
    popularNiche: null,
    _count: { videos: 3 },
    refreshTargets: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  getSiteSettingsMock.mockResolvedValue({ inspirationMaxScrapePerRun: 150 });
  queueAddMock.mockResolvedValue({ id: "job" });
  findManyMock.mockResolvedValue([]);
  countMock.mockResolvedValue(0);
});

describe("GET /api/admin/creators", () => {
  it("returns 403 for a non-admin and never reads the corpus", async () => {
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden() });

    const res = await GET(getReq());

    expect(res.status).toBe(403);
    expect(findManyMock).not.toHaveBeenCalled();
  });

  it("returns the corpus with NO platform, source or popularity filter", async () => {
    // The widening, asserted at the query: any where-clause here would
    // reintroduce the blind spot the old 50-row list had.
    await GET(getReq());

    const args = findManyMock.mock.calls[0][0];
    expect(args.where).toBeUndefined();
    expect(args.orderBy).toEqual({
      lastScrapedAt: { sort: "asc", nulls: "first" },
    });
  });

  it("projects the fields grouping and tags are derived from", async () => {
    findManyMock.mockResolvedValueOnce([
      dbRow({
        source: "PLATFORM",
        sourcedFromConnectedAccountId: "acct_1",
        maxVideoViews: 42_000,
        popularNiche: { name: "Fitness" },
        refreshTargets: [
          { _count: { campaignLinks: 2 } },
          { _count: { campaignLinks: 1 } },
        ],
      }),
    ]);
    countMock.mockResolvedValueOnce(1);

    const body = await (await GET(getReq())).json();

    expect(body.total).toBe(1);
    expect(body.truncated).toBe(false);
    expect(body.creators[0]).toMatchObject({
      id: "c1",
      source: "PLATFORM",
      sourcedFromConnectedAccountId: "acct_1",
      maxVideoViews: 42_000,
      videoCount: 3,
      usedByCampaigns: 3,
      nicheName: "Fitness",
    });
  });

  it("reports truncation instead of silently understating the corpus", async () => {
    findManyMock.mockResolvedValueOnce([dbRow()]);
    countMock.mockResolvedValueOnce(5_000);

    const body = await (await GET(getReq())).json();

    expect(body.total).toBe(5_000);
    expect(body.truncated).toBe(true);
  });
});

describe("POST /api/admin/creators", () => {
  it("returns 403 for a non-admin and enqueues nothing", async () => {
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden() });

    const res = await POST(postReq({ creatorIds: ["c1"] }));

    expect(res.status).toBe(403);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("rejects a missing or empty id list", async () => {
    expect((await POST(postReq({}))).status).toBe(400);
    expect((await POST(postReq({ creatorIds: [] }))).status).toBe(400);
    expect((await POST(postReq({ creatorIds: [1, 2] }))).status).toBe(400);
    expect(queueAddMock).not.toHaveBeenCalled();
  });

  it("enqueues a scrape for a CONNECTED-account creator the old list couldn't reach", async () => {
    findManyMock.mockResolvedValueOnce([
      { id: "plat1", platform: "INSTAGRAM" },
    ]);

    const body = await (await POST(postReq({ creatorIds: ["plat1"] }))).json();

    expect(body.queued).toBe(1);
    expect(queueAddMock).toHaveBeenCalledTimes(1);
    expect(queueAddMock.mock.calls[0][1]).toEqual({ creatorId: "plat1" });
  });

  it("skips platforms with no source and says which", async () => {
    findManyMock.mockResolvedValueOnce([
      { id: "fb", platform: "FACEBOOK" },
      { id: "tt", platform: "TIKTOK" },
    ]);

    const body = await (
      await POST(postReq({ creatorIds: ["fb", "tt"] }))
    ).json();

    expect(body.queued).toBe(1);
    expect(queueAddMock).toHaveBeenCalledTimes(1);
    expect(body.skipped).toContainEqual({
      creatorId: "fb",
      reason: "no-scraper:FACEBOOK",
    });
  });

  it("ENQUEUES a plain YouTube row — it has the Data API v3 source now", async () => {
    findManyMock.mockResolvedValueOnce([
      { id: "yt", platform: "YOUTUBE", sourcedFromConnectedAccount: null },
    ]);

    const body = await (await POST(postReq({ creatorIds: ["yt"] }))).json();

    expect(body.queued).toBe(1);
    expect(body.skipped).toEqual([]);
  });

  it("ENQUEUES a YouTube row that carries a live Post-for-Me source account", async () => {
    // No scraper exists for YouTube and none is being added — but this row
    // can refresh out of already-synced PlatformPost data at zero provider
    // cost (see lib/scrape/pfm-preferred.ts). Its ambiguity-free identity is
    // the sourcedFromConnectedAccount FK, never the channel title.
    findManyMock.mockResolvedValueOnce([
      {
        id: "yt-live",
        platform: "YOUTUBE",
        sourcedFromConnectedAccount: {
          provider: "POST_FOR_ME",
          disconnectedAt: null,
        },
      },
      {
        id: "yt-orphan",
        platform: "YOUTUBE",
        sourcedFromConnectedAccount: null,
      },
      {
        // Facebook can never qualify — PFM does not support it at all.
        id: "fb",
        platform: "FACEBOOK",
        sourcedFromConnectedAccount: {
          provider: "POST_FOR_ME",
          disconnectedAt: null,
        },
      },
    ]);

    const body = await (
      await POST(postReq({ creatorIds: ["yt-live", "yt-orphan", "fb"] }))
    ).json();

    // Both YouTube rows are enqueued now — the FK one refreshes for free out
    // of PlatformPost, the orphan one through the Data API v3 source. Only
    // FACEBOOK, which still has no source at all, is skipped.
    expect(body.queued).toBe(2);
    expect(body.skipped).toEqual([
      { creatorId: "fb", reason: "no-scraper:FACEBOOK" },
    ]);
  });

  it("drops ids that are not in the corpus rather than enqueueing them", async () => {
    findManyMock.mockResolvedValueOnce([{ id: "real", platform: "TIKTOK" }]);

    const body = await (
      await POST(postReq({ creatorIds: ["real", "ghost"] }))
    ).json();

    expect(body.queued).toBe(1);
    expect(body.skipped).toContainEqual({
      creatorId: "ghost",
      reason: "not-found",
    });
  });

  it("caps the batch at inspirationMaxScrapePerRun", async () => {
    // Budget guard: this route must never enqueue more per click than the
    // existing bulk refresh, which uses the same setting.
    getSiteSettingsMock.mockResolvedValueOnce({ inspirationMaxScrapePerRun: 2 });
    const ids = ["a", "b", "c", "d"];
    findManyMock.mockResolvedValueOnce(
      ids.map((id) => ({ id, platform: "TIKTOK" })),
    );

    const body = await (await POST(postReq({ creatorIds: ids }))).json();

    expect(body.queued).toBe(2);
    expect(body.cap).toBe(2);
    expect(queueAddMock).toHaveBeenCalledTimes(2);
    expect(body.skipped.filter((s: { reason: string }) => s.reason === "over-cap")).toHaveLength(2);
  });

  it("dedupes repeated ids so one creator can't burn two slots", async () => {
    findManyMock.mockResolvedValueOnce([{ id: "dup", platform: "TIKTOK" }]);

    const body = await (
      await POST(postReq({ creatorIds: ["dup", "dup", "dup"] }))
    ).json();

    expect(body.queued).toBe(1);
    expect(queueAddMock).toHaveBeenCalledTimes(1);
  });

  it("collapses repeat clicks within a minute via a stable jobId", async () => {
    findManyMock.mockResolvedValue([{ id: "c1", platform: "TIKTOK" }]);

    await POST(postReq({ creatorIds: ["c1"] }));
    await POST(postReq({ creatorIds: ["c1"] }));

    const [first, second] = queueAddMock.mock.calls;
    expect(first[2].jobId).toBe(second[2].jobId);
    expect(first[2].jobId).toMatch(/^admin-hub-c1-\d+$/);
  });

  it("surfaces a queue outage as 502 rather than reporting success", async () => {
    findManyMock.mockResolvedValueOnce([{ id: "c1", platform: "TIKTOK" }]);
    queueAddMock.mockRejectedValueOnce(new Error("redis down"));

    const res = await POST(postReq({ creatorIds: ["c1"] }));

    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("redis down");
  });

  it("returns queued: 0 without touching the queue when nothing is eligible", async () => {
    findManyMock.mockResolvedValueOnce([{ id: "fb", platform: "FACEBOOK" }]);

    const body = await (await POST(postReq({ creatorIds: ["fb"] }))).json();

    expect(body.queued).toBe(0);
    expect(queueAddMock).not.toHaveBeenCalled();
  });
});
