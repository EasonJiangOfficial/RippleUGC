/**
 * Tests for POST /api/admin/escrow/[brandId]/debt/repay (U6 fast-follow,
 * H12 step 4) — calls lib/escrow/debt.ts's repayBrandDebt directly,
 * single-admin, NOT the proposal queue.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const debtFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => userFindUniqueMock(...args) },
    escrowBrandDebt: { findUnique: (...args: unknown[]) => debtFindUniqueMock(...args) },
  },
}));

const repayBrandDebtMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/debt", () => ({
  repayBrandDebt: (...args: unknown[]) => repayBrandDebtMock(...args),
}));

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => recordAlertMock(...args),
  }),
);

import { POST } from "@/app/api/admin/escrow/[brandId]/debt/repay/route";
import { InvalidLedgerEntryError, StaleEscrowVersionError } from "@/lib/escrow/errors";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1/debt/repay", {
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
  debtFindUniqueMock.mockResolvedValue({
    id: "debt_1",
    brandId: "brand_1",
    escrowAccountId: "acct_1",
    amountCents: 500,
    status: "OPEN",
  });
  repayBrandDebtMock.mockResolvedValue({
    debt: { id: "debt_1", amountCents: 0, status: "RESOLVED" },
    ledgerEntry: { id: "entry_1", amountCents: 500, balanceAfterCents: 500 },
    account: { id: "acct_1", lifetimeDepositedCents: 0, lifetimePaidOutCents: 0 },
  });
});

describe("POST .../debt/repay — validation gates", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(403);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });

  it("400s on a non-positive amountCents", async () => {
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 0 }), ctx);
    expect(res.status).toBe(400);
  });

  it("404s when the debt doesn't exist", async () => {
    debtFindUniqueMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ debtId: "nope", amountCents: 500 }), ctx);
    expect(res.status).toBe(404);
  });

  it("404s when the debt belongs to a DIFFERENT brand than the route's [brandId]", async () => {
    debtFindUniqueMock.mockResolvedValueOnce({
      id: "debt_1",
      brandId: "some_other_brand",
      escrowAccountId: "acct_1",
      amountCents: 500,
      status: "OPEN",
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(404);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });

  it("409s when the debt is already RESOLVED", async () => {
    debtFindUniqueMock.mockResolvedValueOnce({
      id: "debt_1",
      brandId: "brand_1",
      escrowAccountId: "acct_1",
      amountCents: 0,
      status: "RESOLVED",
    });
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(409);
    expect(repayBrandDebtMock).not.toHaveBeenCalled();
  });
});

describe("POST .../debt/repay — happy path", () => {
  it("calls repayBrandDebt with a fresh idempotency key + the acting admin, alerts, and returns the updated rows", async () => {
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(200);
    expect(repayBrandDebtMock).toHaveBeenCalledTimes(1);
    const call = repayBrandDebtMock.mock.calls[0][0] as {
      debtId: string;
      amountCents: number;
      idempotencyKey: string;
      createdById: string;
    };
    expect(call.debtId).toBe("debt_1");
    expect(call.amountCents).toBe(500);
    expect(call.createdById).toBe("admin_1");
    expect(call.idempotencyKey).toMatch(/^debt-repay:/);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as { debt: { status: string } };
    expect(body.debt.status).toBe("RESOLVED");
  });
});

describe("POST .../debt/repay — error mapping", () => {
  it("maps InvalidLedgerEntryError -> 400", async () => {
    repayBrandDebtMock.mockRejectedValueOnce(new InvalidLedgerEntryError("bad"));
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(400);
  });

  it("maps StaleEscrowVersionError -> 409", async () => {
    repayBrandDebtMock.mockRejectedValueOnce(new StaleEscrowVersionError("acct_1"));
    const res = await POST(makeReq({ debtId: "debt_1", amountCents: 500 }), ctx);
    expect(res.status).toBe(409);
  });
});
