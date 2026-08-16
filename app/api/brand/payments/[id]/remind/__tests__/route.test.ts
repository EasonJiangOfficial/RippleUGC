/**
 * POST /api/brand/payments/[id]/remind
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandManager = vi.hoisted(() => vi.fn());
const mockRemind = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandManager: (...args: unknown[]) => mockRequireBrandManager(...args),
}));
vi.mock("@/lib/payout/remind-creator", () => ({
  remindCreatorToAddPayoutInfo: (...args: unknown[]) => mockRemind(...args),
}));

import { POST } from "../route";

function req(body: unknown = { kind: "PAYMENT" }) {
  return new NextRequest("http://localhost/api/brand/payments/pay-1/remind", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function ctx(id = "pay-1") {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandManager.mockResolvedValue({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  });
});

describe("POST /api/brand/payments/[id]/remind", () => {
  it("403 when the caller is not a brand manager", async () => {
    mockRequireBrandManager.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(req(), ctx());
    expect(res.status).toBe(403);
    expect(mockRemind).not.toHaveBeenCalled();
  });

  it("forwards NO_CREATOR as 409", async () => {
    mockRemind.mockResolvedValue({
      ok: false,
      status: 409,
      reason: "NO_CREATOR",
      message: "This payment has no creator to remind.",
    });
    const res = await POST(req(), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "This payment has no creator to remind.",
      reason: "NO_CREATOR",
    });
  });

  it("forwards ALREADY_PAID as 409", async () => {
    mockRemind.mockResolvedValue({
      ok: false,
      status: 409,
      reason: "ALREADY_PAID",
      message: "This payment is already paid.",
    });
    const res = await POST(req(), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("ALREADY_PAID");
  });

  it("double-click returns 200 with deduped:true", async () => {
    mockRemind.mockResolvedValue({ ok: true, deduped: true, notificationId: undefined });
    const res = await POST(req(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      deduped: true,
      notificationId: undefined,
    });
  });

  it("passes kind + payment id + brand id through", async () => {
    mockRemind.mockResolvedValue({ ok: true, deduped: false, notificationId: "n1" });
    await POST(req({ kind: "MATURITY_PAYMENT" }), ctx("mat-9"));
    expect(mockRemind).toHaveBeenCalledWith({
      brandId: "brand-1",
      paymentId: "mat-9",
      kind: "MATURITY_PAYMENT",
    });
  });
});
