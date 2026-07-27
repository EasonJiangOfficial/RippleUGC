/**
 * GET /api/campaigns/[id]/documents — impersonation cross-tenant scope
 * (VIEW-AS wave B / B1).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The findFirst is `where: { id, userId: M }`, so M's brand-B
 * campaign documents (SIGNED download URLs) would legitimately load. The canonical
 * guard admits the campaign iff its owning org === scopeOrgId; 404 otherwise.
 *
 * Non-impersonated self-access is byte-identical (gated on impersonating).
 * All Prisma mocked — proves FILTER logic, not live signed-URL issuance.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn() },
    campaignDocument: { findMany: vi.fn() },
  },
  createSignedDownloadUrl: vi.fn(),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (p: string) => mocks.createSignedDownloadUrl(p),
}));

import { GET } from "@/app/api/campaigns/[id]/documents/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/documents`);
}

function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
  mocks.prisma.campaign.findFirst.mockResolvedValue(
    brandId === null && masterCampaignId === null
      ? { id: CAMPAIGN_ID, userId: MEMBER, brandId: null, masterCampaignId: null }
      : { id: CAMPAIGN_ID, userId: MEMBER, brandId, masterCampaignId },
  );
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
  mocks.createSignedDownloadUrl.mockResolvedValue("https://signed/secret-doc");
  mocks.prisma.campaignDocument.findMany.mockResolvedValue([
    {
      id: "doc-1",
      filename: "brand-brief.pdf",
      mimeType: "application/pdf",
      sizeBytes: BigInt(1234),
      category: "BRIEF",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      storagePath: "campaigns/camp-1/brief.pdf",
    },
  ]);
});

describe("GET /api/campaigns/[id]/documents — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — no signed URL leaks", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Not found" });
    // The signed download URL is never issued for a denied campaign.
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: 200 + documents", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].downloadUrl).toBe("https://signed/secret-doc");
  });

  it("personal campaign (brandId null) is 404 — this route serves brand campaigns only", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("self-session (not impersonating) is byte-identical: a brand-B campaign still loads", async () => {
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
    const body = await res.json();
    expect(body).toHaveLength(1);
  });
});
