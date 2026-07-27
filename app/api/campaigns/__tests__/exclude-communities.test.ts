/**
 * GET /api/campaigns?excludeCommunities=1 — the creator campaigns-page data
 * source (components/campaigns/CampaignsPageContent.tsx) stops returning
 * COMMUNITY-org campaigns server-side (nav restructuring: communities are
 * reachable exclusively through the Sidebar's Communities section, never the
 * campaigns page). Every OTHER consumer of GET /api/campaigns (post planner,
 * finances, accounts, onboarding, etc.) omits the param and must keep
 * receiving community campaigns exactly as before — this is opt-in, not a
 * behavior change to the shared endpoint's default.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const campaignFindManyMock = vi.fn();
const resolveDisplayImageMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "user-1", error: null }),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(),
  incrementCampaignUsage: vi.fn(),
}));

vi.mock("@/lib/guards", () => ({
  requireNonEmptyString: vi.fn(),
}));

vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null | undefined) => resolveDisplayImageMock(v),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: (a: unknown) => campaignFindManyMock(a),
    },
  },
}));

import { GET } from "../route";

const USER_ID = "user-1";

function getReq(url: string): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

const ownCampaign = {
  id: "c-own",
  name: "My Own Campaign",
  color: "#2563eb",
  logo: null,
  paymentPerVideo: null,
  connectedAccounts: [],
  brand: null,
};

const communityCampaign = {
  id: "c-community",
  name: "Creator Catalyst",
  color: "#10b981",
  logo: null,
  paymentPerVideo: null,
  connectedAccounts: [],
  brand: { id: "community-org-1", brandName: "Creator Catalyst", brandLogo: null, brandColors: null, orgType: "COMMUNITY" },
};

const partneredBrandCampaign = {
  id: "c-brand",
  name: "Lift Off",
  color: "#8b5cf6",
  logo: null,
  paymentPerVideo: null,
  connectedAccounts: [],
  brand: { id: "brand-org-1", brandName: "Acme", brandLogo: null, brandColors: null, orgType: "BRAND" },
};

beforeEach(() => {
  vi.clearAllMocks();
  resolveActingUserIdMock.mockResolvedValue({ actingUserId: USER_ID, error: null });
  resolveDisplayImageMock.mockResolvedValue(null);
  campaignFindManyMock.mockResolvedValue([ownCampaign, communityCampaign, partneredBrandCampaign]);
});

describe("GET /api/campaigns — excludeCommunities opt-in filter", () => {
  it("excludes COMMUNITY-org campaigns when ?excludeCommunities=1 is passed", async () => {
    const res = await GET(getReq("http://localhost/api/campaigns?excludeCommunities=1"));
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).toContain("c-own");
    expect(ids).toContain("c-brand");
    expect(ids).not.toContain("c-community");
    expect(body).toHaveLength(2);
  });

  it("still returns COMMUNITY-org campaigns when the param is absent (every other consumer's default)", async () => {
    const res = await GET(getReq("http://localhost/api/campaigns"));
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).toContain("c-community");
    expect(body).toHaveLength(3);
  });

  it("composes excludeCommunities with archived=1 (the campaigns-page archive section)", async () => {
    const res = await GET(
      getReq("http://localhost/api/campaigns?archived=1&excludeCommunities=1"),
    );
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).not.toContain("c-community");
    // The archived query still asks the DB for archived rows.
    const findManyArg = campaignFindManyMock.mock.calls[0][0];
    expect(findManyArg.where.archivedAt).toEqual({ not: null });
  });
});
