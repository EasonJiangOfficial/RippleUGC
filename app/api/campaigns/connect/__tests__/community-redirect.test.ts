/**
 * POST /api/campaigns/connect — `redirectTo` destination.
 *
 * A community-link creator must land on the community's own member view
 * (/community-view/{communityId}) after joining, not the generic campaign
 * detail — that's the surface the invite code actually pointed them at (see
 * app/community-view/[communityId]/page.tsx). A regular UGC-program brand
 * join is unaffected: it keeps the existing /campaigns/{id} destination.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const userFindUniqueMock = vi.fn();
const campaignFindUniqueMock = vi.fn();
const userUpdateManyMock = vi.fn();
const joinBrandCampaignMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/campaign/join-campaign", () => ({
  joinBrandCampaign: (...a: unknown[]) => joinBrandCampaignMock(...a),
}));

vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (a: unknown) => userFindUniqueMock(a),
      updateMany: (a: unknown) => userUpdateManyMock(a),
    },
    campaign: {
      findUnique: (a: unknown) => campaignFindUniqueMock(a),
    },
  },
}));

import { POST } from "../route";

function connectReq(inviteCode = "CODE123"): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/connect", {
    method: "POST",
    body: JSON.stringify({ inviteCode }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u-1", error: null });
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
  userUpdateManyMock.mockResolvedValue({ count: 1 });
  joinBrandCampaignMock.mockResolvedValue({
    ok: true,
    status: "created",
    campaign: { id: "new-1", name: "Program", paymentPerVideo: 50, cpmRate: null },
  });
});

describe("POST /api/campaigns/connect — redirectTo", () => {
  it("routes a COMMUNITY-org join straight to its member view", async () => {
    campaignFindUniqueMock.mockResolvedValue({
      id: "brand-camp-1",
      name: "Community Program",
      brandId: "community-1",
      brand: { id: "community-1", brandName: "Creator Collective", orgType: "COMMUNITY" },
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.redirectTo).toBe("/community-view/community-1");
  });

  it("routes a regular UGC-program brand join to the campaign detail (unchanged)", async () => {
    campaignFindUniqueMock.mockResolvedValue({
      id: "brand-camp-1",
      name: "Acme UGC Program",
      brandId: "brand-1",
      brand: { id: "brand-1", brandName: "Acme", orgType: null },
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.redirectTo).toBe("/campaigns/new-1");
  });
});
