
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() => vi.fn());
const mockBlockIfCommunityOrg = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, notificationId: "n1" })),
);
const mockPrisma = vi.hoisted(() => ({
  payment: { findUnique: vi.fn() },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockIfCommunityOrg(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { POST } from "../route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new NextRequest("http://localhost/api/brand/payments/pay-1/remind", { method: "POST" });

function livePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    status: "PENDING",
    creatorId: "cr-1",
    campaignId: "camp-1",
    creator: { id: "cr-1", name: "Ada" },
    brand: { name: "Acme" },
    ...overrides,
  };
}

describe("POST /api/brand/payments/[id]/remind", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.payment.findUnique.mockResolvedValue(livePayment());
  });

  it("sends a real notification with a stable dedupe key", async () => {
    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.deduped).toBe(false);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "cr-1",
        type: "PAYOUT_REMIND",
        dedupeKey: "payout-remind:pay-1",
      }),
    );
  });

  it("refuses when there is no creator", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(
      livePayment({ creatorId: null, creator: null }),
    );
    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(400);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("refuses when already paid", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(livePayment({ status: "SENT" }));
    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(409);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("double click is a no-op send (deduped)", async () => {
    mockCreateNotification.mockResolvedValueOnce({
      ok: true,
      notificationId: "n1",
      deduped: true,
    });
    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(200);
    expect((await res.json()).deduped).toBe(true);
  });
});
