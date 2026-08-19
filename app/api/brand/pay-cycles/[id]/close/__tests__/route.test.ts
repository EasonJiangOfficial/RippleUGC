/**
 * Tests for POST /api/brand/pay-cycles/[id]/close.
 *
 * Codex D5: closing a cycle with Stripe Connect ON prepares + enqueues a REAL
 * brand ACH debit (pay-cycle-service). An admin acting-as a brand must never
 * initiate that — this route gained `guardAdminImpersonation()`, mirroring the
 * creator-onboarding / funding-source guards.
 *
 * Fix-round H (F1/F2): the route no longer pre-asserts drift. It threads the
 * parsed confirm-modal echo into `closePayCycle(id, { expectation })`, which
 * HARD-BINDS the debit that fires to that echo INSIDE its boundary-locked tx and
 * throws PayCycleCloseError on drift (mapped here to 409). The drift-matrix LOGIC
 * is unit-tested in lib/__tests__/close-drift.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockIfCommunityOrg = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockClosePayCycle = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...args: unknown[]) => mockBlockIfCommunityOrg(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payCycle: {
      findUnique: (...args: unknown[]) => mockPayCycleFindUnique(...args),
    },
  },
}));

vi.mock("@/lib/pay-cycle-service", () => {
  class PayCycleCloseError extends Error {
    code: string;
    currentRoute: string;
    currentTotalDebitCents: number | null;
    constructor(
      code: string,
      currentRoute: string,
      currentTotalDebitCents: number | null,
    ) {
      super(`Pay cycle close blocked: ${code}`);
      this.name = "PayCycleCloseError";
      this.code = code;
      this.currentRoute = currentRoute;
      this.currentTotalDebitCents = currentTotalDebitCents;
    }
  }
  // Fix round 2 (MED-6): the route also maps the cutover guard's structured abort.
  class PayCycleCutoverError extends Error {
    code = "CUTOVER_DOUBLE_PAY_RISK" as const;
    collisions: Array<{
      platformPostId: string;
      scheduledPostId: string;
      oldCycleId: string;
    }>;
    constructor(
      collisions: Array<{
        platformPostId: string;
        scheduledPostId: string;
        oldCycleId: string;
      }>,
    ) {
      super("Pay cycle close blocked: cutover double-pay risk");
      this.name = "PayCycleCutoverError";
      this.collisions = collisions;
    }
  }
  return {
    closePayCycle: (...args: unknown[]) => mockClosePayCycle(...args),
    PayCycleCloseError,
    PayCycleCutoverError,
  };
});

import { POST } from "../route";
import {
  PayCycleCloseError,
  PayCycleCutoverError,
} from "@/lib/pay-cycle-service";

function bodyReq(body: unknown): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/brand/pay-cycles/cycle-1/close",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function req(): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/brand/pay-cycles/cycle-1/close",
    { method: "POST" },
  );
}

function params(id = "cycle-1") {
  return { params: Promise.resolve({ id }) };
}

describe("POST /api/brand/pay-cycles/[id]/close", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "brand-1", error: null });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "OPEN",
    });
    mockClosePayCycle.mockResolvedValue({
      id: "cycle-1",
      totalAmount: 100,
      entries: [{ id: "entry-1", basePay: 80, bonusPay: 20, totalPay: 100 }],
      // Phase D: closePayCycle now returns the truthful outbox flag.
      dispatchPending: false,
    });
  });

  it("closes an OPEN cycle owned by the caller and threads the (empty) echo", async () => {
    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    // The route ALWAYS threads an expectation object (parsed, possibly empty) so the
    // in-tx bind is enforced — never a bare closePayCycle(id) that skips the bind.
    expect(mockClosePayCycle).toHaveBeenCalledWith(
      "cycle-1",
      { expectation: {} },
    );
    expect(json.totalAmount).toBe(100);
    expect(json.entries[0]).toEqual(
      expect.objectContaining({ basePay: 80, bonusPay: 20, totalPay: 100 }),
    );
    // Phase D (spec 3.2 / §5 row 1 / G6): the truthful transactional-outbox contract.
    expect(json.closed).toBe(true);
    expect(json.dispatchPending).toBe(false);
  });

  it("Phase D: a committed close whose dispatch is still pending returns 200 { closed:true, dispatchPending:true } — NOT a 500", async () => {
    mockClosePayCycle.mockResolvedValue({
      id: "cycle-1",
      totalAmount: 100,
      entries: [],
      dispatchPending: true,
    });

    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.closed).toBe(true);
    expect(json.dispatchPending).toBe(true);
  });

  it("propagates the auth response when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(401);
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  // ─── Codex test 6 / D5: admin impersonation guard ───────────────────────

  it("Codex test 6: blocks admin act-as with the guard's 403 — ZERO db lookups and ZERO closePayCycle calls", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("impersonation");
    expect(mockBlockIfCommunityOrg).not.toHaveBeenCalled();
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("Codex test 6: a normal (non-impersonating) owner proceeds to close", async () => {
    mockGuardImpersonation.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(200);
    expect(mockGuardImpersonation).toHaveBeenCalledTimes(1);
    expect(mockClosePayCycle).toHaveBeenCalledWith(
      "cycle-1",
      { expectation: {} },
    );
  });

  // ─── existing authz / status guards (unchanged by D5) ───────────────────

  it("404s for an unknown cycle", async () => {
    mockPayCycleFindUnique.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(404);
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("403s for a foreign brand's cycle (no existence leak beyond the ownership check)", async () => {
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "other-brand",
      status: "OPEN",
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(403);
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("400s a non-OPEN cycle", async () => {
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "CLOSED",
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(400);
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  // Escrow epic (U3 round 2, M13/M20/L3): HELD is a valid close target on
  // equal footing with OPEN — a brand's deposit top-up followed by a retried
  // close is what un-holds a HELD cycle, and closePayCycle itself already
  // accepts HELD; this route must not 400 it away before ever calling in.
  it("accepts a HELD cycle (calls closePayCycle, does NOT 400)", async () => {
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "HELD",
    });
    mockClosePayCycle.mockResolvedValue({
      id: "pc-1",
      status: "CLOSED",
      dispatchPending: false,
      totalAmount: 0,
      entries: [],
    });

    const res = await POST(req(), params());

    expect(res.status).not.toBe(400);
    expect(mockClosePayCycle).toHaveBeenCalledTimes(1);
  });

  it("still 400s PAID (only OPEN/HELD are valid close targets)", async () => {
    mockPayCycleFindUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PAID",
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(400);
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("blocks COMMUNITY orgs from closing pay cycles", async () => {
    mockBlockIfCommunityOrg.mockResolvedValue(
      NextResponse.json({ error: "community orgs cannot close cycles" }, { status: 403 }),
    );

    const res = await POST(req(), params());

    expect(res.status).toBe(403);
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("returns a 500 with the error message when closePayCycle throws a plain error", async () => {
    mockClosePayCycle.mockRejectedValue(new Error("db exploded"));

    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.error).toBe("db exploded");
  });

  it("maps a PayCycleCutoverError to 409 { code, collisions } (fix round 2, MED-6)", async () => {
    const collisions = [
      { platformPostId: "pp-cut", scheduledPostId: "sp-cut", oldCycleId: "old-cycle" },
    ];
    mockClosePayCycle.mockRejectedValue(new PayCycleCutoverError(collisions));

    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("CUTOVER_DOUBLE_PAY_RISK");
    expect(json.collisions).toEqual(collisions);
  });

  // ── Fix-round H (F1/F2): drift/PREVIEW_REQUIRED 409 mapping ──
  // The in-tx bind throws PayCycleCloseError from INSIDE closePayCycle (its tx rolls
  // back → zero side effects). The route maps it to 409 { code, currentRoute, debit }.
  it("maps a ROUTE_DRIFT PayCycleCloseError from closePayCycle to 409 { code, currentRoute }", async () => {
    mockClosePayCycle.mockRejectedValue(
      new PayCycleCloseError("ROUTE_DRIFT", "CONNECT", 10_131),
    );

    const res = await POST(bodyReq({ expectedRoute: "LEGACY_MANUAL" }), params());
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("ROUTE_DRIFT");
    expect(json.currentRoute).toBe("CONNECT");
    expect(json.currentTotalDebitCents).toBe(10_131);
  });

  it("maps a DEBIT_DRIFT to 409", async () => {
    mockClosePayCycle.mockRejectedValue(
      new PayCycleCloseError("DEBIT_DRIFT", "CONNECT", 20_000),
    );

    const res = await POST(
      bodyReq({ expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
      params(),
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("DEBIT_DRIFT");
  });

  it("maps a PREVIEW_REQUIRED (missing echo on an auto-debit route with owed>0) to 409", async () => {
    mockClosePayCycle.mockRejectedValue(
      new PayCycleCloseError("PREVIEW_REQUIRED", "CONNECT", 10_131),
    );

    const res = await POST(req(), params()); // no echo body
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("PREVIEW_REQUIRED");
  });

  it("threads the parsed echo into closePayCycle and closes on no drift", async () => {
    const res = await POST(
      bodyReq({ expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
      params(),
    );

    expect(res.status).toBe(200);
    expect(mockClosePayCycle).toHaveBeenCalledWith("cycle-1", {
      expectation: {
        expectedRoute: "CONNECT",
        expectedTotalDebitCents: 10_131,
      },
    });
  });
});
