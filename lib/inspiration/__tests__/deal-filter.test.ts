/**
 * The Inspiration page's UGC deal filter, at the data layer.
 *
 * Owner, 2026-10-28: *"for sorting videos on the inspiration page, allow it to
 * be per UGC deal. Same with the creators section."*
 *
 * Pinned here:
 *   - `resolveDealInspirationScope` looks the deal up on the SESSION user, live
 *     rows only, and returns the deal PLUS its master (popular creators are
 *     attached to the master: app/api/inspiration/ask/route.ts).
 *   - Trending Now's TrendVideo id-prefilter carries the deal predicate through
 *     the ONE `popularCreatorExistsSql`, bound, never interpolated.
 *   - Trending Now's PublicCreatorVideo pool and the Popular creators list
 *     filter on `popularCampaignId IN (...)`.
 *   - An empty deal set is strict: nothing, never the whole corpus.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/brand-inspiration", () => ({
  syncInspirationForAssignedCampaign: vi.fn(async () => undefined),
}));

const { prismaMock, nicheMock } = vi.hoisted(() => ({
  prismaMock: {
    campaign: { findFirst: vi.fn() },
    publicCreator: { findMany: vi.fn() },
    publicCreatorVideo: { findMany: vi.fn(), groupBy: vi.fn() },
    trendVideo: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
  nicheMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: nicheMock,
}));

import { resolveDealInspirationScope } from "@/lib/inspiration/deal-scope";
import { buildPopularCreatorTrendVideoIdQuery } from "@/lib/inspiration/trending-creator-filter";
import { getTrendingFeed } from "@/lib/inspiration/trending-feed";
import { listPopularCreators } from "@/lib/inspiration/popular-creators";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.groupBy.mockResolvedValue([]);
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  nicheMock.mockResolvedValue(null);
});

describe("resolveDealInspirationScope", () => {
  it("looks the deal up on the session user, live rows only", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null);
    expect(await resolveDealInspirationScope("u1", "deal-x")).toBeNull();
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "deal-x", userId: "u1", archivedAt: null },
      select: { id: true, masterCampaignId: true },
    });
    expect(nicheMock).not.toHaveBeenCalled();
  });

  it("a replica scopes to itself AND its master, with the deal's niche", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: "replica-1",
      masterCampaignId: "master-1",
    });
    nicheMock.mockResolvedValue("niche-fit");
    expect(await resolveDealInspirationScope("u1", "replica-1")).toEqual({
      campaignId: "replica-1",
      campaignIds: ["replica-1", "master-1"],
      nicheId: "niche-fit",
    });
    expect(nicheMock).toHaveBeenCalledWith("replica-1");
  });

  it("a personal deal scopes to itself only, and may have no niche", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: "own-1",
      masterCampaignId: null,
    });
    expect(await resolveDealInspirationScope("u1", "own-1")).toEqual({
      campaignId: "own-1",
      campaignIds: ["own-1"],
      nicheId: null,
    });
  });
});

describe("Trending Now prefilter SQL with a deal", () => {
  const since = new Date("2026-10-20T00:00:00Z");

  it("adds the bound popularCampaignId predicate inside the EXISTS", () => {
    const q = buildPopularCreatorTrendVideoIdQuery({
      since,
      campaignIds: ["replica-1", "master-1"],
      limit: 300,
    });
    expect(q.sql).toContain(`pc."popularCampaignId" IN (`);
    // Inside the popular-creator semi-join, not a second clause on tv.
    expect(q.sql.indexOf(`pc."popularCampaignId"`)).toBeGreaterThan(
      q.sql.indexOf("EXISTS"),
    );
    expect(q.sql).not.toContain("replica-1");
    expect(q.values).toEqual([since, "replica-1", "master-1", 300]);
  });

  it("is unchanged without a deal", () => {
    const q = buildPopularCreatorTrendVideoIdQuery({ since, limit: 300 });
    expect(q.sql).not.toContain("popularCampaignId");
    expect(q.values).toEqual([since, 300]);
  });
});

describe("getTrendingFeed with a deal", () => {
  it("scopes both pools to the deal's creators", async () => {
    await getTrendingFeed({ campaignIds: ["replica-1", "master-1"] });

    const sql = prismaMock.$queryRaw.mock.calls[0][0];
    expect(sql.sql).toContain(`pc."popularCampaignId" IN (`);
    expect(sql.values).toEqual(
      expect.arrayContaining(["replica-1", "master-1"]),
    );

    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(pcvWhere.creator).toEqual({
      isPopular: true,
      popularCampaignId: { in: ["replica-1", "master-1"] },
    });
  });

  it("an empty deal set returns nothing and queries nothing", async () => {
    expect(await getTrendingFeed({ campaignIds: [] })).toEqual([]);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
  });

  it("without a deal the PublicCreatorVideo filter is unchanged", async () => {
    await getTrendingFeed({ nicheId: "n1" });
    const pcvWhere =
      prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where;
    expect(pcvWhere.creator).toEqual({ isPopular: true, popularNicheId: "n1" });
  });
});

describe("listPopularCreators with a deal", () => {
  it("lists only creators attached to the deal or its master", async () => {
    await listPopularCreators(undefined, {
      campaignIds: ["replica-1", "master-1"],
    });
    const where = prismaMock.publicCreator.findMany.mock.calls[0][0].where;
    expect(where.isPopular).toBe(true);
    expect(where.popularCampaignId).toEqual({ in: ["replica-1", "master-1"] });
    expect(where).not.toHaveProperty("popularNicheId");
  });

  it("an empty deal set lists nobody and queries nothing", async () => {
    expect(await listPopularCreators(undefined, { campaignIds: [] })).toEqual(
      [],
    );
    expect(prismaMock.publicCreator.findMany).not.toHaveBeenCalled();
  });

  it("without a deal the where carries no deal key", async () => {
    await listPopularCreators("n1");
    const where = prismaMock.publicCreator.findMany.mock.calls[0][0].where;
    expect(where.popularNicheId).toBe("n1");
    expect(where).not.toHaveProperty("popularCampaignId");
  });
});
