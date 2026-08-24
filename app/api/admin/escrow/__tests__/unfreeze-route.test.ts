/**
 * Tests for POST /api/admin/escrow/[brandId]/unfreeze (U6 fast-follow, H12).
 * The key H12 behavior: outstanding brand debt ALWAYS routes to the
 * proposal queue instead of unfreezing directly.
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
const unfreezeEscrowAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/account", () => ({
  getEscrowAccountByBrandId: (...args: unknown[]) => getEscrowAccountByBrandIdMock(...args),
  unfreezeEscrowAccount: (...args: unknown[]) => unfreezeEscrowAccountMock(...args),
}));

const createUnfreezeProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/proposal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/proposal")>(
    "@/lib/escrow/proposal",
  );
  return {
    ...actual,
    createUnfreezeProposal: (...args: unknown[]) => createUnfreezeProposalMock(...args),
  };
});

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => recordAlertMock(...args),
  }),
);

import { POST } from "@/app/api/admin/escrow/[brandId]/unfreeze/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1/unfreeze", {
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
    status: "FROZEN",
    outstandingDebtCents: 0,
    lifetimeDepositedCents: 0,
    lifetimePaidOutCents: 0,
  });
  unfreezeEscrowAccountMock.mockResolvedValue({
    id: "acct_1",
    status: "ACTIVE",
    lifetimeDepositedCents: 0,
    lifetimePaidOutCents: 0,
  });
  createUnfreezeProposalMock.mockResolvedValue({
    id: "prop_1",
    status: "PENDING",
    action: "UNFREEZE",
  });
});

describe("POST .../unfreeze — auth + validation gates", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq({ reason: "x" }), ctx);
    expect(res.status).toBe(403);
  });

  it("404s when no EscrowAccount exists yet", async () => {
    getEscrowAccountByBrandIdMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ reason: "x" }), ctx);
    expect(res.status).toBe(404);
  });

  it("400s on a missing reason", async () => {
    const res = await POST(makeReq({}), ctx);
    expect(res.status).toBe(400);
  });
});

describe("POST .../unfreeze — zero outstanding debt: direct, immediate (200)", () => {
  it("unfreezes directly and alerts", async () => {
    const res = await POST(makeReq({ reason: "resolved" }), ctx);
    expect(res.status).toBe(200);
    expect(unfreezeEscrowAccountMock).toHaveBeenCalledWith({
      escrowAccountId: "acct_1",
      reason: "resolved",
      createdById: "admin_1",
    });
    expect(createUnfreezeProposalMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as { account: { status: string }; routedToProposal: boolean };
    expect(body.account.status).toBe("ACTIVE");
    expect(body.routedToProposal).toBe(false);
  });
});

describe("POST .../unfreeze — outstanding debt: ALWAYS routes to a proposal (202), never unfreezes directly", () => {
  it("creates an UNFREEZE proposal instead of calling unfreezeEscrowAccount", async () => {
    getEscrowAccountByBrandIdMock.mockResolvedValueOnce({
      id: "acct_1",
      status: "FROZEN",
      outstandingDebtCents: 1,
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
    });
    const res = await POST(makeReq({ reason: "debt still pending" }), ctx);
    expect(res.status).toBe(202);
    expect(unfreezeEscrowAccountMock).not.toHaveBeenCalled();
    expect(createUnfreezeProposalMock).toHaveBeenCalledWith({
      brandId: "brand_1",
      reason: "debt still pending",
      proposedByUserId: "admin_1",
    });
    const body = (await res.json()) as { routedToProposal: boolean };
    expect(body.routedToProposal).toBe(true);
  });
});
