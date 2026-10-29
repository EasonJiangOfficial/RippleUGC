/**
 * GET /api/campaigns/[id]/inspiration for a live brand deal the viewer is NOT
 * in (the Inspiration page's deal filter lists every one; owner, 2026-10-29).
 *
 * Pinned: read-only, and only the deal's admin-curated popular creators (the
 * master's other links are its members' handles and manual adds). Another
 * creator's private deal, an invite-only or archived master, and any lookup
 * under View-as stay the same 404. The viewer's own deal is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  impersonationCookiePresent: vi.fn(),
  listCampaignInspirationSources: vi.fn(),
  ownDeal: null as null | Record<string, unknown>,
  requireInspirationUser: vi.fn(),
  prisma: { campaign: { findFirst: vi.fn() } },
}));

/** The live brand deals (lib/inspiration/brand-deals.ts runs for real). */
const LIVE: Record<string, unknown> = {
  "live-master": {
    id: "live-master",
    name: "Lift Off",
    userId: "admin-1",
    brandId: null,
    isMaster: true,
    brand: null,
  },
};

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
  impersonationCookiePresent: () => mocks.impersonationCookiePresent(),
}));
vi.mock("@/lib/community/session-scope", () => ({
  sessionControlsCampaign: vi.fn(async () => false),
}));
vi.mock("@/lib/plan", () => ({
  requireInspirationUser: () => mocks.requireInspirationUser(),
  requireSoftwareFeatureUser: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSources: (...a: unknown[]) =>
    mocks.listCampaignInspirationSources(...a),
  getCampaignInspirationSourceByLinkId: vi.fn(),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: vi.fn(async () => "niche-1"),
  stampInspirationCreatorNicheFromCampaign: vi.fn(),
}));

import { GET } from "@/app/api/campaigns/[id]/inspiration/route";

const ME = "creator-1";
const call = (id: string) =>
  GET(new NextRequest(`http://localhost/api/campaigns/${id}/inspiration`), {
    params: Promise.resolve({ id }),
  });

function asSelf() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: ME,
    sessionUserId: ME,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  asSelf();
  mocks.impersonationCookiePresent.mockResolvedValue(false);
  mocks.requireInspirationUser.mockResolvedValue({ userId: ME, error: null });
  mocks.listCampaignInspirationSources.mockResolvedValue([{ id: "src-1" }]);
  // Not the viewer's deal, unless a test sets one. The brand-deal lookup is
  // told apart by its predicate (`isJoinable`); invite-only, archived and
  // private ids are absent from LIVE, as the real query would leave them.
  mocks.ownDeal = null;
  mocks.prisma.campaign.findFirst.mockImplementation(
    async ({ where }: { where: { id: string; userId?: string; isJoinable?: boolean } }) =>
      where.isJoinable === true ? (LIVE[where.id] ?? null) : mocks.ownDeal,
  );
});

describe("GET inspiration — a live brand deal the viewer is not in", () => {
  it("is read-only and lists only the deal's popular creators", async () => {
    const res = await call("live-master");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sources: [{ id: "src-1" }],
      campaignNicheId: "niche-1",
      readOnly: true,
    });
    expect(mocks.listCampaignInspirationSources).toHaveBeenCalledWith(
      "live-master",
      { popularOnly: true },
    );
  });

  it("needs the inspiration plan, like Popular creators", async () => {
    mocks.requireInspirationUser.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await call("live-master");
    expect(res.status).toBe(403);
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });

  it.each([
    ["another creator's private deal", "their-deal"],
    ["an invite-only master", "invite-master"],
    ["an archived master", "archived-master"],
  ])("%s → 404, nothing listed", async (_label, id) => {
    const res = await call(id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });

  it("under View-as a brand deal the viewed creator is not in stays a 404", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: "member-M",
      sessionUserId: "leader-L",
      scopeOrgId: "org-A",
      impersonating: true,
      error: null,
    });
    const res = await call("live-master");
    expect(res.status).toBe(404);
    // Only the acting user's own lookup ran.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });
});

describe("GET inspiration — the viewer's own deal is unchanged", () => {
  it("lists every source, not read-only, and never asks the brand-deal lookup", async () => {
    mocks.ownDeal = {
      id: "own-1",
      brandId: null,
      userId: ME,
      masterCampaignId: null,
    };
    const res = await call("own-1");
    expect(await res.json()).toEqual({
      sources: [{ id: "src-1" }],
      campaignNicheId: "niche-1",
    });
    expect(mocks.listCampaignInspirationSources).toHaveBeenCalledWith("own-1");
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
    expect(mocks.requireInspirationUser).not.toHaveBeenCalled();
  });
});
