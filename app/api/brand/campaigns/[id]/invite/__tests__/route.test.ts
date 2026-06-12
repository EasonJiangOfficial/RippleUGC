/**
 * Tests for POST /api/brand/campaigns/[id]/invite — team-aware brand auth.
 *
 * MUTATE endpoint, owner-or-manager (platform convention): a team MANAGER
 * may invite creators, with the campaign-ownership check keyed on the
 * RESOLVED brandId from requireBrandSession — never the caller's own userId
 * (a manager's id never matches Campaign.brandId, which used to 403 them).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { POST } from "@/app/api/brand/campaigns/[id]/invite/route";

function req(body: unknown): NextRequest {
  return new NextRequest(
    "http://localhost/api/brand/campaigns/camp-1/invite",
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

/** A non-BRAND-role caller holding a MANAGER seat on brand-1's team. */
function seedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "coach-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: "brand-1" });
});

describe("POST /api/brand/campaigns/[id]/invite", () => {
  it("the owner can invite", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await POST(req({ emails: ["a@x.com"] }), params("camp-1"));
    expect(res.status).toBe(200);
    expect((await res.json()).invited).toBe(1);
  });

  it("a team MANAGER can invite to the BRAND's campaign (ownership keys on brandId, not their userId)", async () => {
    seedManager();

    const res = await POST(
      req({ emails: ["a@x.com", "b@x.com"] }),
      params("camp-1"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).invited).toBe(2);
  });

  it("403s a campaign owned by ANOTHER brand (cross-brand isolation holds for managers)", async () => {
    seedManager();
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: "other-brand",
    });

    const res = await POST(req({ emails: ["a@x.com"] }), params("camp-x"));
    expect(res.status).toBe(403);
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await POST(req({ emails: ["a@x.com"] }), params("camp-1"));
    expect(res.status).toBe(403);
  });

  it("400s an empty email list", async () => {
    seedManager();
    const res = await POST(req({ emails: [] }), params("camp-1"));
    expect(res.status).toBe(400);
  });
});
