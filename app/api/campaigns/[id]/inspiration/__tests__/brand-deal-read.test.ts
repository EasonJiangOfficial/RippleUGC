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

/**
 * Every campaign the brand-deal lookup can see (lib/inspiration/brand-deals.ts
 * runs for real). `matches` honours each field of the Prisma half it is
 * given, so the 404 cases below fail if a guard leaves the predicate: the
 * invite-only row is otherwise a live master, the archived row is otherwise
 * live, and the private row is flagged joinable.
 */
type Row = {
  id: string;
  name: string;
  userId: string;
  brandId: string | null;
  isMaster: boolean;
  isJoinable: boolean;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  brand: null;
};
const base = { brandId: null, isMaster: true, isJoinable: true, archivedAt: null, masterCampaignId: null, brand: null };
const ROWS: Row[] = [
  { ...base, id: "live-master", name: "Lift Off", userId: "admin-1" },
  { ...base, id: "invite-master", name: "Invite", userId: "admin-1", isJoinable: false },
  { ...base, id: "archived-master", name: "Old", userId: "admin-1", archivedAt: new Date("2026-01-01") },
  { ...base, id: "their-deal", name: "Secret", userId: "creator-2", isMaster: false },
  { ...base, id: "their-replica", name: "Lift Off", userId: "creator-2", masterCampaignId: "live-master" },
];
type Where = {
  id?: string;
  isJoinable?: boolean;
  archivedAt?: null;
  masterCampaignId?: null;
  OR?: unknown;
};
const matches = (r: Row, w: Where) =>
  (w.id === undefined || r.id === w.id) &&
  (w.isJoinable !== true || r.isJoinable) &&
  (w.archivedAt !== null || r.archivedAt === null) &&
  (w.masterCampaignId !== null || r.masterCampaignId === null) &&
  (!w.OR || r.isMaster || r.brandId !== null);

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
  // told apart by carrying the predicate (`isJoinable` is in its where); it
  // filters ROWS by every field it names.
  mocks.ownDeal = null;
  mocks.prisma.campaign.findFirst.mockImplementation(
    async ({ where }: { where: Where & { userId?: string } }) =>
      "isJoinable" in where
        ? (ROWS.find((r) => matches(r, where)) ?? null)
        : mocks.ownDeal,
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

  it("needs the inspiration plan, and without it is the same 404 as any id (no probing)", async () => {
    mocks.requireInspirationUser.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const live = await call("live-master");
    const missing = await call("nope");
    expect(live.status).toBe(404);
    expect(await live.json()).toEqual(await missing.json());
    // The plan gate answered first: the brand-deal row was never looked up.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });

  it.each([
    ["another creator's private deal", "their-deal"],
    ["an invite-only master", "invite-master"],
    ["an archived master", "archived-master"],
    ["another creator's replica of a live deal", "their-replica"],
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
