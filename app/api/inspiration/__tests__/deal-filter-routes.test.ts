/**
 * The three Inspiration discovery routes under the page's UGC deal filter
 * (`?campaignId=`): trending, popular-creators, trending-formats.
 *
 * Owner, 2026-10-28: *"for sorting videos on the inspiration page, allow it to
 * be per UGC deal. Same with the creators section."*
 *
 * Per route: no session → 401, not Pro → 403, a foreign or archived deal → 404
 * (one answer, no oracle), a live joinable brand deal the creator is not in is
 * accepted and scopes to that master alone (owner, 2026-10-29: *"it should
 * show all ugc deals on ripple"*), an invite-only master is still a 404, a replica scopes to its master's popular creators,
 * and the deal overrides the niche. The deal is resolved on the SESSION user
 * that `requireInspirationUser` returns: these routes stay in their
 * "exempt: inspiration library (session; not view-as lane)" registry class.
 *
 * `lib/inspiration/deal-scope.ts` runs for real against a fixture campaign
 * table that honours the `where` it is given, so "archived" and "foreign" are
 * decided by the production query, not by the mock.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const {
  gateMock,
  feedMock,
  popularMock,
  formatsMock,
  nicheMock,
  campaignRows,
  prismaMock,
} = vi.hoisted(() => {
  type Row = {
    id: string;
    userId: string;
    archivedAt: Date | null;
    masterCampaignId: string | null;
    isJoinable?: boolean;
    isMaster?: boolean;
    brandId?: string | null;
    brand?: { brandName: string | null; name: string | null; orgType: string | null } | null;
  };
  const campaignRows: Row[] = [];
  return {
    gateMock: vi.fn(),
    feedMock: vi.fn(),
    popularMock: vi.fn(),
    formatsMock: vi.fn(),
    nicheMock: vi.fn(),
    campaignRows,
    prismaMock: {
      campaign: {
        // Honours both lookups: the session user's own deal (`userId`), and
        // the live brand deal predicate's Prisma half (`isJoinable`, …,
        // lib/inspiration/brand-deals.ts). The JS half runs for real.
        findFirst: vi.fn(
          async ({
            where,
          }: {
            where: {
              id: string;
              userId?: string;
              archivedAt: null;
              isJoinable?: boolean;
              masterCampaignId?: null;
              OR?: unknown;
            };
          }) => {
            const row = campaignRows.find((r) => {
              if (r.id !== where.id) return false;
              if (r.archivedAt !== null) return false;
              if (where.userId !== undefined) return r.userId === where.userId;
              return (
                where.isJoinable === true &&
                r.isJoinable === true &&
                r.masterCampaignId === null &&
                (r.isMaster === true || (r.brandId ?? null) !== null)
              );
            });
            if (!row) return null;
            return where.userId !== undefined
              ? { id: row.id, masterCampaignId: row.masterCampaignId }
              : {
                  id: row.id,
                  name: "x",
                  userId: row.userId,
                  brandId: row.brandId ?? null,
                  isMaster: row.isMaster ?? false,
                  brand: row.brand ?? null,
                };
          },
        ),
      },
    },
  };
});

vi.mock("@/lib/plan", () => ({ requireInspirationUser: gateMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: nicheMock,
}));
vi.mock("@/lib/inspiration/trending-feed", () => ({
  getTrendingFeed: feedMock,
}));
vi.mock("@/lib/inspiration/popular-creators", () => ({
  listPopularCreators: popularMock,
}));
vi.mock("@/lib/inspiration/trending-formats", () => ({
  listPublishedTrendingFormats: formatsMock,
}));

import { GET as trendingGET } from "@/app/api/inspiration/trending/route";
import { GET as popularGET } from "@/app/api/inspiration/popular-creators/route";
import { GET as formatsGET } from "@/app/api/inspiration/trending-formats/route";

const ROUTES = [
  { name: "trending", GET: trendingGET, path: "/api/inspiration/trending" },
  {
    name: "popular-creators",
    GET: popularGET,
    path: "/api/inspiration/popular-creators",
  },
  {
    name: "trending-formats",
    GET: formatsGET,
    path: "/api/inspiration/trending-formats",
  },
] as const;

function req(path: string, qs: string): NextRequest {
  return new NextRequest(`http://localhost${path}${qs ? `?${qs}` : ""}`);
}

const SESSION = "creator-1";

beforeEach(() => {
  vi.clearAllMocks();
  campaignRows.length = 0;
  campaignRows.push(
    // The session creator's replica of a brand master.
    {
      id: "replica-1",
      userId: SESSION,
      archivedAt: null,
      masterCampaignId: "master-1",
    },
    // The brand's master, owned by the brand user.
    {
      id: "master-1",
      userId: "brand-1",
      archivedAt: null,
      masterCampaignId: null,
    },
    // A personal deal with no niche.
    { id: "own-1", userId: SESSION, archivedAt: null, masterCampaignId: null },
    // An archived deal of the session creator.
    {
      id: "old-1",
      userId: SESSION,
      archivedAt: new Date("2026-01-01"),
      masterCampaignId: null,
    },
    // Someone else's deal.
    {
      id: "other-1",
      userId: "creator-2",
      archivedAt: null,
      masterCampaignId: null,
    },
    // A live, joinable standalone master the session creator is NOT in.
    {
      id: "live-master",
      userId: "admin-1",
      archivedAt: null,
      masterCampaignId: null,
      isJoinable: true,
      isMaster: true,
      brandId: null,
    },
    // An invite-only (not joinable) master.
    {
      id: "invite-master",
      userId: "admin-1",
      archivedAt: null,
      masterCampaignId: null,
      isJoinable: false,
      isMaster: true,
      brandId: null,
    },
    // An archived joinable master.
    {
      id: "archived-master",
      userId: "admin-1",
      archivedAt: new Date("2026-01-01"),
      masterCampaignId: null,
      isJoinable: true,
      isMaster: true,
      brandId: null,
    },
    // A joinable community program.
    {
      id: "community-master",
      userId: "community-1",
      archivedAt: null,
      masterCampaignId: null,
      isJoinable: true,
      isMaster: false,
      brandId: "community-1",
      brand: { brandName: "Catalyst", name: null, orgType: "COMMUNITY" },
    },
    // Another creator's replica, wrongly marked joinable: still not a master.
    {
      id: "other-replica",
      userId: "creator-2",
      archivedAt: null,
      masterCampaignId: "live-master",
      isJoinable: true,
      brandId: "brand-1",
    },
    // Another creator's private deal on a brand id, wrongly marked joinable:
    // not the brand org's own row, so not a brand deal.
    {
      id: "other-branded",
      userId: "creator-2",
      archivedAt: null,
      masterCampaignId: null,
      isJoinable: true,
      brandId: "brand-1",
    },
  );
  gateMock.mockResolvedValue({ userId: SESSION, error: null });
  nicheMock.mockImplementation(async (id: string) =>
    id === "replica-1" ? "niche-fit" : null,
  );
  feedMock.mockResolvedValue([]);
  popularMock.mockResolvedValue([]);
  formatsMock.mockResolvedValue([]);
});

describe.each(ROUTES)("GET $path with a UGC deal", ({ GET, path }) => {
  it("no session → 401, nothing read", async () => {
    gateMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(req(path, "campaignId=replica-1"));
    expect(res.status).toBe(401);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });

  it("not Pro → 403, nothing read", async () => {
    gateMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(req(path, "campaignId=replica-1"));
    expect(res.status).toBe(403);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ["another creator's", "other-1"],
    ["an archived", "old-1"],
    ["a non-joinable master the creator is not in", "master-1"],
    ["an invite-only master", "invite-master"],
    ["an archived brand", "archived-master"],
    ["a community program's", "community-master"],
    ["another creator's replica", "other-replica"],
    ["another creator's branded private", "other-branded"],
    ["an unknown", "nope"],
  ])("%s deal id → 404, the same answer", async (_label, id) => {
    const res = await GET(req(path, `campaignId=${id}`));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(feedMock).not.toHaveBeenCalled();
    expect(popularMock).not.toHaveBeenCalled();
    expect(formatsMock).not.toHaveBeenCalled();
  });

  // Owner, 2026-10-29: the filter lists every live brand deal on Ripple.
  it("a live brand deal the creator is not in is accepted, scoped to that master alone", async () => {
    const res = await GET(req(path, "campaignId=live-master"));
    expect(res.status).toBe(200);
  });

  it("looks the deal up on the session user", async () => {
    await GET(req(path, "campaignId=replica-1"));
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "replica-1", userId: SESSION, archivedAt: null },
      }),
    );
  });
});

describe("GET /api/inspiration/trending", () => {
  it("a replica scopes the feed to its own and its master's creators; the deal overrides the niche", async () => {
    const res = await trendingGET(
      req(
        "/api/inspiration/trending",
        "campaignId=replica-1&nicheId=n-other&recencyDays=7",
      ),
    );
    expect(res.status).toBe(200);
    expect(feedMock).toHaveBeenCalledWith({
      nicheId: undefined,
      recencyDays: 7,
      limit: undefined,
      campaignIds: ["replica-1", "master-1"],
    });
  });

  it("without a deal the call is unchanged", async () => {
    await trendingGET(req("/api/inspiration/trending", "nicheId=n1"));
    expect(feedMock).toHaveBeenCalledWith({
      nicheId: "n1",
      recencyDays: undefined,
      limit: undefined,
    });
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });
});

describe("a live brand deal the creator is not in", () => {
  it("trending scopes to the master alone", async () => {
    await trendingGET(
      req("/api/inspiration/trending", "campaignId=live-master"),
    );
    expect(feedMock).toHaveBeenCalledWith({
      nicheId: undefined,
      recencyDays: undefined,
      limit: undefined,
      campaignIds: ["live-master"],
    });
  });

  it("popular creators scope to the master alone", async () => {
    await popularGET(
      req("/api/inspiration/popular-creators", "campaignId=live-master"),
    );
    expect(popularMock).toHaveBeenCalledWith(undefined, {
      campaignIds: ["live-master"],
    });
  });

  it("trending formats follow the master's niche", async () => {
    nicheMock.mockResolvedValue("niche-live");
    formatsMock.mockResolvedValue([{ id: "f9" }]);
    const res = await formatsGET(
      req("/api/inspiration/trending-formats", "campaignId=live-master"),
    );
    expect(await res.json()).toEqual({
      formats: [{ id: "f9" }],
      nicheId: "niche-live",
    });
    expect(nicheMock).toHaveBeenCalledWith("live-master");
  });
});

describe("GET /api/inspiration/popular-creators", () => {
  it("a replica lists its master's popular creators; the deal overrides the niche", async () => {
    popularMock.mockResolvedValue([{ id: "pc-1" }]);
    const res = await popularGET(
      req(
        "/api/inspiration/popular-creators",
        "campaignId=replica-1&nicheId=n1",
      ),
    );
    expect(await res.json()).toEqual({ creators: [{ id: "pc-1" }] });
    expect(popularMock).toHaveBeenCalledWith(undefined, {
      campaignIds: ["replica-1", "master-1"],
    });
  });

  it("without a deal the call is unchanged", async () => {
    await popularGET(req("/api/inspiration/popular-creators", "nicheId=n1"));
    expect(popularMock).toHaveBeenCalledWith("n1");
  });
});

describe("GET /api/inspiration/trending-formats", () => {
  it("a deal lists its niche's formats and names the niche", async () => {
    formatsMock.mockResolvedValue([{ id: "f1" }]);
    const res = await formatsGET(
      req(
        "/api/inspiration/trending-formats",
        "campaignId=replica-1&nicheId=n1",
      ),
    );
    expect(await res.json()).toEqual({
      formats: [{ id: "f1" }],
      nicheId: "niche-fit",
    });
    expect(formatsMock).toHaveBeenCalledWith("niche-fit");
  });

  it("a deal with no niche has no formats, and never lists the whole library", async () => {
    const res = await formatsGET(
      req("/api/inspiration/trending-formats", "campaignId=own-1"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ formats: [], nicheId: null });
    expect(formatsMock).not.toHaveBeenCalled();
  });

  it("without a deal the call is unchanged", async () => {
    await formatsGET(req("/api/inspiration/trending-formats", "nicheId=n1"));
    expect(formatsMock).toHaveBeenCalledWith("n1");
  });
});

describe("registry class stays true", () => {
  it.each(ROUTES.map((r) => r.name))(
    "%s never resolves an acting (View-as) user",
    (name) => {
      const src = readFileSync(
        join(process.cwd(), "app/api/inspiration", name, "route.ts"),
        "utf8",
      );
      expect(src).toContain("await requireInspirationUser()");
      expect(src).not.toContain("resolveActingUserId");
    },
  );
});
