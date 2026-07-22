/**
 * PATCH /api/brand/payments/[id] — focused on the Connect double-pay guard:
 * a Connect-managed payout (creator has a PayoutTransfer for the cycle) must
 * not be manually flipped to a paid/approve state via the legacy lane.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// F10: auth moved from requireSession+inline requireBrand to requireBrandSession
// (OWNER-scoped, brandId-resolved) + guardAdminImpersonation, mirroring the Pay-Now
// money routes. The tests mock those two.
const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() => vi.fn());
const mockBlockIfCommunityOrg = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ ok: true })),
);
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payment: {
    findUnique: vi.fn(),
    update: vi.fn(),
    // F2: paid-state transitions now claim atomically (updateMany) then re-read.
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
  // S6: a manual SENT/CONFIRMED writes a MANUAL PaymentTransaction row.
  paymentTransaction: { upsert: vi.fn(async () => ({ id: "ptx-1" })) },
  payoutTransfer: { findUnique: vi.fn() },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockIfCommunityOrg(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/money", () => ({ toNum: (v: unknown) => Number(v) }));

import { PATCH } from "@/app/api/brand/payments/[id]/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/payments/pay-1", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function updatedRow(status: string) {
  return {
    id: "pay-1",
    status,
    amount: 50,
    creator: { id: "creator-1", name: "Jane", email: "j@x.com" },
    campaign: { id: "c1", name: "Camp" },
  };
}

describe("PATCH /api/brand/payments/[id] — Connect guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.update.mockResolvedValue(updatedRow("SENT"));
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("SENT"));
  });

  it("marks a non-Connect payment SENT (happy path)", async () => {
    const res = await PATCH(
      req({ status: "SENT", referenceId: "wire-123" }),
      ctx("pay-1"),
    );
    expect(res.status).toBe(200);
    // F2: a paid-state transition is an atomic guarded claim, not a bare update.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  // ── S6: manual money-evidence — reference + MANUAL PaymentTransaction + notify ──
  it("S6: marking SENT with NO reference is rejected 400 and the row is NOT advanced", async () => {
    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));
    expect(res.status).toBe(400);
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.paymentTransaction.upsert).not.toHaveBeenCalled();
  });

  it("S6: marking CONFIRMED with a WHITESPACE-only reference is rejected 400", async () => {
    const res = await PATCH(
      req({ status: "CONFIRMED", referenceId: "   " }),
      ctx("pay-1"),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("S6: SENT WITH a reference writes a MANUAL PaymentTransaction (reference persisted) and notifies the creator", async () => {
    const res = await PATCH(
      req({ status: "SENT", referenceId: "wire-abc-999" }),
      ctx("pay-1"),
    );
    expect(res.status).toBe(200);

    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pay-1" },
        create: expect.objectContaining({
          paymentId: "pay-1",
          provider: "MANUAL",
          providerPayoutId: "wire-abc-999",
          providerStatus: "SENT",
        }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1" }),
    );
  });

  it("S6: APPROVED does NOT require a reference (not a money-moved state) and writes NO MANUAL transaction", async () => {
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("APPROVED"));
    const res = await PATCH(req({ status: "APPROVED" }), ctx("pay-1"));
    expect(res.status).toBe(200);
    expect(mockPrisma.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("F2: a paid-state PATCH claims ATOMICALLY, excluding the Connect sentinel; a 0-row claim → 409 (the close→prep race)", async () => {
    // The double-pay race: close-commit sentinel-stamps Payment.provider =
    // STRIPE_CONNECT, but prep has not created the PayoutTransfer yet — so the
    // isConnectManagedPayout READ passes (no transfer). The atomic updateMany must
    // still refuse the sentinel row in the SAME statement. Simulate that claim
    // matching 0 rows and assert 409 + the exact provider-exclusion WHERE.
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null); // no transfer yet
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 }); // sentinel refused

    const res = await PATCH(
      req({ status: "SENT", referenceId: "wire-123" }),
      ctx("pay-1"),
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Stripe Connect/i);
    // The claim was atomic AND scoped to exclude the Connect sentinel provider.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "pay-1",
          OR: [
            { provider: null },
            { provider: { not: "STRIPE_CONNECT" } },
          ],
        }),
      }),
    );
    // Never fell through to a success re-read.
    expect(mockPrisma.payment.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("returns 409 and refuses a SENT flip when the creator's payout is Connect-managed", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "PENDING",
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Stripe Connect/i);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("Codex G13(e): FORBIDS a SENT→FAILED recovery flip (transition out of SENT) with a guarded 0-row updateMany → 409", async () => {
    // Previously the PENDING/FAILED branch was a bare unconditional update, so a SENT
    // row could be flipped to FAILED (then FAILED→PENDING → re-claimed by Pay-Now →
    // second real transfer). The recovery branch is now a status CAS: target FAILED is
    // legal ONLY from PENDING/APPROVED, so SENT→FAILED matches 0 rows → 409.
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "SENT",
      payCycleId: "pc-1",
      creatorId: "creator-1",
    });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 }); // SENT ∉ {PENDING,APPROVED}

    const res = await PATCH(req({ status: "FAILED" }), ctx("pay-1"));

    expect(res.status).toBe(409);
    // The recovery CAS scoped fromStatus to the legal set AND excluded the Connect sentinel.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "pay-1",
          status: { in: ["PENDING", "APPROVED"] },
          OR: [{ provider: null }, { provider: { not: "STRIPE_CONNECT" } }],
        }),
      }),
    );
    // A bare update must NEVER be used on the recovery branch anymore.
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });
});

// Codex G13(e): the PENDING/FAILED recovery branch is now a guarded updateMany with an
// explicit legal-transition matrix — target PENDING only from FAILED/APPROVED; target
// FAILED only from PENDING/APPROVED; transitions OUT of SENT/CONFIRMED are FORBIDDEN.
describe("PATCH /api/brand/payments/[id] — G13(e) recovery-transition matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("PENDING"));
  });

  // Helper: PATCH target `to` from a row currently in `from`, with the guarded
  // updateMany simulating whether `from` ∈ the legal set (claimCount).
  async function patchRecovery(
    from: string,
    to: string,
    claimCount: number,
  ) {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: from,
      payCycleId: null,
      creatorId: "creator-1",
    });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: claimCount });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow(to));
    return PATCH(req({ status: to }), ctx("pay-1"));
  }

  it("FAILED → PENDING (retry) is allowed → 200 with fromStatus {FAILED,APPROVED}", async () => {
    const res = await patchRecovery("FAILED", "PENDING", 1);
    expect(res.status).toBe(200);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["FAILED", "APPROVED"] },
        }),
      }),
    );
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("APPROVED → PENDING (un-approve) is allowed → 200", async () => {
    const res = await patchRecovery("APPROVED", "PENDING", 1);
    expect(res.status).toBe(200);
  });

  it("PENDING → FAILED is allowed → 200 with fromStatus {PENDING,APPROVED}", async () => {
    const res = await patchRecovery("PENDING", "FAILED", 1);
    expect(res.status).toBe(200);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "APPROVED"] },
        }),
      }),
    );
  });

  it("SENT → PENDING is FORBIDDEN (the double-pay re-arm) → 409, no bare update", async () => {
    const res = await patchRecovery("SENT", "PENDING", 0);
    expect(res.status).toBe(409);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("CONFIRMED → FAILED is FORBIDDEN → 409", async () => {
    const res = await patchRecovery("CONFIRMED", "FAILED", 0);
    expect(res.status).toBe(409);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/payments/[id] — org-root self-payment guard (task #75)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.update.mockResolvedValue(updatedRow("SENT"));
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("SENT"));
  });

  // Adversarial 1: a self-payment row (creatorId === brandId) must NEVER be
  // advanced to a paid state. It is the org paying its own owner — refuse it.
  it("returns 422 and refuses to advance a self-payment (creatorId === brandId) to SENT", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: "brand-1", // === brandId → org-root self-payment
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/not payable/i);
    // No write, and the Connect lookup is never even reached.
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockPrisma.payoutTransfer.findUnique).not.toHaveBeenCalled();
  });

  // Adversarial 2: the guard is status-agnostic — even a FAILED "recovery"
  // transition on a self-payment row is refused (it should never exist at all).
  it("returns 422 and refuses even a FAILED transition on a self-payment row", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "SENT",
      payCycleId: null,
      creatorId: "brand-1",
    });

    const res = await PATCH(req({ status: "FAILED" }), ctx("pay-1"));

    expect(res.status).toBe(422);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  // Happy path: a normal creator payment (creatorId ≠ brandId) is unaffected.
  it("still marks a normal payment SENT when creatorId ≠ brandId (no over-blocking)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: "creator-1",
    });

    const res = await PATCH(
      req({ status: "SENT", referenceId: "wire-123" }),
      ctx("pay-1"),
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
  });
});

// Finding 2 (task #75 fix-round 1): after #830 made Payment.brandId/creatorId
// NULLABLE, the self-payment guard `creatorId === brandId` would read a
// both-null detached/system row as `null === null → true → 422`. The guard is
// now null-safe (requires BOTH FKs non-null AND equal). These pin that a null-FK
// row is NEVER misclassified as an org-root self-payment.
describe("PATCH /api/brand/payments/[id] — null FK rows are not misclassified as self-payment (post-#830)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.update.mockResolvedValue(updatedRow("SENT"));
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("SENT"));
  });

  // A fully-detached audit row (BOTH FKs null) must NOT be read as
  // `null === null → self-payment (422)`. The ownership check 404s it first
  // (null brandId ≠ the session id), so it returns 404 — never 422.
  it("returns 404 (NOT a 422 self-payment) for a both-null detached row", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: null,
      status: "PENDING",
      payCycleId: null,
      creatorId: null,
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(404);
    expect(res.status).not.toBe(422);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  // A detached-creator row (creatorId null, brand still the caller's) is NOT a
  // self-payment: a null creatorId must not equal a non-null brandId. The
  // status mutation proceeds (it is an audit row owned by the caller).
  it("does NOT 422 a detached-creator row (creatorId null, brandId = caller)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: null,
    });

    const res = await PATCH(
      req({ status: "SENT", referenceId: "wire-123" }),
      ctx("pay-1"),
    );

    expect(res.status).not.toBe(422);
    expect(res.status).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F10 [HIGH] — the paid-state PATCH is a MONEY action: (a) OWNER-only + admin
// act-as blocked + community blocked (money-action stack), and (b) a FORWARD-ONLY
// status CAS so a provider-null CONFIRMED payment can never be flipped back to
// APPROVED and paid a SECOND time via Pay Now. Every DENIED path must NOT mutate
// the row (updateMany never runs, or claims 0 rows and the success re-read is
// skipped).
// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /api/brand/payments/[id] — F10 money-action guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: "PENDING",
      payCycleId: null,
      creatorId: "creator-1",
    });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue(updatedRow("SENT"));
  });

  it("a MANAGER (non-OWNER) is 403'd BEFORE any lookup or mutation", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: "va-1",
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toMatch(/only owners/i);
    // Denied BEFORE the impersonation/community guards and any DB read/write.
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
    expect(mockBlockIfCommunityOrg).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("admin act-as is BLOCKED by guardAdminImpersonation → 403, and the row is NEVER mutated", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await PATCH(req({ status: "CONFIRMED" }), ctx("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toBe("impersonation");
    // The money mutation is never reached.
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("a community org is BLOCKED → the block's 403, no mutation", async () => {
    mockBlockIfCommunityOrg.mockResolvedValue(
      NextResponse.json({ error: "community orgs are metrics-only" }, { status: 403 }),
    );

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(403);
    expect(mockBlockIfCommunityOrg).toHaveBeenCalledWith("brand-1");
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("propagates the auth error (401) and never reads/writes", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(401);
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("ownership is scoped to the RESOLVED brandId — a payment owned by another brand → 404", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-2", // a different brand's payment
      status: "PENDING",
      payCycleId: null,
      creatorId: "creator-1",
    });

    const res = await PATCH(req({ status: "SENT" }), ctx("pay-1"));

    expect(res.status).toBe(404);
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });
});

// F10 — the forward-only paid-state CAS. The DB is mocked, so we (1) assert the
// updateMany WHERE carries the correct legal-source set for the target (this fails
// if the code drops the status CAS — the mutation-smoke anchor), and (2) simulate
// the claim matching 0 rows for a backward/illegal transition and assert 409 with
// the success re-read NEVER reached (the row is not advanced).
describe("PATCH /api/brand/payments/[id] — F10 forward-only paid-state matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
  });

  async function patchPaid(
    from: string,
    to: string,
    claimCount: number,
    provider: string | null = null,
  ) {
    mockPrisma.payment.findUnique.mockResolvedValue({
      brandId: "brand-1",
      status: from,
      payCycleId: null,
      creatorId: "creator-1",
    });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: claimCount });
    mockPrisma.payment.findUniqueOrThrow.mockResolvedValue({
      ...updatedRow(to),
      provider,
    });
    // S6: SENT/CONFIRMED require a manual external reference; APPROVED does not (harmless).
    return PATCH(req({ status: to, referenceId: "manual-ref-1" }), ctx("pay-1"));
  }

  it("→ APPROVED claims with fromStatus {PENDING, APPROVED} (never SENT/CONFIRMED)", async () => {
    await patchPaid("PENDING", "APPROVED", 1);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "pay-1",
          status: { in: ["PENDING", "APPROVED"] },
          OR: [{ provider: null }, { provider: { not: "STRIPE_CONNECT" } }],
        }),
      }),
    );
  });

  it("→ SENT claims with fromStatus {PENDING, APPROVED, SENT}", async () => {
    await patchPaid("APPROVED", "SENT", 1);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "APPROVED", "SENT"] },
        }),
      }),
    );
  });

  it("→ CONFIRMED claims with fromStatus {PENDING, APPROVED, SENT, CONFIRMED} (idempotent, but forward only)", async () => {
    await patchPaid("SENT", "CONFIRMED", 1);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "APPROVED", "SENT", "CONFIRMED"] },
        }),
      }),
    );
  });

  it("forward PENDING → APPROVED is allowed → 200", async () => {
    const res = await patchPaid("PENDING", "APPROVED", 1);
    expect(res.status).toBe(200);
  });

  it("forward APPROVED → SENT is allowed → 200", async () => {
    const res = await patchPaid("APPROVED", "SENT", 1);
    expect(res.status).toBe(200);
  });

  it("forward SENT → CONFIRMED is allowed → 200", async () => {
    const res = await patchPaid("SENT", "CONFIRMED", 1);
    expect(res.status).toBe(200);
  });

  it("CRITICAL: CONFIRMED → APPROVED is FORBIDDEN → 409, row NOT advanced (the double-pay re-arm)", async () => {
    // The claim's WHERE excludes CONFIRMED from APPROVED's legal source set, so a
    // real DB matches 0 rows. We simulate that and assert 409 + no success re-read.
    const res = await patchPaid("CONFIRMED", "APPROVED", 0);
    expect(res.status).toBe(409);
    // The APPROVED claim's legal source set never contains CONFIRMED.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "APPROVED"] },
        }),
      }),
    );
    // Row is NOT mutated: the success re-read is skipped, no bare update.
    expect(mockPrisma.payment.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("SENT → APPROVED is FORBIDDEN (backward) → 409, row NOT advanced", async () => {
    const res = await patchPaid("SENT", "APPROVED", 0);
    expect(res.status).toBe(409);
    expect(mockPrisma.payment.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("CONFIRMED is terminal: CONFIRMED → SENT is FORBIDDEN → 409, row NOT advanced", async () => {
    const res = await patchPaid("CONFIRMED", "SENT", 0);
    expect(res.status).toBe(409);
    // SENT's legal source set never contains CONFIRMED.
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["PENDING", "APPROVED", "SENT"] },
        }),
      }),
    );
    expect(mockPrisma.payment.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("the paid-state claim ALWAYS excludes the Connect sentinel provider (double-pay guard preserved)", async () => {
    await patchPaid("PENDING", "SENT", 1);
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ provider: null }, { provider: { not: "STRIPE_CONNECT" } }],
        }),
      }),
    );
  });
});
