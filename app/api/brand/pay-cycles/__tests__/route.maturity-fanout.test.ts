/**
 * Tests for the maturity-accrual fan-out in GET /api/brand/pay-cycles.
 *
 * PR #1031 (rolling maturity settlement) made a settlement stay
 * PENDING/PARTIAL for the WHOLE maturity window instead of terminalizing on
 * the first wave — so the set of "open" settlements a GET fans out over
 * grows with cycles-per-window instead of staying near-empty. The route
 * used to run `computeMaturitySettlementDelta` (itself a full
 * `computePayCycleEntryValues` — several DB round trips) inside an
 * UNBOUNDED `Promise.all` over every such settlement, on a user-facing GET.
 *
 * These tests observe the actual in-flight concurrency (not just output
 * parity, which would pass unchanged before AND after the fix) and confirm
 * fail-soft-per-row survives the change to a bounded worker pool.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    payCycle: { findMany: vi.fn() },
    payoutDispatch: { findMany: vi.fn(async () => []) },
    payment: { findMany: vi.fn() },
    payCycleMaturityPayment: { findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  ensureBrandPayCycles: vi.fn(async () => undefined),
  computeMaturitySettlementDelta: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/impersonation", async (original) => ({ ...await original<object>(), guardAdminImpersonation: vi.fn(async () => null) }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: vi.fn(async () => null),
}));
// Keep the rest of the service real; stub only the mint (so GET stays
// hermetic, matching route.test.ts) and computeMaturitySettlementDelta (so
// we can instrument/fail it per test without touching real DB queries).
vi.mock("@/lib/pay-cycle-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureBrandPayCycles: mocks.ensureBrandPayCycles,
  computeMaturitySettlementDelta: mocks.computeMaturitySettlementDelta,
}));

import { GET } from "@/app/api/brand/pay-cycles/route";
import { MATURITY_ACCRUAL_FANOUT_CONCURRENCY } from "@/lib/pay-cycle-maturity";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/pay-cycles", {
    method: "GET",
  });
}

function seedBrand(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
}

/** A CLOSED cycle carrying an open (PENDING/PARTIAL) maturity settlement —
 *  the exact shape the fan-out filters for. */
function cycleWithOpenSettlement(
  id: string,
  status: "PENDING" | "PARTIAL" = "PARTIAL",
) {
  return {
    id,
    campaignId: "camp-1",
    brandId: "brand-1",
    frequency: "MONTHLY",
    status: "CLOSED",
    totalAmount: 100,
    entries: [],
    periodStart: new Date("2026-06-01T00:00:00.000Z"),
    periodEnd: new Date("2026-06-15T00:00:00.000Z"),
    maturitySettlement: {
      id: `settle-${id}`,
      status,
      totalDeltaCents: 0,
      windowEndsAt: new Date("2026-06-30T00:00:00.000Z"),
    },
  };
}

describe("GET /api/brand/pay-cycles — maturity accrual fan-out concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    mocks.prisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
  });

  it("never runs more concurrent computeMaturitySettlementDelta calls than the cap, however many open settlements exist", async () => {
    seedBrand("brand-1");
    // A realistic "3 vs 300" stand-in: under rolling settlement, cycles stay
    // open for the whole maturity window, so this count grows with
    // cycles-per-window rather than staying near-empty.
    const N = 30;
    const cycles = Array.from({ length: N }, (_, i) =>
      cycleWithOpenSettlement(`c${i}`, i % 2 === 0 ? "PARTIAL" : "PENDING"),
    );
    mocks.prisma.payCycle.findMany.mockResolvedValue(cycles);

    let inFlight = 0;
    let maxInFlight = 0;
    mocks.computeMaturitySettlementDelta.mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Yield the microtask/macrotask queue so overlapping calls actually
      // interleave instead of resolving synchronously one after another.
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return { totalDeltaCents: 0, entries: [], owedByCreatorCents: {} };
    });

    const res = await GET(req());
    expect(res.status).toBe(200);

    // Every open settlement is still computed — nothing is silently dropped.
    expect(mocks.computeMaturitySettlementDelta).toHaveBeenCalledTimes(N);

    // The load-bearing assertion: THIS is what an output-parity-only test
    // would miss. Before the fix, maxInFlight === N (30) — an unbounded
    // Promise.all starts every call before any resolves. Compared against a
    // fixed sanity ceiling (independent of any particular cap tuning, and of
    // whether the cap constant is even exported yet) so the failure signal
    // pre-fix is a clean numeric one, not an import-shape artifact.
    const SANITY_CONCURRENCY_CEILING = 10;
    expect(maxInFlight).toBeLessThanOrEqual(SANITY_CONCURRENCY_CEILING);
    // And it's not accidentally fully serialized either (concurrency === 1
    // would also satisfy "<= ceiling" vacuously) — the common small-N case
    // must stay parallel, not get slower.
    expect(maxInFlight).toBeGreaterThan(1);
    // Tighter check tied to the real, exported cap — pins the exact value
    // rather than just "under some sanity number".
    expect(maxInFlight).toBeLessThanOrEqual(MATURITY_ACCRUAL_FANOUT_CONCURRENCY);
  });

  it("stays fully parallel (no concurrency cap bite) for a small, realistic count of open settlements", async () => {
    seedBrand("brand-1");
    const N = 3;
    const cycles = Array.from({ length: N }, (_, i) =>
      cycleWithOpenSettlement(`c${i}`),
    );
    mocks.prisma.payCycle.findMany.mockResolvedValue(cycles);

    let inFlight = 0;
    let maxInFlight = 0;
    mocks.computeMaturitySettlementDelta.mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return { totalDeltaCents: 0, entries: [], owedByCreatorCents: {} };
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    // All 3 run at once — the small case must not be serialized/slowed down.
    expect(maxInFlight).toBe(N);
  });

  it("fail-soft per row: one settlement's compute throwing still yields a complete response for the others", async () => {
    seedBrand("brand-1");
    const cycles = [
      cycleWithOpenSettlement("ok-1"),
      cycleWithOpenSettlement("bad"),
      cycleWithOpenSettlement("ok-2"),
    ];
    mocks.prisma.payCycle.findMany.mockResolvedValue(cycles);

    mocks.computeMaturitySettlementDelta.mockImplementation(
      async (payCycleId: string) => {
        if (payCycleId === "bad") throw new Error("compute hiccup");
        return {
          totalDeltaCents: 500,
          entries: [{ creatorId: "cr-1", deltaCents: 500 }],
          owedByCreatorCents: { "cr-1": 500 },
        };
      },
    );

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    // All three cycles are present — the throwing row did not blank the list.
    expect(body).toHaveLength(3);
    const byId = Object.fromEntries(
      body.map((c: { id: string }) => [c.id, c]),
    );
    expect(byId["ok-1"].maturityAccrual?.totalDeltaCents).toBe(500);
    expect(byId["ok-2"].maturityAccrual?.totalDeltaCents).toBe(500);
    // The failing row simply carries no maturityAccrual — exactly today's
    // fail-soft contract, unchanged by the concurrency fix.
    expect(byId["bad"].maturityAccrual).toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "[pay-cycles] maturity accrual compute failed for cycle bad",
      ),
      expect.any(Error),
    );
    consoleErrorSpy.mockRestore();
  });

  it("skips the fan-out entirely (and never calls the compute) when no cycle carries an open settlement", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "CLOSED",
        totalAmount: 0,
        entries: [],
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mocks.computeMaturitySettlementDelta).not.toHaveBeenCalled();
  });
});
