/**
 * PATCH /api/brand/maturity-payments/[id] — the FAILED → PENDING recovery lane.
 *
 * Two money-path invariants (brief item 8):
 *   1. FORWARD-ONLY status CAS — the flip is an updateMany guarded on
 *      status="FAILED", so a PENDING/SENT row (or a row changed concurrently)
 *      matches 0 rows → 409. A SENT row can never be re-armed for a second send.
 *   2. VERIFY-ON-RETRY fingerprint — if a fingerprint was frozen at the first
 *      dispatch, recompute it from the CURRENT payout destination and refuse the
 *      retry (409) if it drifted; fail-closed (500) if it can't be computed. The
 *      frozen fingerprint is never cleared, so the subsequent dispatch verifies.
 *
 * PENDING is the ONLY legal target (zod literal) — any other status is 400.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
const mockBlockCommunity = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<Response | null>>(async () => null),
);
const mockPrisma = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mp: any = {
    payCycleMaturityPayment: {
      findFirst: vi.fn(),
      findMany: vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => []),
      updateMany: vi.fn<(...a: unknown[]) => Promise<{ count: number }>>(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(),
    },
    creatorPayoutInfo: { findUnique: vi.fn() },
    // The guard's ESCROW HEADROOM half, in the same transaction. Defaults are
    // the benign shape: no per-payment legs → the row's settle-time consume
    // still stands → FUNDED, no headroom needed, reservation never read. The
    // escrow-specific tests below drive these to concrete states.
    escrowLedgerEntry: { findMany: vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => []) },
    escrowMaturityReservation: { findUnique: vi.fn(async () => null) },
    // Round 1 (M1): the re-arm guard runs its owed recompute + live-total sum +
    // FAILED→PENDING flip inside one $transaction. The unit mock runs the
    // callback against itself (single-connection fake); the boundary lock is
    // mocked to a no-op below.
    $executeRaw: vi.fn(async () => 0),
  };
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(mp));
  return mp;
});
// The re-arm over-commit guard's owed ceiling. Defaults to effectively-infinite
// so the guard never blocks the pre-existing tests; the guard-specific tests
// below drive it to concrete cents. Round 2: the ceiling is what THIS ROW'S
// CREATOR is owed, not the settlement aggregate.
const mockCreatorOwedCents = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<number>>(async () => Number.MAX_SAFE_INTEGER),
);
const mockDecrypt = vi.hoisted(() => vi.fn());
const mockRecipientFingerprint = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => mockRequireBrandSession() }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockCommunity(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: mockDecrypt, encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/payout/recipient-fingerprint", () => ({
  recipientFingerprint: (...a: unknown[]) => mockRecipientFingerprint(...a),
}));
vi.mock("@/lib/pay-cycle-service", () => ({
  computeMaturitySettlementOwedCentsForCreator: (...a: unknown[]) =>
    mockCreatorOwedCents(...a),
}));
vi.mock("@/lib/pay-cycle-boundary-lock", () => ({
  acquirePayCycleBoundaryLock: vi.fn(async () => undefined),
}));

import { PATCH } from "@/app/api/brand/maturity-payments/[id]/route";
import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";

function makeRequest(body: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest;
}
function makeBadJsonRequest(): NextRequest {
  return {
    json: async () => {
      throw new Error("bad json");
    },
  } as unknown as NextRequest;
}
function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}
function successSession(brandId = "brand-1") {
  return { userId: brandId, brandId, teamRole: "OWNER" as const, error: null };
}
function existingRow(overrides: Record<string, unknown> = {}) {
  return {
    brandId: "brand-1",
    creatorId: "creator-1",
    status: "FAILED",
    recipientFingerprint: null,
    // Round 1 (M1): the guard reads the row's amount + settlement scope. The
    // fake findFirst ignores `select`, so one shape serves both the pre-lock
    // read and the under-lock re-read.
    settlementId: "settle-1",
    amount: new Prisma.Decimal("2.50"),
    settlement: { payCycleId: "pc-1", payCycle: { campaignId: "camp-1" } },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(successSession());
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  // Default: no live non-FAILED siblings and an effectively-infinite owed
  // ceiling → the over-commit guard is a pass-through unless a test opts in.
  mockPrisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);
  mockCreatorOwedCents.mockResolvedValue(Number.MAX_SAFE_INTEGER);
  // Default: no per-payment escrow legs → the settle-time consume still funds
  // this row → the headroom half is a pass-through too.
  mockPrisma.escrowLedgerEntry.findMany.mockResolvedValue([]);
  mockPrisma.escrowMaturityReservation.findUnique.mockResolvedValue(null);
  mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(existingRow());
  mockPrisma.payCycleMaturityPayment.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.payCycleMaturityPayment.findUniqueOrThrow.mockResolvedValue({
    id: "mp-1",
    status: "PENDING",
    amount: 250,
    creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
  });
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "WISE",
    details: "enc",
  });
  mockDecrypt.mockImplementation(() => JSON.stringify({ wiseEmail: "jane@example.com" }));
});

describe("access + schema guards", () => {
  it("403 for a non-OWNER", async () => {
    mockRequireBrandSession.mockResolvedValue({ brandId: "brand-1", teamRole: "MANAGER", error: null });
    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(403);
  });

  it("400 on invalid JSON body", async () => {
    const res = await PATCH(makeBadJsonRequest(), makeParams("mp-1"));
    expect(res.status).toBe(400);
  });

  it("400 when target status is anything other than PENDING (recovery-only)", async () => {
    const res = await PATCH(makeRequest({ status: "SENT" }), makeParams("mp-1"));
    expect(res.status).toBe(400);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
  });

  it("404 when the payment is not found", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(null);
    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(404);
  });
});

describe("FAILED → PENDING recovery", () => {
  it("re-arms a FAILED row (no frozen fingerprint) → 200, forward-only CAS on status=FAILED", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", recipientFingerprint: null }),
    );

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ id: "mp-1", status: "PENDING", amount: 250 });
    expect(mockPrisma.payCycleMaturityPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "mp-1", brandId: "brand-1", status: "FAILED" }),
        data: expect.objectContaining({ status: "PENDING", failureReason: null }),
      }),
    );
    // No fingerprint was frozen → no recompute/verify.
    expect(mockRecipientFingerprint).not.toHaveBeenCalled();
  });

  it("forward-only CAS: a non-FAILED row matches 0 rows → 409 (a SENT row can never be re-armed)", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "PENDING", recipientFingerprint: null }),
    );
    mockPrisma.payCycleMaturityPayment.updateMany.mockResolvedValue({ count: 0 });

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockPrisma.payCycleMaturityPayment.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});

describe("verify-on-retry fingerprint", () => {
  it("recomputed fingerprint MATCHES the frozen one → recovery proceeds (200), fingerprint left frozen", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", recipientFingerprint: "FROZEN_FP" }),
    );
    mockRecipientFingerprint.mockReturnValue("FROZEN_FP");

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(200);
    // Recomputed from the CURRENT destination; the flip is NOT told to clear it.
    expect(mockRecipientFingerprint).toHaveBeenCalled();
    const flip = mockPrisma.payCycleMaturityPayment.updateMany.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(flip.data).not.toHaveProperty("recipientFingerprint");
  });

  it("recomputed fingerprint DRIFTED from the frozen one → 409, NO status flip", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", recipientFingerprint: "OLD_FP" }),
    );
    mockRecipientFingerprint.mockReturnValue("NEW_FP");

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/destination changed/i);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
  });

  it("fingerprint cannot be computed (missing ENCRYPTION_KEY) → 500 fail-closed, NO status flip", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", recipientFingerprint: "OLD_FP" }),
    );
    mockRecipientFingerprint.mockImplementation(() => {
      throw new Error("ENCRYPTION_KEY missing");
    });

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(500);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
  });

  it("a frozen fingerprint but the creator's payout info is now missing → 400, NO status flip", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", recipientFingerprint: "FROZEN_FP" }),
    );
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(400);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
  });
});

// Round 1 (M1), tightened to per-creator in round 2: the re-arm over-commit
// guard, at the ROUTE level. The owed ceiling
// (computeMaturitySettlementOwedCentsForCreator) is mocked here so these tests
// pin the route's decision surface deterministically; the end-to-end cross-route
// overlap against the REAL engine (a real wave re-mints, then PATCH 409s — and
// the cross-creator headroom case the aggregate form got wrong) lives in
// route.rearm-overcommit.integration.test.ts.
describe("re-arm over-commit guard (single-owner rule)", () => {
  it("a later wave already re-minted the failed amount → 409, row stays FAILED (no flip)", async () => {
    // This CREATOR's owed ceiling is $30.00 (3000c). A later wave has already
    // minted them a live PENDING $30.00 covering it, so they are fully covered;
    // re-arming the FAILED $30.00 would double it to $60.00.
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", amount: new Prisma.Decimal("30.00") }),
    );
    mockCreatorOwedCents.mockResolvedValue(3000);
    mockPrisma.payCycleMaturityPayment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal("30.00") }, // the wave's re-mint (live, non-FAILED)
    ]);

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/re-?covered by a later settlement wave|over-commit/i);
    expect(body).toMatchObject({ owedCents: 3000, liveTotalCents: 6000 });
    // Fails CLOSED: the FAILED→PENDING flip never runs — the row stays FAILED.
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleMaturityPayment.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("BOTH halves of the comparison are scoped to the locked row's creator (round 2)", async () => {
    // Structural proof that the guard can't read an aggregate: the owed ceiling
    // is asked for THIS creator, and the live-total sum filters on THIS creator.
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", amount: new Prisma.Decimal("30.00"), creatorId: "creator-9" }),
    );
    mockCreatorOwedCents.mockResolvedValue(3000);
    mockPrisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);

    await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));

    expect(mockCreatorOwedCents).toHaveBeenCalledWith("pc-1", "creator-9", expect.anything());
    expect(mockPrisma.payCycleMaturityPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          settlementId: "settle-1",
          creatorId: "creator-9",
          status: { not: "FAILED" },
        }),
      }),
    );
  });

  it("failed amount NOT yet re-covered → re-arm succeeds (200), sum of non-FAILED incl. this row == owed", async () => {
    // This creator is owed $30.00, and their ONLY payment is this FAILED $30.00
    // (no re-mint). After re-arm their live total is exactly $30.00 == owed →
    // allowed (the invariant is ≤ — the exact-at-owed boundary).
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", amount: new Prisma.Decimal("30.00") }),
    );
    mockCreatorOwedCents.mockResolvedValue(3000);
    mockPrisma.payCycleMaturityPayment.findMany.mockResolvedValue([]); // no live non-FAILED siblings
    mockPrisma.payCycleMaturityPayment.findUniqueOrThrow.mockResolvedValue({
      id: "mp-1",
      status: "PENDING",
      amount: 30,
      creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
    });

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "mp-1", brandId: "brand-1", status: "FAILED" }),
        data: expect.objectContaining({ status: "PENDING", failureReason: null }),
      }),
    );
  });

  it("re-arm that would exceed owed by a single cent → 409 (strict ≤ boundary)", async () => {
    // This creator is owed $29.99 (2999c) but re-arming the FAILED $30.00 would
    // make their live total $30.00 (3000c) — one cent over. Fail closed.
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(
      existingRow({ status: "FAILED", amount: new Prisma.Decimal("30.00") }),
    );
    mockCreatorOwedCents.mockResolvedValue(2999);
    mockPrisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);

    const res = await PATCH(makeRequest({ status: "PENDING" }), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockPrisma.payCycleMaturityPayment.updateMany).not.toHaveBeenCalled();
  });
});
