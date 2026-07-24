/**
 * Tests for GET /api/admin/escrow — the all-brands overview (U6).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindManyMock = vi.hoisted(() => vi.fn());
const ledgerFindManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: (...args: unknown[]) => userFindManyMock(...args),
    },
    escrowLedgerEntry: {
      findMany: (...args: unknown[]) => ledgerFindManyMock(...args),
    },
  },
}));

import { GET } from "@/app/api/admin/escrow/route";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow", { method: "GET" });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  userFindManyMock.mockResolvedValue([]);
  ledgerFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/escrow — auth gate", () => {
  it("returns 401/403 (delegates to requireAdmin) when not an admin", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });
    const res = await GET(makeReq());
    expect(res.status).toBe(403);
    expect(userFindManyMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/escrow — brand query shape", () => {
  it("filters to role BRAND and excludes COMMUNITY orgType", async () => {
    await GET(makeReq());
    expect(userFindManyMock).toHaveBeenCalledTimes(1);
    const args = userFindManyMock.mock.calls[0][0] as {
      where: { role?: unknown; orgType?: unknown };
    };
    expect(args.where.role).toBe("BRAND");
    expect(args.where.orgType).toEqual({ not: "COMMUNITY" });
  });

  it("selects escrowEnabled + the nested escrowAccount tri-bucket fields", async () => {
    await GET(makeReq());
    const args = userFindManyMock.mock.calls[0][0] as {
      select: { escrowEnabled?: unknown; escrowAccount?: { select?: Record<string, unknown> } };
    };
    expect(args.select.escrowEnabled).toBe(true);
    expect(args.select.escrowAccount?.select?.availableCents).toBe(true);
    expect(args.select.escrowAccount?.select?.pendingCents).toBe(true);
    expect(args.select.escrowAccount?.select?.reservedCents).toBe(true);
    expect(args.select.escrowAccount?.select?.status).toBe(true);
  });
});

describe("GET /api/admin/escrow — response envelope", () => {
  it("returns { brands, recentActivity, heldCycles: [] }", async () => {
    userFindManyMock.mockResolvedValueOnce([
      {
        id: "b1",
        email: "b1@x.com",
        brandName: "Brand One",
        escrowEnabled: true,
        createdAt: new Date(),
        escrowAccount: {
          id: "acct_1",
          currency: "USD",
          availableCents: 500,
          pendingCents: 0,
          reservedCents: 0,
          lifetimeDepositedCents: 500,
          lifetimePaidOutCents: 0,
          status: "ACTIVE",
          updatedAt: new Date(),
        },
      },
    ]);
    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      brands: unknown[];
      recentActivity: unknown[];
      heldCycles: unknown[];
    };
    expect(body.brands).toHaveLength(1);
    expect(body.heldCycles).toEqual([]);
    expect(Array.isArray(body.recentActivity)).toBe(true);
  });

  it("falls back to email when brandName is null", async () => {
    userFindManyMock.mockResolvedValueOnce([
      {
        id: "b2",
        email: "noname@x.com",
        brandName: null,
        escrowEnabled: false,
        createdAt: new Date(),
        escrowAccount: null,
      },
    ]);
    const res = await GET(makeReq());
    const body = (await res.json()) as { brands: { brandName: string; account: unknown }[] };
    expect(body.brands[0].brandName).toBe("noname@x.com");
    expect(body.brands[0].account).toBeNull();
  });
});
