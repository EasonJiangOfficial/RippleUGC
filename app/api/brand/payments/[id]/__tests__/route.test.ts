/**
 * PATCH /api/brand/payments/[id] — focused on the Connect double-pay guard:
 * a Connect-managed payout (creator has a PayoutTransfer for the cycle) must
 * not be manually flipped to a paid/approve state via the legacy lane.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockBlockIfCommunityOrg = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payment: { findUnique: vi.fn(), update: vi.fn() },
  payoutTransfer: { findUnique: vi.fn() },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockIfCommunityOrg(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/money", () => ({ toNum: (v: unknown) => Number(v) }));

import { PATCH } from "@/app/api/brand/payments/[id]/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/payments/pay-1", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function updatedRow(status: string) {
  return {
    id: "pay-1",
    status,
    amount: 50,
    creator: { id: "creator-1", name: "Jane", email: "j@x.com" },
    campaign: { id: "c1", name: "Camp" },
  };
}

describe("PATCH /api/brand/payments/[id] — Connect guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "brand-1", error: null });
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.update.mockResolvedValue(updatedRow("SENT"));
  });

  it("marks a non-Connect payment SENT (happy path)", async () => {
    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
  });

  it("returns 409 and refuses a SENT flip when the creator's payout is Connect-managed", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "PENDING",
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Stripe Connect/i);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("still allows a FAILED (recovery) transition on a Connect-managed payment", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "SENT",
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "PENDING",
    });
    mockPrisma.payment.update.mockResolvedValue(updatedRow("FAILED"));

    const res = await PATCH(req({ status: "FAILED" }), ctx("pay-1"));

    // FAILED is not a paid/approve transition → guard does not fire.
    expect(res.status).toBe(200);
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    // Short-circuit: the transfer lookup is never reached for FAILED.
    expect(mockPrisma.payoutTransfer.findUnique).not.toHaveBeenCalled();
  });
});
