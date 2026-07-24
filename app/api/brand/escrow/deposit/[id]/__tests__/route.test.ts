/**
 * Tests for GET /api/brand/escrow/deposit/[id] — poll deposit status.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockGetEscrowDepositForBrand = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/deposits", () => ({
  getEscrowDepositForBrand: (...args: unknown[]) => mockGetEscrowDepositForBrand(...args),
}));

import { GET } from "@/app/api/brand/escrow/deposit/[id]/route";

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  mockRequireBrandSession.mockReset();
  mockGetEscrowDepositForBrand.mockReset();
  mockRequireBrandSession.mockResolvedValue({
    brandId: "brand_1",
    teamRole: "MANAGER",
    error: null,
  });
});

describe("GET /api/brand/escrow/deposit/[id]", () => {
  it("401s when unauthenticated", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(new NextRequest("http://localhost/x"), params("dep_1"));
    expect(res.status).toBe(401);
  });

  it("404s when the deposit does not exist or belongs to another brand", async () => {
    mockGetEscrowDepositForBrand.mockResolvedValue(null);
    const res = await GET(new NextRequest("http://localhost/x"), params("dep_1"));
    expect(res.status).toBe(404);
    expect(mockGetEscrowDepositForBrand).toHaveBeenCalledWith("dep_1", "brand_1");
  });

  it("200s with the serialized deposit", async () => {
    mockGetEscrowDepositForBrand.mockResolvedValue({
      id: "dep_1",
      status: "PENDING_SETTLEMENT",
      method: "ACH_DEBIT",
      grossCents: 10_000,
      feeCents: 80,
      netCreditedCents: 9_920,
    });
    const res = await GET(new NextRequest("http://localhost/x"), params("dep_1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deposit).toMatchObject({ id: "dep_1", status: "PENDING_SETTLEMENT" });
  });
});
