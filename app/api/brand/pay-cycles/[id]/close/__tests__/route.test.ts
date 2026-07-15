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

vi.mock("@/lib/pay-cycle-service", () => ({
  closePayCycle: (...args: unknown[]) => mockClosePayCycle(...args),
}));

import { POST } from "../route";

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
});
