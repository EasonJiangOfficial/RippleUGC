/**
 * Wise batch payout orchestration — seam-level tests against a DB-shaped prisma
 * mock, with the Wise HTTP client (sendWisePayout / balance) and the per-brand spend
 * reservation mocked. Negative-heavy: durable-reservation gating, the FINAL
 * wiseAllSendsEnabled emergency-stop gates (before-claim + before-fund), frozen
 * eligibility, skip vs fail, per-creator isolation, idempotent re-run, the
 * providerPayoutId + providerEnvironment persist, and DB-failure isolation.
 *
 * The hourly reconciliation sweeps that used to live here (track / confirmed-reversal /
 * sent-no-id / strand) were REMOVED — unit F1 reimplements them cursor-based in a new
 * file — so this suite no longer imports or exercises them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

// Avoid loading @/lib/queue (real BullMQ/Redis) — batch only needs the sentinel const.
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  WISE_PAYMENT_PROVIDER: "WISE",
  enqueueWiseBatchPayout: vi.fn(),
}));

const mockSendWisePayout = vi.hoisted(() => vi.fn());
const mockGetBalance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayout: (...a: unknown[]) => mockSendWisePayout(...a),
  getWiseAvailableBalance: (...a: unknown[]) => mockGetBalance(...a),
}));

const mockDecrypt = vi.hoisted(() => vi.fn((s: string) => s));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => mockDecrypt(s) }));

const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

// Two distinct switches (spec 3.1): the AUTOMATIC-lane gate (run start) and the
// GLOBAL emergency stop re-read FRESH as the FINAL gate before every send + fund.
const mockGetWiseAutoBatchEnabled = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => true),
);
const mockGetWiseAllSendsEnabled = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => true),
);
// C2 (spec 3.1): runWiseBatchPayout consults the launch gate (real launch-gate.ts reads
// this allowlist getter). Default: brand-1 IS allowlisted so the batch proceeds; a
// dedicated test drops it to prove the batch REFUSES a de-launched brand.
const mockGetPayoutLaunchAllowlist = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ["brand-1"]),
);
vi.mock("@/lib/site-settings", () => ({
  getWiseAutoBatchEnabled: (...a: unknown[]) => mockGetWiseAutoBatchEnabled(...a),
  getWiseAllSendsEnabled: (...a: unknown[]) => mockGetWiseAllSendsEnabled(...a),
  getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
}));

const mockAcquireBoundaryLock = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/pay-cycle-boundary-lock", () => ({
  acquirePayCycleBoundaryLock: (...a: unknown[]) => mockAcquireBoundaryLock(...a),
}));

// The durable per-brand spend reservation (spec 3.3). Its own acquire/commit/release
// logic is unit-tested in wise-spend-reservation.test.ts; here it's a seam so we can
// drive the batch's decline / commit / release wiring deterministically.
const mockAcquireReservation = vi.hoisted(() => vi.fn());
const mockCommitReservation = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
const mockReleaseReservation = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/payout/wise-spend-reservation", () => ({
  acquireBatchSpendReservation: (...a: unknown[]) => mockAcquireReservation(...a),
  commitReservation: (...a: unknown[]) => mockCommitReservation(...a),
  releaseReservation: (...a: unknown[]) => mockReleaseReservation(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  payCycle: { findUnique: vi.fn(), findMany: vi.fn() },
  payment: {
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  creatorPayoutInfo: { findUnique: vi.fn() },
  paymentTransaction: { upsert: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { runWiseBatchPayout } from "@/lib/payout/wise-batch";
// P-6: the pure retry-gating decision the brand Payments UI applies — imported to prove the
// end-to-end effect of persisting providerPayoutId onto a FAILED Wise Payment row.
import { payoutRowDisabledReason } from "@/lib/brand/payout-row-status";

const dec = (v: string) => new Prisma.Decimal(v);

interface RowSpec {
  id: string;
  creatorId: string | null;
  amount: string;
  method?: string; // CreatorPayoutInfo.method; undefined => no info row
  wiseEmail?: string;
  name?: string;
  /**
   * The creator's chosen DELIVERY currency. Undefined — the default for every
   * spec in this suite — writes NO key into the details blob, which is exactly
   * the shape every pre-existing creator has stored.
   */
  payoutCurrency?: string;
}

function makeRow(spec: RowSpec) {
  return {
    id: spec.id,
    creatorId: spec.creatorId,
    brandId: "brand-1",
    amount: dec(spec.amount),
    creator: spec.creatorId
      ? { id: spec.creatorId, name: spec.name ?? "Creator", email: "c@example.com" }
      : null,
  };
}

/** Wire prisma reads for a set of rows + their payout infos. */
function wireRows(specs: RowSpec[]) {
  mockPrisma.payment.findMany.mockResolvedValue(specs.map(makeRow));
  mockPrisma.creatorPayoutInfo.findUnique.mockImplementation(
    async ({ where }: { where: { creatorId_brandId: { creatorId: string } } }) => {
      const s = specs.find((x) => x.creatorId === where.creatorId_brandId.creatorId);
      if (!s || s.method === undefined) return null;
      return {
        method: s.method,
        details: JSON.stringify({
          ...(s.wiseEmail ? { wiseEmail: s.wiseEmail } : {}),
          ...(s.payoutCurrency ? { wisePayoutCurrency: s.payoutCurrency } : {}),
        }),
      };
    },
  );
}

/** Reads the guarded revert (provider→null) updateMany calls. */
function revertCalls() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: Record<string, unknown>; data: { provider?: unknown } })
    .filter((arg) => arg.data?.provider === null);
}
/** Reads the atomic PENDING/APPROVED→SENT claim updateMany calls. */
function sentClaimCalls() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: Record<string, unknown>; data: { status?: string } })
    .filter((arg) => arg.data?.status === "SENT");
}
function alertsWithCode(code: string) {
  return mockRecordAlert.mock.calls.filter(
    (c) => (c[0] as { code?: string }).code === code,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockPrisma.payCycle.findUnique.mockResolvedValue({
    id: "cycle-1",
    brandId: "brand-1",
    status: "CLOSED",
    // K-2: the batch fails closed unless the durable route is WISE_BATCH.
    payoutRoute: "WISE_BATCH",
  });
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 }); // claim wins by default
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.payment.count.mockResolvedValue(0);
  mockPrisma.paymentTransaction.upsert.mockResolvedValue({});
  mockSendWisePayout.mockResolvedValue({
    ok: true,
    transferId: 5001,
    quoteId: "q1",
    recipientId: 7,
    providerEnvironment: "SANDBOX",
    fundingOutcome: "COMPLETED",
  });
  mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 1_000_000 });
  mockGetWiseAutoBatchEnabled.mockResolvedValue(true); // auto-batch switch ON
  mockGetWiseAllSendsEnabled.mockResolvedValue(true); // emergency stop ON (sends allowed)
  mockGetPayoutLaunchAllowlist.mockResolvedValue(["brand-1"]); // C2: brand launched
  // Default reservation decision derives from the preflighted balance vs the batch total
  // (matching the real module) so the balance-boundary tests exercise the real decline path.
  mockAcquireReservation.mockImplementation(
    async (args: { amountCents: number; availableBalanceCents: number | null }) => {
      if (args.availableBalanceCents === null) {
        return {
          ok: false,
          reason: "unknown_balance",
          availableCents: null,
          requiredCents: args.amountCents,
          reservedByOthersCents: 0,
        };
      }
      if (args.availableBalanceCents < args.amountCents) {
        return {
          ok: false,
          reason: "insufficient",
          availableCents: args.availableBalanceCents,
          requiredCents: args.amountCents,
          reservedByOthersCents: 0,
        };
      }
      return {
        ok: true,
        reservationId: "resv-1",
        availableCents: args.availableBalanceCents,
        reservedByOthersCents: 0,
      };
    },
  );
});

describe("runWiseBatchPayout — K-2 payoutRoute fail-closed at the execution boundary", () => {
  for (const route of [null, "CONNECT", "LEGACY_MANUAL"] as const) {
    it(`a CLOSED cycle whose payoutRoute is ${route ?? "NULL"} pays NOTHING, touches NO rows, and alerts ERROR`, async () => {
      mockPrisma.payCycle.findUnique.mockResolvedValue({
        id: "cycle-1",
        brandId: "brand-1",
        status: "CLOSED",
        campaignId: "camp-1",
        payoutRoute: route,
      });
      wireRows([
        { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
      ]);

      await runWiseBatchPayout({ payCycleId: "cycle-1" });

      // ZERO Wise calls, ZERO balance read, ZERO reservation, ZERO payment writes.
      expect(mockSendWisePayout).not.toHaveBeenCalled();
      expect(mockGetBalance).not.toHaveBeenCalled();
      expect(mockAcquireReservation).not.toHaveBeenCalled();
      expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.payment.update).not.toHaveBeenCalled();
      const alert = alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")[0];
      expect(alert).toBeDefined();
      expect(alert![0]).toEqual(
        expect.objectContaining({
          severity: "ERROR",
          context: expect.objectContaining({ payoutRoute: route }),
        }),
      );
    });
  }

  it("a genuine WISE_BATCH cycle is NOT refused (passes the gate and pays)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")).toHaveLength(0);
  });
});

describe("runWiseBatchPayout — F-P5 immutable close-time eligibility", () => {
  it("resolves + claims on wiseEligibleAtClose (immutable), NOT mutable provider — a post-close manual attempt is never swept in", async () => {
    const eligibleAtClose = makeRow({
      id: "p_elig",
      creatorId: "c_elig",
      amount: "100.00",
      method: "WISE",
      wiseEmail: "e@w.com",
    });
    const postCloseManual = makeRow({
      id: "p_manual",
      creatorId: "c_manual",
      amount: "50.00",
      method: "WISE",
      wiseEmail: "m@w.com",
    });
    mockPrisma.payment.findMany.mockImplementation(
      async (args: { where?: { wiseEligibleAtClose?: unknown } }) => {
        const w = args?.where ?? {};
        return w.wiseEligibleAtClose === true
          ? [eligibleAtClose]
          : [eligibleAtClose, postCloseManual];
      },
    );
    mockPrisma.creatorPayoutInfo.findUnique.mockImplementation(
      async ({ where }: { where: { creatorId_brandId: { creatorId: string } } }) => ({
        method: "WISE",
        details: JSON.stringify({
          wiseEmail:
            where.creatorId_brandId.creatorId === "c_elig" ? "e@w.com" : "m@w.com",
        }),
      }),
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(
      (mockSendWisePayout.mock.calls[0][1] as { paymentId: string }).paymentId,
    ).toBe("p_elig");
    expect(mockPrisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          provider: "WISE",
          wiseEligibleAtClose: true,
          status: { in: ["PENDING", "APPROVED"] },
        }),
      }),
    );
    const claim = sentClaimCalls()[0]!;
    expect(
      (claim.where as { wiseEligibleAtClose?: unknown }).wiseEligibleAtClose,
    ).toBe(true);
  });

  it("retry still works: an eligible-at-close row left PENDING by a short-balance first run is re-resolved + paid on retry", async () => {
    mockPrisma.payment.findMany.mockImplementation(
      async (args: { where?: { wiseEligibleAtClose?: unknown } }) =>
        args?.where?.wiseEligibleAtClose === true
          ? [makeRow({ id: "p_retry", creatorId: "c_retry", amount: "100.00", method: "WISE", wiseEmail: "r@w.com" })]
          : [],
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(
      (mockSendWisePayout.mock.calls[0][1] as { paymentId: string }).paymentId,
    ).toBe("p_retry");
  });
});

describe("runWiseBatchPayout — reservation-bound balance (all-or-nothing, G5)", () => {
  it("the reservation is acquired with the WHOLE batch total in cents + the preflighted balance in cents", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "40.00", method: "WISE", wiseEmail: "a@w.com" },
      { id: "p2", creatorId: "c2", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 250.5 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockAcquireReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        brandId: "brand-1",
        payCycleId: "cycle-1",
        amountCents: 10000, // 40.00 + 60.00
        availableBalanceCents: 25050, // 250.50
      }),
    );
  });

  it("unknown balance (probe failed) → reservation is called with availableBalanceCents=null and fails CLOSED (nothing sent)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "10.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: false, error: "Unable to read Wise balance" });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockAcquireReservation).toHaveBeenCalledWith(
      expect.objectContaining({ availableBalanceCents: null }),
    );
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", title: "Top up your Wise balance" }),
    );
    // Declined before any reservation existed → NOTHING to commit OR release.
    expect(mockCommitReservation).not.toHaveBeenCalled();
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("insufficient reservation → sends NOTHING, claims NOTHING, alerts the brand to top up (retry copy, never re-close)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 50 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(sentClaimCalls()).toHaveLength(0);
    const topUp = mockCreateNotification.mock.calls.find(
      (c) => (c[0] as { title: string }).title === "Top up your Wise balance",
    )!;
    expect((topUp[0] as { body: string }).body).not.toMatch(/re-close/i);
    expect((topUp[0] as { body: string }).body).toMatch(/retry/i);
    expect(mockCommitReservation).not.toHaveBeenCalled();
  });

  it("balance EXACTLY equal to total → reservation succeeds, batch proceeds (boundary)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 100 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
  });

  it("the revert of ineligible rows STILL fires on an insufficient-reservation abort", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 1 }); // short

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(revertCalls()).toHaveLength(1);
  });
});

describe("runWiseBatchPayout — reservation finalize (commit vs release)", () => {
  it("a successful send pass COMMITS the reservation", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("a run that SENDS NOTHING (every row already claimed) RELEASES the reservation", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 }); // claim always lost

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockReleaseReservation).toHaveBeenCalledWith("resv-1");
    expect(mockCommitReservation).not.toHaveBeenCalled();
  });

  it("an AMBIGUOUS (money may have moved) row COMMITS the reservation (in-flight counts)", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 9002,
      providerEnvironment: "SANDBOX",
      error: "Wise request timed out",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("a definitively REJECTED-only run (no money moved) RELEASES the reservation", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      errorCode: "transfer.insufficient_funds",
      transferId: 9001,
      providerEnvironment: "SANDBOX",
      error: "Wise funding REJECTED",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockReleaseReservation).toHaveBeenCalledWith("resv-1");
    expect(mockCommitReservation).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchPayout — eligibility + payout", () => {
  it("loads ONLY the FROZEN provider=WISE rows — never provider=null", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const call = mockPrisma.payment.findMany.mock.calls[0][0] as {
      where: { payCycleId: string; status: unknown; provider: unknown; OR?: unknown };
    };
    expect(call.where.payCycleId).toBe("cycle-1");
    expect(call.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(call.where.provider).toBe("WISE");
    expect(call.where.OR).toBeUndefined();
  });

  it("skips a non-WISE creator (left PENDING) while paying the WISE creator, and passes onTransferCreated + beforeFund hooks", async () => {
    wireRows([
      { id: "pA", creatorId: "cA", amount: "40.00", method: "PAYPAL", wiseEmail: "a@w.com" },
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(mockSendWisePayout).toHaveBeenCalledWith(
      "brand-1",
      expect.objectContaining({ paymentId: "pB", recipientEmail: "b@w.com" }),
      expect.objectContaining({
        onTransferCreated: expect.any(Function),
        beforeFund: expect.any(Function),
      }),
    );
    const claimedIds = sentClaimCalls().map((c) => (c.where as { id: string }).id);
    expect(claimedIds).toContain("pB");
    expect(claimedIds).not.toContain("pA");
  });

  it("skips a WISE creator missing a wiseEmail (left PENDING)", async () => {
    wireRows([{ id: "pB", creatorId: "cB", amount: "60.00", method: "WISE" }]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("skips a self-payment leak (creatorId === brandId)", async () => {
    wireRows([
      { id: "pS", creatorId: "brand-1", amount: "60.00", method: "WISE", wiseEmail: "self@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("persists providerPayoutId = the exact transferId and writes a SENT PaymentTransaction", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 918273,
      quoteId: "q9",
      recipientId: 3,
      providerEnvironment: "SANDBOX",
      fundingOutcome: "COMPLETED",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pB" },
        data: expect.objectContaining({ providerPayoutId: "918273" }),
      }),
    );
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pB" },
        create: expect.objectContaining({
          provider: "WISE",
          providerPayoutId: "918273",
          providerStatus: "SENT",
        }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "cB", type: "PAYMENT_SENT" }),
    );
  });

  it("Codex F5(b): the claim takes the campaign boundary lock, keyed on the cycle's campaignId", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      status: "CLOSED",
      campaignId: "camp-9",
      payoutRoute: "WISE_BATCH",
    });
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockAcquireBoundaryLock).toHaveBeenCalledWith(expect.anything(), "camp-9");
    expect(sentClaimCalls().map((c) => (c.where as { id: string }).id)).toContain("pB");
  });

  it("per-creator failure isolation: creator B fails → FAILED + brand notice, creator C still paid", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
      { id: "pC", creatorId: "cC", amount: "70.00", method: "WISE", wiseEmail: "c@w.com" },
    ]);
    mockSendWisePayout.mockImplementation(async (_brand: string, input: { paymentId: string }) =>
      input.paymentId === "pB"
        ? { ok: false, error: "Wise recipient rejected", providerEnvironment: "SANDBOX" }
        : { ok: true, transferId: 4242, quoteId: "q", recipientId: 1, providerEnvironment: "SANDBOX", fundingOutcome: "COMPLETED" },
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pB" },
        data: expect.objectContaining({ status: "FAILED", failureReason: "Wise recipient rejected" }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pC" },
        data: expect.objectContaining({ providerPayoutId: "4242" }),
      }),
    );
  });

  it("P-6: an onTransferCreated-persist throw returns { ok:false, transferId } → the FAILED Payment PERSISTS providerPayoutId, and payoutRowDisabledReason DISABLES retry", async () => {
    wireRows([
      { id: "pThrow", creatorId: "cT", amount: "80.00", method: "WISE", wiseEmail: "t@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Failed to persist Wise transferId before funding",
      transferId: 77777,
      providerEnvironment: "SANDBOX",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const failedUpdate = mockPrisma.payment.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "pThrow",
    );
    expect(failedUpdate![0]).toEqual(
      expect.objectContaining({
        where: { id: "pThrow" },
        data: expect.objectContaining({ status: "FAILED", providerPayoutId: "77777" }),
      }),
    );
    expect(
      payoutRowDisabledReason({ status: "FAILED", provider: "WISE", providerPayoutId: "77777" }),
    ).not.toBeNull();
  });

  it("P-6: a genuine pre-create failure (ok:false, NO transferId) leaves providerPayoutId NULL → retry stays ALLOWED", async () => {
    wireRows([
      { id: "pNoId", creatorId: "cN", amount: "80.00", method: "WISE", wiseEmail: "n@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Wise recipient rejected",
      providerEnvironment: "SANDBOX",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const failedUpdate = mockPrisma.payment.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "pNoId",
    );
    const data = (failedUpdate![0] as { data: Record<string, unknown> }).data;
    expect(data.status).toBe("FAILED");
    expect("providerPayoutId" in data).toBe(false);
    expect(
      payoutRowDisabledReason({ status: "FAILED", provider: "WISE", providerPayoutId: null }),
    ).toBeNull();
  });

  it("idempotent re-run: an already-claimed row (updateMany count 0) is NOT sent again", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("concurrent manual Pay-Now vs batch: the batch loses the claim → sends nothing (single winner), claim predicate is status + provider=WISE only", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    const claim = sentClaimCalls()[0]!;
    expect(claim.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(claim.where.provider).toBe("WISE");
    expect(claim.where.OR).toBeUndefined();
  });

  it("deleted cycle (findUnique null) → no-op, no sends", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);

    await runWiseBatchPayout({ payCycleId: "gone" });

    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchPayout — providerEnvironment isolation (spec 3.5, S4)", () => {
  it("stamps providerEnvironment + bound currency USD on the SENT Payment + PaymentTransaction", async () => {
    wireRows([
      { id: "pL", creatorId: "cL", amount: "40.00", method: "WISE", wiseEmail: "l@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 6001,
      quoteId: "q",
      recipientId: 2,
      providerEnvironment: "LIVE",
      fundingOutcome: "COMPLETED",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pL" },
        data: expect.objectContaining({ providerEnvironment: "LIVE" }),
      }),
    );
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ providerEnvironment: "LIVE", currency: "USD" }),
        update: expect.objectContaining({ providerEnvironment: "LIVE", currency: "USD" }),
      }),
    );
  });

  it("the onTransferCreated hook persists providerEnvironment + currency at CREATE time (before fund)", async () => {
    wireRows([
      { id: "pE", creatorId: "cE", amount: "40.00", method: "WISE", wiseEmail: "e@w.com" },
    ]);
    // Drive the real create-time hook: invoke onTransferCreated(id, env) like the real client.
    mockSendWisePayout.mockImplementation(
      async (
        _b: string,
        _i: unknown,
        opts: { onTransferCreated?: (id: number, env: string) => Promise<void> },
      ) => {
        await opts.onTransferCreated?.(6100, "SANDBOX");
        return {
          ok: true,
          transferId: 6100,
          quoteId: "q",
          recipientId: 1,
          providerEnvironment: "SANDBOX",
          fundingOutcome: "COMPLETED",
        };
      },
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // A CREATED PaymentTransaction carrying the environment was written by the hook.
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          providerStatus: "CREATED",
          providerEnvironment: "SANDBOX",
          currency: "USD",
        }),
      }),
    );
  });
});

describe("runWiseBatchPayout — auto-batch kill switch (wiseAutoBatchEnabled)", () => {
  it("OFF at run start → ZERO sends, ZERO balance read, ZERO reservation, ONE kill-switch alert, NO top-up notice", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockGetWiseAutoBatchEnabled.mockResolvedValue(false);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
    expect(mockAcquireReservation).not.toHaveBeenCalled();
    expect(sentClaimCalls()).toHaveLength(0);
    expect(alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")).toHaveLength(1);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("the G1 revert still runs BEFORE the auto-batch kill-switch return", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);
    mockGetWiseAutoBatchEnabled.mockResolvedValue(false);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(revertCalls()).toHaveLength(1);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchPayout — C2 launch allowlist gate", () => {
  it("brand NOT in a NON-EMPTY launch allowlist → ZERO sends, ZERO balance read, ZERO reservation, ONE alert; the G1 revert still ran first", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);
    // A NON-EMPTY allowlist that EXCLUDES brand-1 restricts the Wise rails to its members
    // only (the optional canary tool) → this brand is refused.
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["brand-other"]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The G1 revert of the ineligible PayPal row still ran BEFORE the gate refused the batch.
    expect(revertCalls()).toHaveLength(1);
    // No money path was reached: no balance read, no reservation, no send, no claim.
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
    expect(mockAcquireReservation).not.toHaveBeenCalled();
    expect(sentClaimCalls()).toHaveLength(0);
    expect(alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")).toHaveLength(1);
  });

  it("EMPTY launch allowlist → ALL brands allowed: the batch is NOT refused and pays", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    // Owner decision (2026-07-22): an empty allowlist means every brand is launched — the
    // two Wise switches are the only gate. The batch must proceed and send.
    mockGetPayoutLaunchAllowlist.mockResolvedValue([]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")).toHaveLength(0);
  });
});

describe("runWiseBatchPayout — FINAL emergency stop (wiseAllSendsEnabled)", () => {
  it("OFF before the first send → reservation acquired but RELEASED, ZERO sends, halt alert (no send past the stop)", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockGetWiseAllSendsEnabled.mockResolvedValue(false);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The reservation WAS acquired (balance was fine) but no row was claimed → released.
    expect(mockAcquireReservation).toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(sentClaimCalls()).toHaveLength(0);
    expect(mockReleaseReservation).toHaveBeenCalledWith("resv-1");
    expect(mockCommitReservation).not.toHaveBeenCalled();
    const alert = alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")[0];
    expect(alert![0]).toMatchObject({
      entityType: "payCycle",
      entityId: "cycle-1",
      context: expect.objectContaining({ haltedMidBatch: true }),
    });
  });

  it("flips OFF MID-BATCH (after the first send) → stops before the SECOND row claim; only ONE send; reservation COMMITTED", async () => {
    wireRows([
      { id: "pW1", creatorId: "cW1", amount: "40.00", method: "WISE", wiseEmail: "w1@w.com" },
      { id: "pW2", creatorId: "cW2", amount: "35.00", method: "WISE", wiseEmail: "w2@w.com" },
    ]);
    // ON until the first send fires, OFF thereafter (robust to the exact call count).
    mockGetWiseAllSendsEnabled.mockImplementation(
      async () => mockSendWisePayout.mock.calls.length === 0,
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(sentClaimCalls()).toHaveLength(1);
    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    expect(alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")).toHaveLength(1);
  });

  it("halts BEFORE FUND (haltedBeforeFund result) → row LEFT SENT (never FAILED) + id persisted, kill alert on the payment, NO creator notice, reservation COMMITTED", async () => {
    wireRows([
      { id: "pH", creatorId: "cH", amount: "40.00", method: "WISE", wiseEmail: "h@w.com" },
    ]);
    // sendWisePayout created the transfer, then the beforeFund gate flipped OFF: funding
    // skipped, transfer id surfaced, row must be left SENT for reconciliation.
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      haltedBeforeFund: true,
      transferId: 9003,
      providerEnvironment: "SANDBOX",
      error: "Wise sending halted by the emergency stop before funding",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // NEVER flipped FAILED — the transfer exists at Wise.
    const failedUpdates = mockPrisma.payment.update.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "FAILED",
    );
    expect(failedUpdates).toHaveLength(0);
    // id (defensively) persisted; status untouched → stays SENT (from the claim).
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pH" },
        data: expect.objectContaining({ providerPayoutId: "9003" }),
      }),
    );
    const halt = alertsWithCode("WISE_BATCH_KILLED_BY_SWITCH")[0];
    expect(halt![0]).toMatchObject({
      entityType: "payment",
      entityId: "pH",
      context: expect.objectContaining({ haltedBeforeFund: true }),
    });
    // No creator "on the way" notice (money unconfirmed).
    expect(
      mockCreateNotification.mock.calls.filter(
        (c) => (c[0] as { type: string }).type === "PAYMENT_SENT",
      ),
    ).toHaveLength(0);
    // Money may have moved → reservation committed.
    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
  });
});

describe("runWiseBatchPayout — funding outcomes (G3/F4)", () => {
  it("definitive REJECTED → Payment FAILED + WISE_FUND_REJECTED alert (errorCode) + NO 'on the way' creator notice", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      errorCode: "transfer.insufficient_funds",
      transferId: 9001,
      providerEnvironment: "SANDBOX",
      error: "Wise funding REJECTED",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    const rejected = alertsWithCode("WISE_FUND_REJECTED");
    expect(rejected).toHaveLength(1);
    expect(rejected[0][0]).toMatchObject({
      context: expect.objectContaining({ errorCode: "transfer.insufficient_funds" }),
    });
    expect(
      mockCreateNotification.mock.calls.filter(
        (c) => (c[0] as { type: string }).type === "PAYMENT_SENT",
      ),
    ).toHaveLength(0);
  });

  it("429/5xx/timeout after create → AMBIGUOUS → row LEFT SENT (never FAILED, never CONFIRMED, never 'on the way') + indeterminate alert", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 9002,
      providerEnvironment: "SANDBOX",
      error: "Wise request timed out",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const failedUpdates = mockPrisma.payment.update.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "FAILED",
    );
    expect(failedUpdates).toHaveLength(0);
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: expect.objectContaining({ providerPayoutId: "9002" }),
      }),
    );
    expect(alertsWithCode("WISE_FUND_INDETERMINATE")).toHaveLength(1);
    expect(
      mockCreateNotification.mock.calls.filter(
        (c) => (c[0] as { type: string }).type === "PAYMENT_SENT",
      ),
    ).toHaveLength(0);
  });

  it("disconnect mid-batch (send returns 'not connected', no transferId) → FAILED + retryable + brand notice", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({ ok: false, error: "Brand hasn't connected Wise" });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const failed = mockPrisma.payment.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "pW",
    )!;
    const data = (failed[0] as { data: Record<string, unknown> }).data;
    expect(data.status).toBe("FAILED");
    expect("providerPayoutId" in data).toBe(false); // nothing reached Wise → retryable
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
  });

  it("token revocation AFTER preflight (send returns an auth error, no transferId) → FAILED, no false CONFIRMED", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Wise API token is invalid or unauthorized",
      providerEnvironment: "SANDBOX",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // No CONFIRMED anywhere, no creator "on the way".
    const confirmed = mockPrisma.payment.update.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CONFIRMED",
    );
    expect(confirmed).toHaveLength(0);
  });
});

describe("runWiseBatchPayout — G8 preflight hardening", () => {
  it("(a) a non-CLOSED (OPEN) cycle → ZERO sends, never even resolves eligibility", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      status: "OPEN",
      campaignId: null,
      payoutRoute: "WISE_BATCH",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("(b) cent-boundary: sub-cent amounts summing to EXACTLY the balance proceed (integer-cent total, no float false-insufficient)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "0.10", method: "WISE", wiseEmail: "a@w.com" },
      { id: "p2", creatorId: "c2", amount: "0.10", method: "WISE", wiseEmail: "b@w.com" },
      { id: "p3", creatorId: "c3", amount: "0.10", method: "WISE", wiseEmail: "c@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 0.3 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The reservation is asked for exactly 30 cents against a 30-cent balance (no float drift).
    expect(mockAcquireReservation).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 30, availableBalanceCents: 30 }),
    );
    expect(mockSendWisePayout).toHaveBeenCalledTimes(3);
  });
});

describe("runWiseBatchPayout — DB-failure isolation at the send seams", () => {
  it("a claim-tx DB error for one creator is isolated — the other creator is still paid, the batch never crashes", async () => {
    wireRows([
      { id: "pBad", creatorId: "cBad", amount: "40.00", method: "WISE", wiseEmail: "bad@w.com" },
      { id: "pOk", creatorId: "cOk", amount: "50.00", method: "WISE", wiseEmail: "ok@w.com" },
    ]);
    // The G1 un-stamp updateMany is the FIRST prisma.$transaction? No — un-stamp is a bare
    // updateMany. The claim runs inside $transaction. Fail the claim tx for pBad only.
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => {
        // Peek at what the callback claims by wiring a probe updateMany.
        return fn(mockPrisma);
      },
    );
    let firstClaim = true;
    mockPrisma.payment.updateMany.mockImplementation(
      async (arg: { data?: { status?: string } }) => {
        if (arg.data?.status === "SENT") {
          if (firstClaim) {
            firstClaim = false;
            throw new Error("deadlock detected");
          }
          return { count: 1 };
        }
        return { count: 1 }; // the revert updateMany
      },
    );

    await expect(runWiseBatchPayout({ payCycleId: "cycle-1" })).resolves.toBeUndefined();

    // The second creator's send still fired despite the first's claim-tx throw.
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(
      (mockSendWisePayout.mock.calls[0][1] as { paymentId: string }).paymentId,
    ).toBe("pOk");
  });
});

/**
 * The automatic batch lane, like the manual one, must hand the rail each
 * creator's own delivery currency — otherwise a creator who set one still gets
 * paid USD whenever their cycle closes automatically, which is most of the time.
 */
describe("wise-batch — per-creator payout currency", () => {
  /** The `WisePayoutInput` the batch built for a given payment id. */
  function inputFor(paymentId: string): Record<string, unknown> | undefined {
    const call = mockSendWisePayout.mock.calls.find(
      (c) => (c[1] as { paymentId?: string }).paymentId === paymentId,
    );
    return call?.[1] as Record<string, unknown> | undefined;
  }

  it("passes each creator's stored currency, independently, in one batch", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100", method: "WISE", wiseEmail: "a@w.com", payoutCurrency: "PHP" },
      { id: "p2", creatorId: "c2", amount: "200", method: "WISE", wiseEmail: "b@w.com", payoutCurrency: "JPY" },
      // No currency: the creator everyone is today.
      { id: "p3", creatorId: "c3", amount: "300", method: "WISE", wiseEmail: "c@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(inputFor("p1")?.targetCurrency).toBe("PHP");
    expect(inputFor("p2")?.targetCurrency).toBe("JPY");
    // One creator's choice must never leak onto another's send.
    expect(inputFor("p3")?.targetCurrency).toBeUndefined();
  });

  it("a creator with no stored currency gets the byte-identical legacy input", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100", method: "WISE", wiseEmail: "a@w.com", name: "Ana" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // Exact equality — a stray key or a defaulted "USD" would fail here.
    expect(inputFor("p1")).toEqual({
      paymentId: "p1",
      recipientEmail: "a@w.com",
      recipientName: "Ana",
      amount: 100,
      currency: "USD",
      targetCurrency: undefined,
    });
  });

  it("keeps the USD debit — and therefore the balance pre-flight — unchanged", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100", method: "WISE", wiseEmail: "a@w.com", payoutCurrency: "PHP" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The obligation is the USD amount: a non-USD delivery currency must not
    // change what we debit, nor what the all-or-nothing reservation reserves.
    expect(inputFor("p1")?.currency).toBe("USD");
    expect(inputFor("p1")?.amount).toBe(100);
    expect(mockAcquireReservation.mock.calls[0][0]).toMatchObject({
      amountCents: 10_000,
    });
  });

  it("a currency choice does not change WHO the batch considers eligible", async () => {
    // Eligibility feeds the close-confirm digest; making it currency-dependent
    // would silently change which rows an already-previewed close may pay.
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100", method: "WISE", wiseEmail: "a@w.com", payoutCurrency: "EUR" },
      { id: "p2", creatorId: "c2", amount: "200", method: "WISE", wiseEmail: "b@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(2);
    // EUR is refused at save time and, if it somehow persisted, by the rail's
    // live account-requirements probe — never by silently dropping the creator.
    expect(inputFor("p1")?.targetCurrency).toBe("EUR");
  });
});
