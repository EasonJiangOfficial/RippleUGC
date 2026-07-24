/**
 * Tests for GET/PATCH /api/admin/escrow/[brandId] (U6):
 *   - GET: per-brand drill-in (account + paginated ledger)
 *   - PATCH: the escrowEnabled rollout-flag toggle (spec §6/D3)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const userUpdateMock = vi.hoisted(() => vi.fn());
const accountFindUniqueMock = vi.hoisted(() => vi.fn());
const ledgerFindManyMock = vi.hoisted(() => vi.fn());
const ledgerCountMock = vi.hoisted(() => vi.fn());
const proposalFindManyMock = vi.hoisted(() => vi.fn());
const debtFindManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => userFindUniqueMock(...args),
      findMany: (...args: unknown[]) => userFindManyMock(...args),
      update: (...args: unknown[]) => userUpdateMock(...args),
    },
    escrowAccount: {
      findUnique: (...args: unknown[]) => accountFindUniqueMock(...args),
    },
    escrowLedgerEntry: {
      findMany: (...args: unknown[]) => ledgerFindManyMock(...args),
      count: (...args: unknown[]) => ledgerCountMock(...args),
    },
    escrowAdjustmentProposal: {
      findMany: (...args: unknown[]) => proposalFindManyMock(...args),
    },
    escrowBrandDebt: {
      findMany: (...args: unknown[]) => debtFindManyMock(...args),
    },
  },
}));

import { GET, PATCH } from "@/app/api/admin/escrow/[brandId]/route";

function makeGetReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/admin/escrow/brand_1${query}`, {
    method: "GET",
  });
}
function makePatchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ brandId: "brand_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  userFindUniqueMock.mockResolvedValue({
    id: "brand_1",
    email: "b@x.com",
    brandName: "Brand X",
    role: "BRAND",
    escrowEnabled: false,
    createdAt: new Date(),
  });
  accountFindUniqueMock.mockResolvedValue(null);
  ledgerFindManyMock.mockResolvedValue([]);
  ledgerCountMock.mockResolvedValue(0);
  proposalFindManyMock.mockResolvedValue([]);
  debtFindManyMock.mockResolvedValue([]);
  userFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/escrow/[brandId] — auth gate", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(403);
    expect(userFindUniqueMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/escrow/[brandId] — not found", () => {
  it("404s when the brand doesn't exist", async () => {
    userFindUniqueMock.mockResolvedValueOnce(null);
    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(404);
  });

  it("404s when the id belongs to a non-BRAND user", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      id: "brand_1",
      role: "CREATOR",
      email: "c@x.com",
      brandName: null,
      escrowEnabled: false,
      createdAt: new Date(),
    });
    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(404);
  });
});

describe("GET /api/admin/escrow/[brandId] — no account yet", () => {
  it("returns account: null and an empty ledger without querying escrowLedgerEntry", async () => {
    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { account: unknown; ledger: { rows: unknown[]; total: number } };
    expect(body.account).toBeNull();
    expect(body.ledger.rows).toEqual([]);
    expect(body.ledger.total).toBe(0);
    expect(ledgerFindManyMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/escrow/[brandId] — pagination", () => {
  it("passes limit/offset through to the ledger query, capped at 200", async () => {
    accountFindUniqueMock.mockResolvedValueOnce({ id: "acct_1", brandId: "brand_1" });
    const res = await GET(makeGetReq("?limit=999&offset=10"), ctx);
    expect(res.status).toBe(200); // proves the H12 proposals/debts queries didn't blow up the route
    const args = ledgerFindManyMock.mock.calls[0][0] as { take: number; skip: number };
    expect(args.take).toBe(200);
    expect(args.skip).toBe(10);
  });

  it("defaults to limit 50, offset 0", async () => {
    accountFindUniqueMock.mockResolvedValueOnce({ id: "acct_1", brandId: "brand_1" });
    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(200);
    const args = ledgerFindManyMock.mock.calls[0][0] as { take: number; skip: number };
    expect(args.take).toBe(50);
    expect(args.skip).toBe(0);
  });
});

// U6 fast-follow (H12) — the drill-in's own view of this brand's proposals /
// outstanding debt, plus BigInt lifetime-field serialization.
describe("GET /api/admin/escrow/[brandId] — proposals + debts + BigInt serialization (H12)", () => {
  it("returns this brand's PENDING proposals with proposer names, and OPEN debts, when an account exists", async () => {
    accountFindUniqueMock.mockResolvedValueOnce({
      id: "acct_1",
      brandId: "brand_1",
      lifetimeDepositedCents: BigInt(1_000),
      lifetimePaidOutCents: BigInt(200),
      outstandingDebtCents: 300,
      status: "ACTIVE",
    });
    proposalFindManyMock.mockResolvedValueOnce([
      {
        id: "prop_1",
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        action: "ADJUSTMENT",
        amountCents: 1_000_000,
        reason: "big true-up",
        proposedByUserId: "admin_1",
        approvedByUserId: null,
        status: "PENDING",
        createdAt: new Date(),
        resolvedAt: null,
      },
    ]);
    userFindManyMock.mockResolvedValueOnce([
      { id: "admin_1", brandName: null, email: "admin1@x.com" },
    ]);
    debtFindManyMock.mockResolvedValueOnce([
      {
        id: "debt_1",
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        amountCents: 300,
        repaidCents: 0,
        status: "OPEN",
        reason: "clawback",
        createdAt: new Date(),
        resolvedAt: null,
      },
    ]);

    const res = await GET(makeGetReq(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      account: { lifetimeDepositedCents: number; lifetimePaidOutCents: number };
      proposals: { id: string; proposedByName: string; expired: boolean }[];
      openDebts: { id: string; amountCents: number }[];
    };
    expect(body.account.lifetimeDepositedCents).toBe(1_000);
    expect(body.account.lifetimePaidOutCents).toBe(200);
    expect(body.proposals).toHaveLength(1);
    expect(body.proposals[0].proposedByName).toBe("admin1@x.com");
    expect(body.proposals[0].expired).toBe(false);
    expect(body.openDebts).toHaveLength(1);
    expect(body.openDebts[0].amountCents).toBe(300);
  });

  it("does not query proposals/debts when no account exists yet", async () => {
    await GET(makeGetReq(), ctx);
    expect(proposalFindManyMock).not.toHaveBeenCalled();
    expect(debtFindManyMock).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/escrow/[brandId] — flag toggle", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await PATCH(makePatchReq({ escrowEnabled: true }), ctx);
    expect(res.status).toBe(403);
    expect(userUpdateMock).not.toHaveBeenCalled();
  });

  it("400s on a missing/invalid escrowEnabled field", async () => {
    const res = await PATCH(makePatchReq({ escrowEnabled: "yes" }), ctx);
    expect(res.status).toBe(400);
    expect(userUpdateMock).not.toHaveBeenCalled();
  });

  it("404s when the brand doesn't exist", async () => {
    userFindUniqueMock.mockResolvedValueOnce(null);
    const res = await PATCH(makePatchReq({ escrowEnabled: true }), ctx);
    expect(res.status).toBe(404);
    expect(userUpdateMock).not.toHaveBeenCalled();
  });

  it("flips escrowEnabled true → writes { escrowEnabled: true } and nothing else (no balance touched)", async () => {
    userUpdateMock.mockResolvedValueOnce({ id: "brand_1", escrowEnabled: true });
    const res = await PATCH(makePatchReq({ escrowEnabled: true }), ctx);
    expect(res.status).toBe(200);
    expect(userUpdateMock).toHaveBeenCalledWith({
      where: { id: "brand_1" },
      data: { escrowEnabled: true },
      select: { id: true, escrowEnabled: true },
    });
    const body = (await res.json()) as { escrowEnabled: boolean };
    expect(body.escrowEnabled).toBe(true);
  });

  it("flips escrowEnabled back to false", async () => {
    userUpdateMock.mockResolvedValueOnce({ id: "brand_1", escrowEnabled: false });
    const res = await PATCH(makePatchReq({ escrowEnabled: false }), ctx);
    expect(res.status).toBe(200);
    expect(userUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: { escrowEnabled: false } }),
    );
  });
});
