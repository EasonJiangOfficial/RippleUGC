/**
 * GET /api/campaigns/[id]/inspiration/niche-videos — the picker's Niche tab.
 *
 * What is pinned here:
 *   * the niche is resolved SERVER-side from the campaign
 *     (`resolveCampaignNicheId`) and never taken from the query string, so a
 *     caller cannot scope the listing to a niche it made up;
 *   * "this campaign has no niche" is a 200 with `niche: null`, NOT an error —
 *     the picker renders an honest sentence off it;
 *   * the Pro gate and the ownership / impersonation guards run BEFORE any of
 *     it (these are catalogue rows, the same corpus /api/inspiration/videos
 *     gates behind Pro).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const requireSoftwareFeatureUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: (...a: unknown[]) => requireSoftwareFeatureUser(...a),
}));

const resolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...a: unknown[]) => resolveActingUserId(...a),
}));

const sessionControlsCampaign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/session-scope", () => ({
  sessionControlsCampaign: (...a: unknown[]) => sessionControlsCampaign(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  niche: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const resolveCampaignNicheId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: (...a: unknown[]) => resolveCampaignNicheId(...a),
}));

const listNicheInspirationVideos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/videos-list", () => ({
  listNicheInspirationVideos: (...a: unknown[]) =>
    listNicheInspirationVideos(...a),
}));

import { GET } from "@/app/api/campaigns/[id]/inspiration/niche-videos/route";

const CAMPAIGN_ID = "camp-1";
const CAMPAIGN_ROW = {
  id: CAMPAIGN_ID,
  brandId: "brand-1",
  userId: "u1",
  masterCampaignId: null,
};

function params(id = CAMPAIGN_ID) {
  return { params: Promise.resolve({ id }) };
}

function req(qs = "") {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/inspiration/niche-videos${qs}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSoftwareFeatureUser.mockResolvedValue({ userId: "u1", error: null });
  resolveActingUserId.mockResolvedValue({
    actingUserId: "u1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  sessionControlsCampaign.mockResolvedValue(true);
  mockPrisma.campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW);
  mockPrisma.niche.findUnique.mockResolvedValue({
    id: "niche-1",
    name: "Fitness & wellness",
  });
  resolveCampaignNicheId.mockResolvedValue("niche-1");
  listNicheInspirationVideos.mockResolvedValue({
    items: [{ id: "v1" }],
    nextCursor: "cur-2",
  });
});

describe("GET niche-videos — happy path", () => {
  it("resolves the niche from the CAMPAIGN and returns it with the page", async () => {
    const res = await GET(req("?limit=24"), params());
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      niche: { id: "niche-1", name: "Fitness & wellness" },
      items: [{ id: "v1" }],
      nextCursor: "cur-2",
    });

    // The niche came from the campaign, not from the request.
    expect(resolveCampaignNicheId).toHaveBeenCalledWith(CAMPAIGN_ID);
    expect(listNicheInspirationVideos).toHaveBeenCalledWith({
      nicheId: "niche-1",
      cursor: null,
      limit: 24,
    });
  });

  it("ignores a caller-supplied nicheId — the campaign's niche always wins", async () => {
    await GET(req("?nicheId=niche-someone-elses"), params());
    expect(listNicheInspirationVideos).toHaveBeenCalledWith(
      expect.objectContaining({ nicheId: "niche-1" }),
    );
  });

  it("forwards the opaque cursor", async () => {
    await GET(req("?cursor=abc123"), params());
    expect(listNicheInspirationVideos).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: "abc123" }),
    );
  });
});

describe("GET niche-videos — a campaign with no niche is a 200, not an error", () => {
  it("answers { niche: null, items: [] } when the campaign has no niche", async () => {
    resolveCampaignNicheId.mockResolvedValue(null);

    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      niche: null,
      items: [],
      nextCursor: null,
    });
    // No listing query is issued for a niche that doesn't exist.
    expect(listNicheInspirationVideos).not.toHaveBeenCalled();
  });

  it("answers the same way when the niche id dangles (row deleted)", async () => {
    mockPrisma.niche.findUnique.mockResolvedValue(null);

    const res = await GET(req(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      niche: null,
      items: [],
      nextCursor: null,
    });
    expect(listNicheInspirationVideos).not.toHaveBeenCalled();
  });
});

describe("GET niche-videos — gates", () => {
  it("returns the plan error and reads nothing when the user is not Pro", async () => {
    requireSoftwareFeatureUser.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro required" }, { status: 403 }),
    });

    const res = await GET(req(), params());
    expect(res.status).toBe(403);
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
    expect(resolveCampaignNicheId).not.toHaveBeenCalled();
  });

  it("404s a campaign the acting user does not own", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);

    const res = await GET(req(), params());
    expect(res.status).toBe(404);
    expect(resolveCampaignNicheId).not.toHaveBeenCalled();
  });

  it("404s an out-of-tenant campaign while impersonating", async () => {
    resolveActingUserId.mockResolvedValue({
      actingUserId: "member-9",
      scopeOrgId: "org-a",
      impersonating: true,
      error: null,
    });
    sessionControlsCampaign.mockResolvedValue(false);

    const res = await GET(req(), params());
    expect(res.status).toBe(404);
    expect(resolveCampaignNicheId).not.toHaveBeenCalled();
  });

  it("500s (not throws) when the listing blows up", async () => {
    listNicheInspirationVideos.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(req(), params());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/failed to load/i);

    spy.mockRestore();
  });
});
