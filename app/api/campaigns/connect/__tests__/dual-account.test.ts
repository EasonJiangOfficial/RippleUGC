/**
 * POST /api/campaigns/connect — dual-account F2 capability matrix.
 *
 * The invite-code join gate must accept a dual-account creator (a BRAND owner /
 * community leader who flipped `isCreatorEnabled`) exactly like a classic
 * CREATOR, while still 403'ing a non-enabled BRAND and a dedicated VA. The gate
 * runs BEFORE the invite lookup, so a rejected caller can't even probe codes.
 *
 * joinBrandCampaign is mocked here to isolate the ROUTE's capability gate; the
 * shared helper's own gate is covered in lib/campaign/__tests__.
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

function connectReq(inviteCode = "ACME1234"): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/connect", {
    method: "POST",
    body: JSON.stringify({ inviteCode }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: "u-1", error: null });
  campaignFindUniqueMock.mockResolvedValue({
    id: "brand-camp-1",
    name: "Acme UGC Program",
    brandId: "brand-1",
    brand: { id: "brand-1", brandName: "Acme" },
  });
  userUpdateManyMock.mockResolvedValue({ count: 1 });
  joinBrandCampaignMock.mockResolvedValue({
    ok: true,
    status: "created",
    campaign: { id: "new-1", name: "Acme UGC Program", paymentPerVideo: 50, cpmRate: null },
  });
});

describe("POST /api/campaigns/connect — capability matrix (F2)", () => {
  it("a classic CREATOR joins (control, unchanged)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
    const res = await POST(connectReq());
    expect(res.status).toBe(201);
    expect(joinBrandCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("an ENABLED brand owner (dual-account) joins", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const res = await POST(connectReq());
    expect(res.status).toBe(201);
    expect(joinBrandCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("a NON-enabled brand owner is 403'd BEFORE the invite lookup", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    const res = await POST(connectReq());
    const json = await res.json();
    expect(res.status).toBe(403);
    expect(json.error).toMatch(/creator accounts/i);
    // Anti-enumeration: it never even looked the invite code up.
    expect(campaignFindUniqueMock).not.toHaveBeenCalled();
    expect(joinBrandCampaignMock).not.toHaveBeenCalled();
  });

  it("a dedicated VA account is 403'd (gains nothing)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "VA", isCreatorEnabled: true });
    const res = await POST(connectReq());
    expect(res.status).toBe(403);
    expect(campaignFindUniqueMock).not.toHaveBeenCalled();
    expect(joinBrandCampaignMock).not.toHaveBeenCalled();
  });
});
