/**
 * Tests for GET /api/brand/escrow (balance summary) — the gap U5's lane
 * found (feat/escrow-balance-ui builds against this contract but no unit
 * had built it). Shape matches components/brand/EscrowTypes.ts's
 * `EscrowSummary` + app/brand/balance/__tests__/page.test.tsx's SUMMARY
 * fixture on that branch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payCycle: { findMany: vi.fn() },
  systemAlert: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockGetEscrowAccountByBrandId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/account", () => ({
  getEscrowAccountByBrandId: (...args: unknown[]) => mockGetEscrowAccountByBrandId(...args),
}));

const mockDerivePending = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/deposits", () => ({
  deriveEscrowPendingCentsFromDeposits: (...args: unknown[]) => mockDerivePending(...args),
}));

import { GET } from "@/app/api/brand/escrow/route";

function req() {
  return new NextRequest("http://localhost/api/brand/escrow");
}

beforeEach(() => {
  mockRequireBrandSession.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockPrisma.payCycle.findMany.mockReset();
  mockPrisma.systemAlert.findFirst.mockReset();
  mockGetEscrowAccountByBrandId.mockReset();
  mockDerivePending.mockReset();

  mockRequireBrandSession.mockResolvedValue({ brandId: "brand_1", teamRole: "MANAGER", error: null });
  mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true });
  mockPrisma.payCycle.findMany.mockResolvedValue([]);
  mockDerivePending.mockResolvedValue(0);
});

describe("GET /api/brand/escrow", () => {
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

  it("404s when the brand is not escrow-enabled (matches the balance page's gate contract)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: false });
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(mockGetEscrowAccountByBrandId).not.toHaveBeenCalled();
  });

  it("404s when escrowEnabled brand record is missing entirely", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(404);
  });

  it("200s with an all-zero summary when escrow-enabled but no EscrowAccount exists yet (no lazy create)", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
      currency: "USD",
      status: "ACTIVE",
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
      heldCycles: [],
    });
    expect(mockDerivePending).not.toHaveBeenCalled();
  });

  it("200s with the tri-bucket summary, exactly matching the balance page test's SUMMARY fixture shape", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue({
      id: "acct_1",
      brandId: "brand_1",
      availableCents: 512340,
      pendingCents: 999, // stale cache — response must use the DERIVED value instead
      reservedCents: 180000,
      currency: "USD",
      status: "ACTIVE",
      // BigInt lifetime fields (U1 round-2) — must serialize as plain numbers.
      // BigInt() constructor, not literals: tsconfig targets ES2017 and
      // BigInt literals are TS2737 below ES2020 (repo-wide convention).
      lifetimeDepositedCents: BigInt(2500000),
      lifetimePaidOutCents: BigInt(1820000),
      outstandingDebtCents: 0,
    });
    mockDerivePending.mockResolvedValue(0);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    // Exactly the fields app/brand/balance/__tests__/page.test.tsx's SUMMARY
    // fixture on feat/escrow-balance-ui asserts against.
    expect(body).toMatchObject({
      availableCents: 512340,
      pendingCents: 0, // derived, not the stale 999 cache
      reservedCents: 180000,
      currency: "USD",
      status: "ACTIVE",
      lifetimeDepositedCents: 2500000,
      lifetimePaidOutCents: 1820000,
      heldCycles: [],
    });
    expect(typeof body.lifetimeDepositedCents).toBe("number");
    expect(typeof body.lifetimePaidOutCents).toBe("number");
    // Additive fields beyond EscrowTypes.ts (coordinator's gap-fill ask) —
    // present but never read by the current page, so can't break it.
    expect(body.escrowEnabled).toBe(true);
    expect(body.outstandingDebtCents).toBe(0);
    expect(mockDerivePending).toHaveBeenCalledWith("acct_1");
  });

  it("does not throw serializing a BigInt-bearing account row (regression: JSON.stringify cannot serialize BigInt)", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue({
      id: "acct_1",
      brandId: "brand_1",
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
      currency: "USD",
      status: "ACTIVE",
      lifetimeDepositedCents: BigInt(9007199254740),
      lifetimePaidOutCents: BigInt(0),
      outstandingDebtCents: 0,
    });
    await expect(GET(req())).resolves.toBeDefined();
  });

  it("includes HELD cycles with the shortfall read from the ESCROW_CYCLE_HELD alert context", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue(null);
    mockPrisma.payCycle.findMany.mockResolvedValue([
      { id: "cycle_1", periodEnd: new Date("2026-07-20T00:00:00.000Z"), campaign: { name: "Summer Launch" } },
    ]);
    mockPrisma.systemAlert.findFirst.mockResolvedValue({
      context: { shortfallCents: 158000, owedCents: 500000, availableCents: 342000 },
    });

    const res = await GET(req());
    const body = await res.json();
    expect(body.heldCycles).toEqual([
      {
        payCycleId: "cycle_1",
        campaignName: "Summer Launch",
        shortfallCents: 158000,
        periodEnd: "2026-07-20T00:00:00.000Z",
      },
    ]);
  });

  it("defaults shortfallCents to 0 when no matching alert exists (defensive fallback)", async () => {
    mockGetEscrowAccountByBrandId.mockResolvedValue(null);
    mockPrisma.payCycle.findMany.mockResolvedValue([
      { id: "cycle_2", periodEnd: new Date("2026-07-21T00:00:00.000Z"), campaign: { name: "No Alert Cycle" } },
    ]);
    mockPrisma.systemAlert.findFirst.mockResolvedValue(null);

    const res = await GET(req());
    const body = await res.json();
    expect(body.heldCycles[0].shortfallCents).toBe(0);
  });

  it("403/blocks a COMMUNITY org", async () => {
    // blockIfCommunityOrg reads prisma.user.findUnique({select:{orgType}}) —
    // same mocked call as the escrowEnabled check, so return both fields.
    mockPrisma.user.findUnique.mockResolvedValue({ escrowEnabled: true, orgType: "COMMUNITY" });
    const res = await GET(req());
    expect(res.status).toBe(403);
  });
});
