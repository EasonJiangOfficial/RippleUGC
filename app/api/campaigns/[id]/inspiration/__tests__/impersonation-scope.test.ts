/**
 * GET /api/campaigns/[id]/inspiration — impersonation cross-tenant scope
 * (VIEW-AS wave B / B2).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The findFirst is `where: { id, userId: M }`, so M's brand-B
 * campaign inspiration sources (tracked competitor accounts) would load. The
 * canonical guard admits iff owning org === scopeOrgId; 404 otherwise.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  impersonationCookiePresent: vi.fn(),
  listCampaignInspirationSources: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
  // Read-only "View as" cookie-presence signal (FIX 5 — this route now carries
  // the readOnly flag the tag routes used to). Default: no cookie present;
  // the `impersonating: true` cases below short-circuit before this is read.
  impersonationCookiePresent: () => mocks.impersonationCookiePresent(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSources: (id: string) => mocks.listCampaignInspirationSources(id),
  getCampaignInspirationSourceByLinkId: vi.fn(),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  resolveCampaignNicheId: vi.fn(async () => null),
  stampInspirationCreatorNicheFromCampaign: vi.fn(),
}));

import { GET } from "@/app/api/campaigns/[id]/inspiration/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/inspiration`);
}

function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: MEMBER,
    brandId,
    masterCampaignId,
  });
}

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.impersonationCookiePresent.mockResolvedValue(false);
  mocks.listCampaignInspirationSources.mockResolvedValue([
    { id: "src-1", username: "competitor", platform: "TIKTOK" },
  ]);
});

describe("GET /api/campaigns/[id]/inspiration — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — sources never listed", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Campaign not found" });
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: 200 + sources", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sources).toHaveLength(1);
  });

  it("404s a standalone-master replica whose master belongs to a FOREIGN org", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-B");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: ORG_B, userId: "owner-B" });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.listCampaignInspirationSources).not.toHaveBeenCalled();
  });

  it("404s a plain personal campaign (brandId null, no master)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("self-session is byte-identical: a brand-B campaign still loads", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});
