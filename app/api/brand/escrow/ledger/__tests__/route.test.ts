/**
 * Tests for GET /api/brand/escrow/ledger?cursor= — paginated ledger history,
 * the second half of the U5 gap-fill (feat/escrow-balance-ui's
 * `EscrowLedgerPage`/`EscrowLedgerEntryRow` contract).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  escrowLedgerEntry: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockGetEscrowAccountByBrandId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/account", () => ({
  getEscrowAccountByBrandId: (...args: unknown[]) => mockGetEscrowAccountByBrandId(...args),
}));

import { GET } from "@/app/api/brand/escrow/ledger/route";

function req(qs = "") {
  return new NextRequest(`http://localhost/api/brand/escrow/ledger${qs}`);
}

function entry(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "led_1",
    type: "DEPOSIT",
    amountCents: 10000,
    balanceAfterCents: 10000,
    currency: "USD",
    memo: null,
    refType: "DEPOSIT",
    refId: "dep_1",
    createdAt: new Date("2026-07-20T00:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  mockRequireBrandSession.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockPrisma.escrowLedgerEntry.findMany.mockReset();
  mockGetEscrowAccountByBrandId.mockReset();

  mockRequireBrandSession.mockResolvedValue({ brandId: "brand_1", teamRole: "MANAGER", error: null });
  mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });
  mockGetEscrowAccountByBrandId.mockResolvedValue({ id: "acct_1" });
  mockPrisma.escrowLedgerEntry.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/escrow/ledger", () => {
  it("401s when unauthenticated", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("404s when the brand is not escrow-enabled", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(mockGetEscrowAccountByBrandId).not.toHaveBeenCalled();
  });

  it("200s with an empty page when no EscrowAccount exists yet", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ entries: [], nextCursor: null });
    expect(mockPrisma.escrowLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("returns entries newest-first, matching EscrowLedgerEntryRow's shape exactly", async () => {
    mockPrisma.escrowLedgerEntry.findMany.mockResolvedValue([
      entry({ id: "led_2", type: "DEPOSIT_FEE", amountCents: -80, balanceAfterCents: 9920 }),
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(body.entries).toEqual([
      {
        id: "led_2",
        type: "DEPOSIT_FEE",
        amountCents: -80,
        balanceAfterCents: 9920,
        currency: "USD",
        memo: null,
        refType: "DEPOSIT",
        refId: "dep_1",
        createdAt: "2026-07-20T00:00:00.000Z",
      },
    ]);
    expect(body.nextCursor).toBeNull();
    expect(mockPrisma.escrowLedgerEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { escrowAccountId: "acct_1" } }),
    );
  });

  it("paginates: returns a nextCursor when more rows exist beyond the page size", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => entry({ id: `led_${i}` }));
    mockPrisma.escrowLedgerEntry.findMany.mockResolvedValue(rows);

    const res = await GET(req());
    const body = await res.json();
    expect(body.entries).toHaveLength(50);
    expect(body.nextCursor).toBe("led_49");
  });

  it("passes the cursor query param through to the query", async () => {
    await GET(req("?cursor=led_10"));
    expect(mockPrisma.escrowLedgerEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: { id: "led_10" }, skip: 1 }),
    );
  });
});
