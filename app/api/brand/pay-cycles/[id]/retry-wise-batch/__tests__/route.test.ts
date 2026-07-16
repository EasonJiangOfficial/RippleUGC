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
const mockResolveRoute = vi.hoisted(() =>
  vi.fn(async (): Promise<string> => "WISE_BATCH"),
);
const mockEnqueueRetry = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => "wise-batch-cycle-1-retry-29000000"),
);
const mockPrisma = vi.hoisted(() => ({
  payCycle: { findFirst: vi.fn() },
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
vi.mock("@/lib/pay-cycle-service", () => ({
  resolvePayoutRoute: () => mockResolveRoute(),
}));
vi.mock("@/lib/payout/wise-batch-queue", () => ({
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
  mockResolveRoute.mockResolvedValue("WISE_BATCH");
  mockEnqueueRetry.mockResolvedValue("wise-batch-cycle-1-retry-29000000");
  mockPrisma.payCycle.findFirst.mockResolvedValue({
    id: "cycle-1",
    status: "CLOSED",
  });
});

describe("POST retry-wise-batch", () => {
  it("OWNER + CLOSED + WISE_BATCH → 200, enqueues with a FRESH jobId (never wise-batch-<id>)", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());

    const res = await POST(makeReq(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(mockEnqueueRetry).toHaveBeenCalledWith("cycle-1");
    // The returned jobId must NOT be the deterministic close-time id (which BullMQ
    // would swallow). enqueueWiseBatchPayoutRetry mints a fresh, bucketed id.
    expect(body.jobId).not.toBe("wise-batch-cycle-1");
    expect(body.jobId).toContain("retry");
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

  it("a brand NOT on the Wise batch lane (resolvePayoutRoute !== WISE_BATCH) → 400, nothing enqueued", async () => {
    mockRequireBrandSession.mockResolvedValue(owner());
    mockResolveRoute.mockResolvedValue("LEGACY_MANUAL");

    const res = await POST(makeReq(), params());

    expect(res.status).toBe(400);
    expect(mockEnqueueRetry).not.toHaveBeenCalled();
  });
});
