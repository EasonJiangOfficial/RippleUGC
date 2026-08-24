/**
 * Tests for POST /api/admin/escrow/[brandId]/freeze (U6 fast-follow, H12).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => userFindUniqueMock(...args) },
  },
}));

const getEscrowAccountByBrandIdMock = vi.hoisted(() => vi.fn());
const freezeEscrowAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/account", () => ({
  getEscrowAccountByBrandId: (...args: unknown[]) => getEscrowAccountByBrandIdMock(...args),
  freezeEscrowAccount: (...args: unknown[]) => freezeEscrowAccountMock(...args),
}));

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => recordAlertMock(...args),
  }),
);

import { POST } from "@/app/api/admin/escrow/[brandId]/freeze/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1/freeze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ brandId: "brand_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  userFindUniqueMock.mockResolvedValue({ id: "brand_1", role: "BRAND" });
  getEscrowAccountByBrandIdMock.mockResolvedValue({
    id: "acct_1",
    status: "ACTIVE",
    lifetimeDepositedCents: 0,
    lifetimePaidOutCents: 0,
  });
  freezeEscrowAccountMock.mockResolvedValue({
    id: "acct_1",
    status: "FROZEN",
    lifetimeDepositedCents: 0,
    lifetimePaidOutCents: 0,
  });
});

describe("POST .../freeze — auth + validation gates", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq({ reason: "x" }), ctx);
    expect(res.status).toBe(403);
    expect(freezeEscrowAccountMock).not.toHaveBeenCalled();
  });

  it("404s when the brand doesn't exist", async () => {
    userFindUniqueMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ reason: "x" }), ctx);
    expect(res.status).toBe(404);
  });

  it("400s on a missing reason", async () => {
    const res = await POST(makeReq({}), ctx);
    expect(res.status).toBe(400);
    expect(freezeEscrowAccountMock).not.toHaveBeenCalled();
  });

  it("404s when no EscrowAccount exists yet for this brand", async () => {
    getEscrowAccountByBrandIdMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ reason: "x" }), ctx);
    expect(res.status).toBe(404);
    expect(freezeEscrowAccountMock).not.toHaveBeenCalled();
  });
});

describe("POST .../freeze — happy path", () => {
  it("freezes and returns the updated account, firing an alert", async () => {
    const res = await POST(makeReq({ reason: "suspected fraud" }), ctx);
    expect(res.status).toBe(200);
    expect(freezeEscrowAccountMock).toHaveBeenCalledWith({
      escrowAccountId: "acct_1",
      reason: "suspected fraud",
      createdById: "admin_1",
    });
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as { account: { status: string } };
    expect(body.account.status).toBe("FROZEN");
  });

  it("is idempotent — freezing an already-FROZEN account does not re-alert", async () => {
    getEscrowAccountByBrandIdMock.mockResolvedValueOnce({
      id: "acct_1",
      status: "FROZEN",
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
    });
    const res = await POST(makeReq({ reason: "still frozen" }), ctx);
    expect(res.status).toBe(200);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});
