/**
 * Wise batch payout orchestration — seam-level tests against a DB-shaped prisma
 * mock, with the Wise HTTP client (sendWisePayout / balance / transfer status)
 * mocked. Negative-heavy: pre-flight short-circuit, skip vs fail, per-creator
 * isolation, idempotent re-run, the providerPayoutId persist, and the strand/track
 * observers.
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
const mockGetTransferStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayout: (...a: unknown[]) => mockSendWisePayout(...a),
  getWiseAvailableBalance: (...a: unknown[]) => mockGetBalance(...a),
  getWiseTransferStatus: (...a: unknown[]) => mockGetTransferStatus(...a),
}));

// Real state mapper (pure) — but avoid loading the webhook's prisma graph. F9:
// bounced_back is NON-terminal (→ SENT); only funds_refunded/cancelled/charged_back
// are terminal FAILED. isWiseReversalState (used by the F9 CONFIRMED-reversal
// backstop) classifies the money-came-back states.
vi.mock("@/lib/payout/wise-webhook", () => ({
  mapWiseStateToPaymentStatus: (state: string) =>
    state === "outgoing_payment_sent"
      ? "CONFIRMED"
      : ["funds_refunded", "cancelled", "charged_back"].includes(state)
        ? "FAILED"
        : state === "bounced_back"
          ? "SENT"
          : null,
  isWiseReversalState: (state: string) =>
    ["bounced_back", "funds_refunded", "charged_back"].includes(state),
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
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

// Codex G2(F7): the batch rechecks the Wise kill switch FRESH at run start.
const mockGetWisePayoutsEnabled = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => true),
);
vi.mock("@/lib/site-settings", () => ({
  getWisePayoutsEnabled: (...a: unknown[]) => mockGetWisePayoutsEnabled(...a),
}));

const mockAcquireBoundaryLock = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => undefined),
);
vi.mock("@/lib/pay-cycle-boundary-lock", () => ({
  acquirePayCycleBoundaryLock: (...a: unknown[]) => mockAcquireBoundaryLock(...a),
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

import {
  runWiseBatchPayout,
  runWiseBatchTracking,
  runWiseConfirmedReversalBackstop,
  runWiseBatchStrandObserver,
  runWiseBatchSentNoIdSweep,
} from "@/lib/payout/wise-batch";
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
        details: JSON.stringify(s.wiseEmail ? { wiseEmail: s.wiseEmail } : {}),
      };
    },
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
    // K-2: the batch now fails closed unless the durable route is WISE_BATCH. Every
    // existing happy-path test is a genuine Wise-batch cycle.
    payoutRoute: "WISE_BATCH",
  });
  mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 }); // claim wins by default
  mockPrisma.payment.update.mockResolvedValue({});
  mockPrisma.paymentTransaction.upsert.mockResolvedValue({});
  mockSendWisePayout.mockResolvedValue({
    ok: true,
    transferId: 5001,
    quoteId: "q1",
    recipientId: 7,
  });
  mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 1_000_000 });
  mockGetWisePayoutsEnabled.mockResolvedValue(true); // kill switch ON by default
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
      // Even with genuinely Wise-eligible rows present, the boundary must refuse.
      wireRows([
        { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
      ]);

      await runWiseBatchPayout({ payCycleId: "cycle-1" });

      // ZERO Wise calls, ZERO balance read, ZERO payment writes (no un-stamp, no claim, no send).
      expect(mockSendWisePayout).not.toHaveBeenCalled();
      expect(mockGetBalance).not.toHaveBeenCalled();
      expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.payment.update).not.toHaveBeenCalled();
      // An ERROR alert names the refused route.
      const alert = mockRecordAlert.mock.calls.find(
        (c) => (c[0] as { code?: string }).code === "WISE_BATCH_KILLED_BY_SWITCH",
      );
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
    // Default findUnique is payoutRoute WISE_BATCH.
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    // No refusal alert fired.
    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code === "WISE_BATCH_KILLED_BY_SWITCH",
      ),
    ).toHaveLength(0);
  });
});

describe("runWiseBatchPayout — F-P5 immutable close-time eligibility", () => {
  it("test7: the batch resolves + claims on wiseEligibleAtClose (immutable), NOT mutable provider — a row NOT eligible at close (later stamped provider=WISE by a manual attempt + PATCHed back to PENDING) is NEVER swept into the batch, while an eligible-at-close row IS still retried (mutation-smoke C: revert to provider-only → RED)", async () => {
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
    // Simulate the DB: the resolve query is expected to gate on the IMMUTABLE flag. Only when the
    // WHERE carries wiseEligibleAtClose:true does the excluded manual row drop out — a provider-only
    // query (the pre-P bug / mutation-smoke C) would return BOTH and sweep the manual row in.
    mockPrisma.payment.findMany.mockImplementation(
      async (args: { where?: { wiseEligibleAtClose?: unknown } }) => {
        const w = args?.where ?? {};
        return w.wiseEligibleAtClose === true
          ? [eligibleAtClose]
          : [eligibleAtClose, postCloseManual];
      },
    );
    // BOTH creators have a valid WISE method+email — so the ONLY thing that can exclude the
    // manual row is the wiseEligibleAtClose gate, not the method/email re-check.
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

    // Only the eligible-at-close creator is paid; the post-close manual row is never swept in.
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(
      (mockSendWisePayout.mock.calls[0][1] as { paymentId: string }).paymentId,
    ).toBe("p_elig");
    // The resolve query gates on the IMMUTABLE close-time flag (+ provider for mutual-exclusion).
    expect(mockPrisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          provider: "WISE",
          wiseEligibleAtClose: true,
          status: { in: ["PENDING", "APPROVED"] },
        }),
      }),
    );
    // The atomic PENDING→SENT claim ALSO re-affirms the immutable gate.
    const claim = mockPrisma.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "SENT",
    );
    expect(claim).toBeDefined();
    expect(
      (claim![0] as { where: { wiseEligibleAtClose?: unknown } }).where
        .wiseEligibleAtClose,
    ).toBe(true);
  });

  it("test7 (retry still works): an eligible-at-close row left PENDING by a short-balance first run is re-resolved on the immutable flag and paid on retry", async () => {
    // A row that WAS eligible at close (wiseEligibleAtClose:true) is still returned by the resolve
    // query on a retry run — the immutable flag is never cleared by a failed/short first attempt.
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

describe("runWiseBatchPayout — balance pre-flight (all-or-nothing)", () => {
  it("short balance → sends NOTHING, claims NOTHING, alerts the brand to top up", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 50 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // No SENT-CLAIM happened — the eligible row stays PENDING. (The G1 un-stamp
    // updateMany may fire, but it reverts provider→null, never flips status→SENT.)
    const sentClaims = mockPrisma.payment.updateMany.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "SENT",
    );
    expect(sentClaims).toHaveLength(0);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "brand-1",
        title: "Top up your Wise balance",
      }),
    );
    // Codex G4(F2): the dead-end "re-close the cycle" copy is GONE (impossible — the
    // close route 400s a non-OPEN cycle); it points to the retry action instead.
    const topUp = mockCreateNotification.mock.calls.find(
      (c) => (c[0] as { title: string }).title === "Top up your Wise balance",
    )!;
    expect((topUp[0] as { body: string }).body).not.toMatch(/re-close/i);
    expect((topUp[0] as { body: string }).body).toMatch(/retry/i);
  });

  it("unknown balance (probe failed) → fails CLOSED: sends nothing", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "10.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: false, error: "Unable to read Wise balance" });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", title: "Top up your Wise balance" }),
    );
  });

  it("balance EXACTLY equal to total → proceeds (boundary)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 100 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
  });
});

describe("runWiseBatchPayout — eligibility + payout", () => {
  it("I-2: the batch loads ONLY the FROZEN provider=WISE rows — never provider=null (a creator switching to Wise AFTER close can't inflate the batch)", async () => {
    wireRows([
      { id: "p1", creatorId: "c1", amount: "100.00", method: "WISE", wiseEmail: "c1@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The eligibility query is scoped to the close-time frozen sentinel set only.
    const call = mockPrisma.payment.findMany.mock.calls[0][0] as {
      where: { payCycleId: string; status: unknown; provider: unknown; OR?: unknown };
    };
    expect(call.where.payCycleId).toBe("cycle-1");
    expect(call.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    expect(call.where.provider).toBe("WISE");
    // The pre-I `OR: [{provider: null}, {provider: WISE}]` — which pulled newly-Wise
    // provider=null rows into the batch — is GONE.
    expect(call.where.OR).toBeUndefined();
  });

  it("skips a non-WISE creator (left PENDING) while paying the WISE creator in the same cycle", async () => {
    wireRows([
      { id: "pA", creatorId: "cA", amount: "40.00", method: "PAYPAL", wiseEmail: "a@w.com" },
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(mockSendWisePayout).toHaveBeenCalledWith(
      "brand-1",
      expect.objectContaining({ paymentId: "pB", recipientEmail: "b@w.com" }),
      // Codex F3(a): the batch now passes an onTransferCreated persist hook.
      expect.objectContaining({ onTransferCreated: expect.any(Function) }),
    );
    // The skipped creator's row was never claimed.
    const claimedIds = mockPrisma.payment.updateMany.mock.calls.map(
      (c) => (c[0] as { where: { id: string } }).where.id,
    );
    expect(claimedIds).toContain("pB");
    expect(claimedIds).not.toContain("pA");
  });

  it("skips a WISE creator missing a wiseEmail (left PENDING)", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE" /* no wiseEmail */ },
    ]);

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

  it("persists providerPayoutId = the exact transferId and writes a PaymentTransaction", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 918273,
      quoteId: "q9",
      recipientId: 3,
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
    // Creator notified their payout is on the way.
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

    // The boundary lock was acquired inside the claim tx with the campaign key,
    // exactly like the manual Wise Pay-Now lane. The updateMany (balance re-read
    // sits before it) still fired to actually claim the row.
    expect(mockAcquireBoundaryLock).toHaveBeenCalledWith(
      expect.anything(),
      "camp-9",
    );
    const claimedIds = mockPrisma.payment.updateMany.mock.calls.map(
      (c) => (c[0] as { where: { id: string } }).where.id,
    );
    expect(claimedIds).toContain("pB");
  });

  it("per-creator failure isolation: creator B fails → FAILED + brand notice, creator C still paid", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
      { id: "pC", creatorId: "cC", amount: "70.00", method: "WISE", wiseEmail: "c@w.com" },
    ]);
    mockSendWisePayout.mockImplementation(async (_brand: string, input: { paymentId: string }) =>
      input.paymentId === "pB"
        ? { ok: false, error: "Wise recipient rejected" }
        : { ok: true, transferId: 4242, quoteId: "q", recipientId: 1 },
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // B: FAILED + brand notified.
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pB" },
        data: expect.objectContaining({ status: "FAILED", failureReason: "Wise recipient rejected" }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
    // C: still paid despite B's failure.
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pC" },
        data: expect.objectContaining({ providerPayoutId: "4242" }),
      }),
    );
  });

  it("P-6: an onTransferCreated-persist throw returns { ok:false, transferId } with NO fundingOutcome → the FAILED Payment PERSISTS providerPayoutId, and payoutRowDisabledReason then DISABLES retry (a live Wise transfer exists)", async () => {
    wireRows([
      { id: "pThrow", creatorId: "cT", amount: "80.00", method: "WISE", wiseEmail: "t@w.com" },
    ]);
    // sendWisePayout's onTransferCreated-throw branch: the transfer was CREATED at Wise
    // (transferId set) but the pre-fund id-persist hook threw, so it returns ok:false WITH the
    // transferId and NO fundingOutcome — falling through to the batch's FAILED branch.
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Failed to persist Wise transferId before funding",
      transferId: 77777,
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // The FAILED Payment now carries the providerPayoutId (P-6 — previously omitted). Mutation-
    // smoke: drop the conditional providerPayoutId from the FAILED-branch Payment.update → RED.
    const failedUpdate = mockPrisma.payment.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "pThrow",
    );
    expect(failedUpdate).toBeDefined();
    expect(failedUpdate![0]).toEqual(
      expect.objectContaining({
        where: { id: "pThrow" },
        data: expect.objectContaining({
          status: "FAILED",
          providerPayoutId: "77777",
        }),
      }),
    );
    // End-to-end: with the id now on the Payment row, the brand's retry action is DISABLED
    // (a blind retry would double-send a transfer that already reached Wise).
    expect(
      payoutRowDisabledReason({
        status: "FAILED",
        provider: "WISE",
        providerPayoutId: "77777",
      }),
    ).not.toBeNull();
  });

  it("P-6: a genuine pre-create failure (ok:false, NO transferId) leaves providerPayoutId NULL on the FAILED Payment → payoutRowDisabledReason still ALLOWS retry (nothing reached Wise)", async () => {
    wireRows([
      { id: "pNoId", creatorId: "cN", amount: "80.00", method: "WISE", wiseEmail: "n@w.com" },
    ]);
    // A create-time failure (quote/recipient/create rejected) returns NO transferId.
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Wise recipient rejected",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    const failedUpdate = mockPrisma.payment.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "pNoId",
    );
    expect(failedUpdate).toBeDefined();
    // No transferId → providerPayoutId is NOT written (stays null on the row).
    const data = (failedUpdate![0] as { data: Record<string, unknown> }).data;
    expect(data.status).toBe("FAILED");
    expect("providerPayoutId" in data).toBe(false);
    // End-to-end: a FAILED Wise row without an id never touched Wise → retry stays ALLOWED.
    expect(
      payoutRowDisabledReason({
        status: "FAILED",
        provider: "WISE",
        providerPayoutId: null,
      }),
    ).toBeNull();
  });

  it("idempotent re-run: an already-claimed row (updateMany count 0) is NOT sent again", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 }); // lost the claim (already SENT)

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("concurrent manual Pay-Now vs batch: the batch loses the claim → sends nothing (single winner)", async () => {
    wireRows([
      { id: "pB", creatorId: "cB", amount: "60.00", method: "WISE", wiseEmail: "b@w.com" },
    ]);
    // The manual lane already flipped the row SENT — the batch's atomic claim matches 0.
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // K-3: the CLAIM predicate is now status + provider=WISE ONLY (the `OR provider:null`
    // was dropped). (Find the SENT-claim call specifically — the G1 un-stamp updateMany runs first.)
    const claim = mockPrisma.payment.updateMany.mock.calls
      .map(
        (c) =>
          c[0] as {
            where: { status: unknown; provider?: unknown; OR?: unknown };
            data: { status?: string };
          },
      )
      .find((arg) => arg.data?.status === "SENT")!;
    expect(claim).toBeDefined();
    expect(claim.where.status).toEqual({ in: ["PENDING", "APPROVED"] });
    // Tightened: exactly provider=WISE, and NO provider-null OR branch.
    expect(claim.where.provider).toBe("WISE");
    expect(claim.where.OR).toBeUndefined();
    expect(claim.data.status).toBe("SENT");
  });

  it("deleted cycle (findUnique null) → no-op, no sends", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);

    await runWiseBatchPayout({ payCycleId: "gone" });

    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });
});

// Codex G1(F1): the batch must UN-STAMP ineligible sentinel-WISE rows so a
// non-Wise creator stays payable by their own lane. Helper to read the revert call.
function revertCalls() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: Record<string, unknown>; data: { provider?: unknown } })
    .filter((arg) => arg.data?.provider === null);
}
function sentClaimCalls() {
  return mockPrisma.payment.updateMany.mock.calls
    .map((c) => c[0] as { where: { id?: unknown }; data: { status?: string } })
    .filter((arg) => arg.data?.status === "SENT");
}

describe("runWiseBatchPayout — G1 un-stamp ineligible rows", () => {
  it("mixed roster: pays the WISE-eligible creator, reverts PAYPAL + no-email rows to provider=null, never reverts the eligible row", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
      { id: "pWN", creatorId: "cWN", amount: "20.00", method: "WISE" /* no email */ },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // Only the eligible WISE row is sent.
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(mockSendWisePayout).toHaveBeenCalledWith(
      "brand-1",
      expect.objectContaining({ paymentId: "pW" }),
      expect.anything(),
    );
    // The revert is a guarded, CAS-style updateMany scoped to THIS cycle's WISE
    // PENDING/APPROVED rows, EXCLUDING the eligible ids (id notIn), setting provider→null.
    const reverts = revertCalls();
    expect(reverts).toHaveLength(1);
    expect(reverts[0].where).toMatchObject({
      payCycleId: "cycle-1",
      provider: "WISE",
      status: { in: ["PENDING", "APPROVED"] },
      id: { notIn: ["pW"] },
    });
    // The eligible row is EXCLUDED from the revert (its id is in notIn).
    expect((reverts[0].where.id as { notIn: string[] }).notIn).toContain("pW");
  });

  it("revert runs EVEN on an insufficient-balance abort (rows must revert regardless)", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 1 }); // short

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // The revert STILL fired before the balance short-circuit returned.
    expect(revertCalls()).toHaveLength(1);
  });

  it("all rows ineligible → reverts them all, sends nothing, no crash", async () => {
    wireRows([
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    const reverts = revertCalls();
    expect(reverts).toHaveLength(1);
    // No eligible ids → notIn is empty, so every WISE PENDING row reverts.
    expect((reverts[0].where.id as { notIn: string[] }).notIn).toEqual([]);
  });

  it("the revert is scoped to THIS cycle (payCycleId in the where) — other cycles untouched", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(revertCalls()[0].where.payCycleId).toBe("cycle-1");
  });

  it("after revert (provider=null) the PayPal Pay-Now provider guard predicate ACCEPTS the row", () => {
    // The PayPal route guard: `payment.provider && payment.provider !== "PAYPAL"` → 400.
    const paypalGuardBlocks = (provider: string | null) =>
      Boolean(provider && provider !== "PAYPAL");
    // Before revert the row is stamped WISE → the PayPal guard BLOCKS it (the bug).
    expect(paypalGuardBlocks("WISE")).toBe(true);
    // After revert provider is null → the guard PASSES (row is payable again).
    expect(paypalGuardBlocks(null)).toBe(false);
  });
});

describe("runWiseBatchPayout — G2 kill switch recheck", () => {
  it("switch OFF at execution → ZERO Wise sends, ONE kill-switch alert, NO top-up notification, eligible row not claimed", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockGetWisePayoutsEnabled.mockResolvedValue(false);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled(); // returns before the balance read
    expect(sentClaimCalls()).toHaveLength(0); // eligible row stays PENDING+WISE
    const killAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_BATCH_KILLED_BY_SWITCH",
    );
    expect(killAlerts).toHaveLength(1);
    expect(killAlerts[0][0]).toMatchObject({
      code: "WISE_BATCH_KILLED_BY_SWITCH",
      entityType: "payCycle",
      entityId: "cycle-1",
    });
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("the G1 revert still runs BEFORE the kill-switch return (ineligible rows revert regardless of the switch)", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
      { id: "pP", creatorId: "cP", amount: "30.00", method: "PAYPAL", wiseEmail: "p@w.com" },
    ]);
    mockGetWisePayoutsEnabled.mockResolvedValue(false);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(revertCalls()).toHaveLength(1);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("switch ON → normal path (creator paid)", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockGetWisePayoutsEnabled.mockResolvedValue(true);

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
  });

  it("F8-wise: flipping the switch OFF MID-BATCH (after the first send) stops the SECOND creator — only ONE send, remaining row left PENDING, kill-switch alert", async () => {
    // Two eligible Wise creators. The switch is ON through the first send, then an
    // operator flips it OFF mid-incident. Robust to the exact getWisePayoutsEnabled
    // call count: ON until the first send fires, OFF thereafter.
    wireRows([
      { id: "pW1", creatorId: "cW1", amount: "40.00", method: "WISE", wiseEmail: "w1@w.com" },
      { id: "pW2", creatorId: "cW2", amount: "35.00", method: "WISE", wiseEmail: "w2@w.com" },
    ]);
    mockGetWisePayoutsEnabled.mockImplementation(
      async () => mockSendWisePayout.mock.calls.length === 0,
    );

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // Only the FIRST creator was paid; the mid-batch OFF stopped the second.
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    // Exactly one SENT claim (the first row); the second stays PENDING+WISE for retry.
    expect(sentClaimCalls()).toHaveLength(1);
    const killAlerts = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_BATCH_KILLED_BY_SWITCH",
    );
    expect(killAlerts).toHaveLength(1);
    expect(killAlerts[0][0]).toMatchObject({
      code: "WISE_BATCH_KILLED_BY_SWITCH",
      entityType: "payCycle",
      entityId: "cycle-1",
    });
  });
});

describe("runWiseBatchPayout — G3(b) funding outcomes (batch lane)", () => {
  it("definitive REJECTED → Payment FAILED + WISE_FUND_REJECTED alert (errorCode) + NO 'on the way' creator notice", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      errorCode: "transfer.insufficient_funds",
      transferId: 9001,
      error: "Wise funding REJECTED",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    const rejected = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_FUND_REJECTED",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0][0]).toMatchObject({
      code: "WISE_FUND_REJECTED",
      entityId: "pW",
      context: expect.objectContaining({ errorCode: "transfer.insufficient_funds" }),
    });
    // Creator is NOT told the payout is on the way (no money moved).
    const onTheWay = mockCreateNotification.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "PAYMENT_SENT",
    );
    expect(onTheWay).toHaveLength(0);
  });

  it("AMBIGUOUS + transferId → row LEFT SENT (never FAILED) + indeterminate alert + NO creator notice", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 9002,
      error: "Wise request timed out",
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    // Row is NEVER flipped FAILED on an ambiguous outcome.
    const failedUpdates = mockPrisma.payment.update.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "FAILED",
    );
    expect(failedUpdates).toHaveLength(0);
    // The transferId is (defensively) persisted; status untouched → stays SENT.
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: { providerPayoutId: "9002" },
      }),
    );
    const indeterminate = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_FUND_INDETERMINATE",
    );
    expect(indeterminate).toHaveLength(1);
    expect(
      mockCreateNotification.mock.calls.filter(
        (c) => (c[0] as { type: string }).type === "PAYMENT_SENT",
      ),
    ).toHaveLength(0);
  });

  it("transfer-CREATE failure (no id) → FAILED (retryable) with NO REJECTED/indeterminate alert", async () => {
    wireRows([
      { id: "pW", creatorId: "cW", amount: "40.00", method: "WISE", wiseEmail: "w@w.com" },
    ]);
    mockSendWisePayout.mockResolvedValue({ ok: false, error: "Invalid transfer" });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pW" },
        data: expect.objectContaining({ status: "FAILED", failureReason: "Invalid transfer" }),
      }),
    );
    const codes = mockRecordAlert.mock.calls.map((c) => (c[0] as { code: string }).code);
    expect(codes).not.toContain("WISE_FUND_REJECTED");
    expect(codes).not.toContain("WISE_FUND_INDETERMINATE");
    // The brand is notified of the failure.
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
  });
});

describe("runWiseBatchPayout — G8 preflight hardening", () => {
  it("(a) a non-CLOSED (OPEN) cycle → ZERO sends, never even resolves eligibility", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue({
      id: "cycle-1",
      brandId: "brand-1",
      status: "OPEN",
      campaignId: null,
    });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("(b) cent-boundary: sub-cent amounts summing to EXACTLY the balance proceed (no float false-insufficient)", async () => {
    // 0.10 * 3 = 0.30, but 0.1+0.1+0.1 === 0.30000000000000004 in float — a float
    // compare vs a 0.30 balance would FALSELY report insufficient. Cents (10*3=30
    // <= 30) proceed. This is the mutation-proof guard for G8(b).
    wireRows([
      { id: "p1", creatorId: "c1", amount: "0.10", method: "WISE", wiseEmail: "a@w.com" },
      { id: "p2", creatorId: "c2", amount: "0.10", method: "WISE", wiseEmail: "b@w.com" },
      { id: "p3", creatorId: "c3", amount: "0.10", method: "WISE", wiseEmail: "c@w.com" },
    ]);
    mockGetBalance.mockResolvedValue({ ok: true, availableUsd: 0.3 });

    await runWiseBatchPayout({ payCycleId: "cycle-1" });

    expect(mockSendWisePayout).toHaveBeenCalledTimes(3);
  });
});

describe("runWiseBatchTracking — stale SENT reconcile backstop", () => {
  it("advances a stale SENT row to CONFIRMED when Wise reports outgoing_payment_sent", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "pB", brandId: "brand-1", providerPayoutId: "5001" },
    ]);
    mockGetTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    await runWiseBatchTracking();

    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pB", status: "SENT" },
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
  });

  it("leaves a still-in-flight transfer alone (processing → no update)", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: "pB", brandId: "brand-1", providerPayoutId: "5001" },
    ]);
    mockGetTransferStatus.mockResolvedValue({ status: "processing" });

    await runWiseBatchTracking();

    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("Codex F6: when the backstop wins CONFIRMED, it sends PAYMENT_CONFIRMED exactly once", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      {
        id: "pB",
        brandId: "brand-1",
        creatorId: "cB",
        providerPayoutId: "5001",
        amount: dec("60.00"),
        currency: "USD",
      },
    ]);
    mockGetTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 }); // backstop wins

    await runWiseBatchTracking();

    const confirmed = mockCreateNotification.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "PAYMENT_CONFIRMED",
    );
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0][0]).toMatchObject({ userId: "cB", type: "PAYMENT_CONFIRMED" });
  });

  it("Codex F6: when the webhook already advanced the row (count 0), the backstop sends NO duplicate", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      {
        id: "pB",
        brandId: "brand-1",
        creatorId: "cB",
        providerPayoutId: "5001",
        amount: dec("60.00"),
        currency: "USD",
      },
    ]);
    mockGetTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 0 }); // webhook already won

    await runWiseBatchTracking();

    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchTracking — stuck non-terminal (SENT + id-set, unfunded/wedged)", () => {
  const stuckRow = (over: Partial<Record<string, unknown>> = {}) => ({
    id: "pStuck",
    brandId: "brand-1",
    creatorId: "cB",
    providerPayoutId: "5001",
    amount: dec("60.00"),
    currency: "USD",
    payCycleId: "cycle-1",
    sentAt: new Date(Date.now() - 7 * 60 * 60 * 1000), // 7h ago (> 6h threshold)
    ...over,
  });

  it("(a) non-terminal + sentAt older than 6h → exactly ONE stuck alert, row status UNCHANGED", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([stuckRow()]);
    // incoming_payment_waiting maps to SENT (non-terminal) — the exact unfunded shape.
    mockGetTransferStatus.mockResolvedValue({ status: "incoming_payment_waiting" });

    await runWiseBatchTracking();

    const stuck = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_BATCH_SENT_STUCK_NONTERMINAL",
    );
    expect(stuck).toHaveLength(1);
    expect(stuck[0][0]).toMatchObject({
      code: "WISE_BATCH_SENT_STUCK_NONTERMINAL",
      severity: "ERROR",
      entityType: "payment",
      entityId: "pStuck",
    });
    // Alert-only: the money row is NEVER mutated on a guessed/non-terminal state.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    // Message names paymentId, transferId, and the observed Wise status.
    const msg = (stuck[0][0] as { message: string }).message;
    expect(msg).toContain("pStuck");
    expect(msg).toContain("5001");
    expect(msg).toContain("incoming_payment_waiting");
    // Context carries the machine-readable fields for the operator.
    expect((stuck[0][0] as { context: Record<string, unknown> }).context).toMatchObject({
      paymentId: "pStuck",
      transferId: 5001,
      wiseStatus: "incoming_payment_waiting",
    });
  });

  it("(b) non-terminal but sentAt younger than 6h → NO stuck alert, row untouched", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      stuckRow({ id: "pYoung", sentAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }), // 2h
    ]);
    mockGetTransferStatus.mockResolvedValue({ status: "processing" }); // non-terminal

    await runWiseBatchTracking();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("(c) terminal CONFIRMED past 6h still advances + notifies, fires NO stuck alert", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([stuckRow({ id: "pDone" })]);
    mockGetTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" }); // CONFIRMED
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runWiseBatchTracking();

    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pDone", status: "SENT" },
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "cB", type: "PAYMENT_CONFIRMED" }),
    );
    // A terminal state must never trip the stuck-non-terminal alert, even past 6h.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("(c') terminal FAILED past 6h still fails the row, fires NO stuck alert", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([stuckRow({ id: "pFail" })]);
    mockGetTransferStatus.mockResolvedValue({ status: "cancelled" }); // FAILED
    mockPrisma.payment.updateMany.mockResolvedValue({ count: 1 });

    await runWiseBatchTracking();

    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("does not alert when Wise status is unreadable (getTransferStatus null) — can't judge", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([stuckRow()]);
    mockGetTransferStatus.mockResolvedValue(null); // Wise unreachable / transfer not found

    await runWiseBatchTracking();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchSentNoIdSweep — invisible SENT/null-id strand (Codex F3(b))", () => {
  it("alerts (WISE_BATCH_SENT_NO_TRANSFER_ID) per stale SENT row with no transferId", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      {
        id: "pStuck",
        brandId: "brand-1",
        payCycleId: "cycle-1",
        sentAt: new Date("2026-07-14T00:00:00Z"),
      },
    ]);

    await runWiseBatchSentNoIdSweep();

    // The query targets SENT + WISE + providerPayoutId NULL past the threshold.
    const where = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      provider: "WISE",
      status: "SENT",
      providerPayoutId: null,
    });
    expect(where.sentAt.lt).toBeInstanceOf(Date);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_BATCH_SENT_NO_TRANSFER_ID",
        entityType: "payment",
        entityId: "pStuck",
      }),
    );
  });

  it("(d) null-id rows fire ONLY the null-id code, never WISE_BATCH_SENT_STUCK_NONTERMINAL, and never poll Wise", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      {
        id: "pNull",
        brandId: "brand-1",
        payCycleId: "cycle-1",
        sentAt: new Date("2026-07-14T00:00:00Z"),
      },
    ]);

    await runWiseBatchSentNoIdSweep();

    const codes = mockRecordAlert.mock.calls.map((c) => (c[0] as { code: string }).code);
    expect(codes).toContain("WISE_BATCH_SENT_NO_TRANSFER_ID");
    expect(codes).not.toContain("WISE_BATCH_SENT_STUCK_NONTERMINAL");
    // The null-id sweep has no transferId to look up — it never calls the Wise API.
    expect(mockGetTransferStatus).not.toHaveBeenCalled();
  });

  it("does not alert when there are no stuck rows (fresher rows are excluded by the sentAt cutoff)", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([]);

    await runWiseBatchSentNoIdSweep();

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

describe("runWiseBatchStrandObserver — CLOSED WISE cycle stuck PENDING", () => {
  it("alerts (WISE_BATCH_STRAND_DETECTED) per stranded cycle", async () => {
    mockPrisma.payCycle.findMany.mockResolvedValue([
      { id: "cycle-1", brandId: "brand-1" },
    ]);
    mockPrisma.payment.count.mockResolvedValue(3);

    await runWiseBatchStrandObserver();

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_BATCH_STRAND_DETECTED",
        entityType: "payCycle",
        entityId: "cycle-1",
      }),
    );
  });

  it("does not alert when no cycles are stranded", async () => {
    mockPrisma.payCycle.findMany.mockResolvedValue([]);

    await runWiseBatchStrandObserver();

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

// F9 — the CONFIRMED reversal poll backstop catches a MISSED post-CONFIRM reversal
// webhook: it re-polls recently-CONFIRMED Wise transfers and, on a reversal state,
// alerts + notifies the brand WITHOUT mutating the row (owner accounting decision).
describe("runWiseConfirmedReversalBackstop — F9 missed-reversal catch", () => {
  beforeEach(() => {
    mockGetTransferStatus.mockReset();
    mockPrisma.payment.findMany.mockReset();
    mockPrisma.payment.update.mockReset();
    mockPrisma.payment.updateMany.mockReset();
  });

  function confirmedRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "pay-conf-1",
      brandId: "brand-1",
      providerPayoutId: "9001",
      amount: dec("40.00"),
      currency: "USD",
      payCycleId: "cycle-1",
      ...overrides,
    };
  }

  it("a CONFIRMED transfer that Wise now reports as funds_refunded → CRITICAL alert + brand notice, and the row is NEVER mutated", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([confirmedRow()]);
    mockGetTransferStatus.mockResolvedValue({ status: "funds_refunded" });

    await runWiseConfirmedReversalBackstop();

    expect(mockGetTransferStatus).toHaveBeenCalledWith("brand-1", 9001);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "WISE_PAYOUT_REVERSED_POST_CONFIRM",
        severity: "CRITICAL",
        entityType: "payment",
        entityId: "pay-conf-1",
        context: expect.objectContaining({
          wiseStatus: "funds_refunded",
          detectedBy: "poll-backstop",
        }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
    // NEVER mutates the money row (the accounting decision is the owner's).
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("a CONFIRMED transfer still reported delivered (outgoing_payment_sent) → NO alert, NO notice", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([confirmedRow()]);
    mockGetTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    await runWiseConfirmedReversalBackstop();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("a transfer whose status probe returns null (transient) is skipped without alert or crash", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([confirmedRow()]);
    mockGetTransferStatus.mockResolvedValue(null);

    await runWiseConfirmedReversalBackstop();

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("no recently-CONFIRMED Wise transfers → no polling, no alert", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([]);

    await runWiseConfirmedReversalBackstop();

    expect(mockGetTransferStatus).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});
