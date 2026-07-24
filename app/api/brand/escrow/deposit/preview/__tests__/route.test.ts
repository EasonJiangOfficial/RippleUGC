/**
 * Tests for POST /api/brand/escrow/deposit/preview — read-only fee preview.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

import { POST } from "@/app/api/brand/escrow/deposit/preview/route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/brand/escrow/deposit/preview", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockRequireBrandSession.mockReset();
  mockRequireBrandSession.mockResolvedValue({
    brandId: "brand_1",
    teamRole: "MANAGER",
    error: null,
  });
});

describe("POST /api/brand/escrow/deposit/preview", () => {
  it("401s when unauthenticated", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(req({ method: "CARD", amountCents: 10_000 }));
    expect(res.status).toBe(401);
  });

  it("returns the correct fee breakdown for ACH", async () => {
    const res = await POST(req({ method: "ACH_DEBIT", amountCents: 10_000 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      method: "ACH_DEBIT",
      grossCents: 10_000,
      feeCents: 80,
      netCreditedCents: 9_920,
    });
  });

  it("returns the correct fee breakdown for CARD", async () => {
    const res = await POST(req({ method: "CARD", amountCents: 10_000 }));
    const body = await res.json();
    expect(body).toMatchObject({ method: "CARD", grossCents: 10_000, feeCents: 320 });
  });

  it("400s on an invalid method", async () => {
    const res = await POST(req({ method: "BITCOIN", amountCents: 10_000 }));
    expect(res.status).toBe(400);
  });

  it("400s on a non-positive amount", async () => {
    const res = await POST(req({ method: "CARD", amountCents: -5 }));
    expect(res.status).toBe(400);
  });

  it("400s on invalid JSON", async () => {
    const badReq = new NextRequest("http://localhost/api/brand/escrow/deposit/preview", {
      method: "POST",
      body: "not json",
    });
    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });
});
