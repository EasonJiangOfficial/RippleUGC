/**
 * Codex G4(F2): operator re-run of a stranded Wise batch.
 * POST /api/brand/pay-cycles/[id]/retry-wise-batch — OWNER-only, act-as blocked,
 * community blocked, 404 cross-tenant/unknown, 400 unless CLOSED + WISE_BATCH-routed,
 * and enqueues with a FRESH jobId (never the close-time deterministic one).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => null),
);
const mockBlockCommunity = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => null),
);
const mockEnqueueRetry = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => "wise-batch-cycle-1-retry-29000000"),
);
// F13: the route now gates on THIS cycle's own WISE-sentinel rows
// (prisma.payment.count where provider=WISE + PENDING/APPROVED), NOT on the brand's
// CURRENT resolvePayoutRoute. mockPrisma gains payment.count.
const mockPrisma = vi.hoisted(() => ({
  payCycle: { findFirst: vi.fn() },
  payment: { count: vi.fn() },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: () => mockBlockCommunity(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  WISE_PAYMENT_PROVIDER: "WISE",
  enqueueWiseBatchPayoutRetry: (...a: unknown[]) => mockEnqueueRetry(...a),
}));

import { POST } from "@/app/api/brand/pay-cycles/[id]/retry-wise-batch/route";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/brand/pay-cycles/cycle-1/retry-wise-batch", {
    method: "POST",
  });
}
const params = (id = "cycle-1") => ({ params: Promise.resolve({ id }) });

function owner(brandId = "brand-1") {
  return { brandId, teamRole: "OWNER" as const, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  mockEnqueueRetry.mockResolvedValue("wise-batch-cycle-1-retry-29000000");
  // I-3: the gate now keys on the cycle's DURABLE payoutRoute, not a Payment provider.
  mockPrisma.payCycle.findFirst.mockResolvedValue({
    id: "cycle-1",
    status: "CLOSED",
    payoutRoute: "WISE_BATCH",
  });
  // Default: the WISE_BATCH cycle still has unsent WISE-sentinel rows to re-drive.
  mockPrisma.payment.count.mockResolvedValue(2);
});

describe("POST retry-wise-batch", () => {
  it("OWNER + CLOSED + has unsent WISE-sentinel rows → 200, enqueues with a FRESH jobId (never wise-batch-<id>)", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());

    const res = await POST(makeReq(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(mockEnqueueRetry).toHaveBeenCalledWith("cycle-1");
    // F13 + F-P5: the gate counts THIS cycle's own provider=WISE PENDING/APPROVED sentinel rows
    // that were IMMUTABLY eligible at close (wiseEligibleAtClose) — NOT rows that merely carry a
    // mutable provider=WISE now (a post-close manual attempt PATCHed back to PENDING). Reverting
    // to a provider-only count re-opens the F-P5 sweep → this assertion goes RED (mutation-smoke C).
    expect(mockPrisma.payment.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payCycleId: "cycle-1",
          provider: "WISE",
          wiseEligibleAtClose: true,
          status: { in: ["PENDING", "APPROVED"] },
        }),
      }),
    );
    // The returned jobId must NOT be the deterministic close-time id (which BullMQ
    // would swallow). enqueueWiseBatchPayoutRetry mints a fresh, bucketed id.
    expect(body.jobId).not.toBe("wise-batch-cycle-1");
    expect(body.jobId).toContain("retry");
  });

  it("I-3: a genuine WISE_BATCH cycle is retryable EVEN AFTER the brand switched its live route away from Wise (the gate keys on the cycle's DURABLE payoutRoute, not the brand's current route)", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    // The brand's current route is irrelevant now — resolvePayoutRoute is not even
    // imported. The cycle was CLOSED as a Wise batch (payoutRoute frozen at close).
    mockPrisma.payCycle.findFirst.mockResolvedValue({
      id: "cycle-1",
      status: "CLOSED",
      payoutRoute: "WISE_BATCH",
    });
    mockPrisma.payment.count.mockResolvedValue(3);

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(200);
    expect(mockEnqueueRetry).toHaveBeenCalledWith("cycle-1");
  });

  it("MANAGER (non-owner) → 403, nothing enqueued", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(403);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });

  it("admin acting-as a brand (impersonation guard) → 403, nothing enqueued", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "act-as blocked" }, { status: 403 }),
    );

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(403);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });

  it("community org → blocked (403), nothing enqueued", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockBlockCommunity.mockResolvedValue(
      NextResponse.json({ error: "community" }, { status: 403 }),
    );

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(403);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });

  it("unknown / cross-tenant cycle (findFirst scoped by brandId → null) → 404", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockPrisma.payCycle.findFirst.mockResolvedValue(null);

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(404);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
    // The query is scoped by brandId so brand A can't touch brand B's cycle.
    expect(mockPrisma.payCycle.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "cycle-1", brandId: "brand-1" }),
      }),
    );
  });

  it("an OPEN cycle → 400, nothing enqueued", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockPrisma.payCycle.findFirst.mockResolvedValue({ id: "cycle-1", status: "OPEN" });

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(400);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });

  it("I-3: a historical MANUAL/LEGACY closed cycle (payoutRoute=LEGACY_MANUAL) → 409, nothing enqueued, and the provider-count query is never even reached (never auto-pays a cycle it was not closed as a Wise batch)", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockPrisma.payCycle.findFirst.mockResolvedValue({
      id: "cycle-1",
      status: "CLOSED",
      payoutRoute: "LEGACY_MANUAL",
    });
    // Even if a re-PENDINGed FAILED manual Wise row makes the sentinel count > 0, the
    // durable route gate refuses it BEFORE counting — the whole class of spoof is closed.
    mockPrisma.payment.count.mockResolvedValue(5);

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(409);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
    expect(mockPrisma.payment.count).not.toHaveBeenCalled();
  });

  it("I-3: a legacy cycle closed BEFORE the payoutRoute field existed (payoutRoute=NULL) → 409, fail-closed", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockPrisma.payCycle.findFirst.mockResolvedValue({
      id: "cycle-1",
      status: "CLOSED",
      payoutRoute: null,
    });
    mockPrisma.payment.count.mockResolvedValue(4);

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(409);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
    expect(mockPrisma.payment.count).not.toHaveBeenCalled();
  });

  it("I-3: a CONNECT cycle (payoutRoute=CONNECT) → 409, never enqueues a Wise batch", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockPrisma.payCycle.findFirst.mockResolvedValue({
      id: "cycle-1",
      status: "CLOSED",
      payoutRoute: "CONNECT",
    });

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(409);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });

  it("a genuine WISE_BATCH cycle whose creators are ALL already paid (count 0) → 400, nothing to retry", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    // payoutRoute is WISE_BATCH (default), but no unsent WISE rows remain.
    mockPrisma.payment.count.mockResolvedValue(0);

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(400);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });
});
