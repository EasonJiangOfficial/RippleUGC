/**
 * Tests for POST /api/brand/pay-cycles/[id]/close.
 *
 * Codex D5: closing a cycle with Stripe Connect ON prepares + enqueues a REAL
 * brand ACH debit (pay-cycle-service). An admin acting-as a brand must never
 * initiate that — this route gained `guardAdminImpersonation()`, mirroring the
 * creator-onboarding / funding-source guards.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockIfCommunityOrg = vi.fn();
const mockPayCycleFindUnique = vi.fn();
const mockClosePayCycle = vi.fn();
// Codex G14: the route now resolves the route + hard-binds it to the modal's echo
// BEFORE closing. Both are mocked here; the drift LOGIC itself is unit-tested in
// lib/__tests__/close-drift.test.ts.
const mockResolveRoute = vi.fn();
const mockAssertClose = vi.fn();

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
  return {
    closePayCycle: (...args: unknown[]) => mockClosePayCycle(...args),
    resolvePayoutRoute: (...args: unknown[]) => mockResolveRoute(...args),
    assertCloseMatchesPreview: (...args: unknown[]) => mockAssertClose(...args),
    PayCycleCloseError,
  };
});

import { POST } from "../route";
import { PayCycleCloseError } from "@/lib/pay-cycle-service";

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
    mockResolveRoute.mockResolvedValue("LEGACY_MANUAL");
    mockAssertClose.mockResolvedValue(undefined); // no drift by default
    mockClosePayCycle.mockResolvedValue({
      id: "cycle-1",
      totalAmount: 100,
      entries: [{ id: "entry-1", basePay: 80, bonusPay: 20, totalPay: 100 }],
    });
  });

  it("closes an OPEN cycle owned by the caller", async () => {
    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockClosePayCycle).toHaveBeenCalledWith("cycle-1");
    expect(json.totalAmount).toBe(100);
    expect(json.entries[0]).toEqual(
      expect.objectContaining({ basePay: 80, bonusPay: 20, totalPay: 100 }),
    );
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
    // The guard runs BEFORE the community check, the cycle lookup, and the
    // real ACH-debit-initiating closePayCycle call.
    expect(mockBlockIfCommunityOrg).not.toHaveBeenCalled();
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("Codex test 6: a normal (non-impersonating) owner proceeds to close", async () => {
    mockGuardImpersonation.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(200);
    expect(mockGuardImpersonation).toHaveBeenCalledTimes(1);
    expect(mockClosePayCycle).toHaveBeenCalledWith("cycle-1");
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

  it("blocks COMMUNITY orgs from closing pay cycles", async () => {
    mockBlockIfCommunityOrg.mockResolvedValue(
      NextResponse.json({ error: "community orgs cannot close cycles" }, { status: 403 }),
    );

    const res = await POST(req(), params());

    expect(res.status).toBe(403);
    expect(mockPayCycleFindUnique).not.toHaveBeenCalled();
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("returns a 500 with the error message when closePayCycle throws", async () => {
    mockClosePayCycle.mockRejectedValue(new Error("db exploded"));

    const res = await POST(req(), params());
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.error).toBe("db exploded");
  });

  // ── Codex G14: drift 409 mapping + ZERO side effects ──
  it("maps a ROUTE_DRIFT PayCycleCloseError to 409 { code, currentRoute } and NEVER calls closePayCycle", async () => {
    mockResolveRoute.mockResolvedValue("CONNECT");
    mockAssertClose.mockRejectedValue(
      new PayCycleCloseError("ROUTE_DRIFT", "CONNECT", 10_131),
    );

    const res = await POST(
      bodyReq({ expectedRoute: "LEGACY_MANUAL" }),
      params(),
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("ROUTE_DRIFT");
    expect(json.currentRoute).toBe("CONNECT");
    expect(json.currentTotalDebitCents).toBe(10_131);
    // ZERO side effects: the money-minting close is never invoked.
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("maps a DEBIT_DRIFT to 409 and does not close", async () => {
    mockResolveRoute.mockResolvedValue("CONNECT");
    mockAssertClose.mockRejectedValue(
      new PayCycleCloseError("DEBIT_DRIFT", "CONNECT", 20_000),
    );

    const res = await POST(
      bodyReq({ expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
      params(),
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("DEBIT_DRIFT");
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("maps a PREVIEW_REQUIRED (missing echo on an auto-debit route) to 409 and does not close", async () => {
    mockResolveRoute.mockResolvedValue("CONNECT");
    mockAssertClose.mockRejectedValue(
      new PayCycleCloseError("PREVIEW_REQUIRED", "CONNECT", 10_131),
    );

    const res = await POST(req(), params()); // no echo body
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("PREVIEW_REQUIRED");
    expect(mockClosePayCycle).not.toHaveBeenCalled();
  });

  it("passes the parsed echo to assertCloseMatchesPreview and closes on no drift", async () => {
    mockResolveRoute.mockResolvedValue("CONNECT");
    mockAssertClose.mockResolvedValue(undefined);

    const res = await POST(
      bodyReq({ expectedRoute: "CONNECT", expectedTotalDebitCents: 10_131 }),
      params(),
    );

    expect(res.status).toBe(200);
    expect(mockAssertClose).toHaveBeenCalledWith("cycle-1", "CONNECT", {
      expectedRoute: "CONNECT",
      expectedTotalDebitCents: 10_131,
    });
    expect(mockClosePayCycle).toHaveBeenCalledWith("cycle-1");
  });
});
