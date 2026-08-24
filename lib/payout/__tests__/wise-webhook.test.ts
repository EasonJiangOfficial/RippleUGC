/**
 * Integration tests for `lib/payout/wise-webhook.ts` — signature verification
 * and the event dispatcher.
 *
 * Mocks: Prisma, `@/lib/notification-service`, and `node:crypto`
 * `createVerify`. The goal is to prove that:
 *   - terminal state changes update the Payment
 *   - duplicate deliveries are a no-op
 *   - CONFIRMED payments don't regress to FAILED
 *   - unknown transfer IDs are ignored safely
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────

const store = vi.hoisted(() => ({
  payments: new Map<string, Record<string, unknown>>(),
  transactions: new Map<string, Record<string, unknown>>(),
}));

function matchesStatus(
  actual: string,
  filter: { in?: string[]; notIn?: string[] } | string | undefined,
): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "string") return actual === filter;
  if (filter.in) return filter.in.includes(actual);
  if (filter.notIn) return !filter.notIn.includes(actual);
  return true;
}

const mockPrisma = vi.hoisted(() => {
  const tx = {
    paymentTransaction: {
      findUnique: vi.fn(async ({ where }: any) => {
        return store.transactions.get(where.paymentId) ?? null;
      }),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        if (store.transactions.has(where.paymentId)) {
          const existing = store.transactions.get(where.paymentId)!;
          const merged = { ...existing, ...update };
          store.transactions.set(where.paymentId, merged);
          return merged;
        }
        const rec = { ...create };
        store.transactions.set(where.paymentId, rec);
        return rec;
      }),
    },
    payment: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = store.payments.get(where.id);
        if (!row) return { count: 0 };
        if (!matchesStatus(row.status as string, where.status)) {
          return { count: 0 };
        }
        store.payments.set(where.id, { ...row, ...data });
        return { count: 1 };
      }),
      // G9(5): the post-CONFIRM reversal path re-reads the row's CURRENT status
      // INSIDE the transaction so the reversal intent is durable with the dedup.
      findUnique: vi.fn(async ({ where }: any) => store.payments.get(where.id) ?? null),
    },
  };
  return {
    __tx: tx,
    payment: {
      findFirst: vi.fn(),
      // Codex G5(a): the post-CONFIRM reversal path re-reads the row's CURRENT
      // status. Reflect the in-memory store so it sees post-transaction state.
      findUnique: vi.fn(async ({ where }: any) => store.payments.get(where.id) ?? null),
    },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>, _opts?: unknown) => {
      return fn(tx);
    }),
  };
});

const mockCreateNotification = vi.hoisted(() => vi.fn());
const mockRecordAlert = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));

const mockCryptoVerify = vi.hoisted(() => ({
  update: vi.fn(),
  end: vi.fn(),
  verify: vi.fn(),
}));

const mockCreateVerify = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: mockCreateNotification,
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

vi.mock("node:crypto", async () => {
  const actual = await vi.importActual<typeof import("node:crypto")>("node:crypto");
  return {
    ...actual,
    default: { ...actual, createVerify: mockCreateVerify },
    createVerify: mockCreateVerify,
  };
});

// ── Import under test (after mocks) ────────────────────────────────────────
import {
  handleWiseWebhookEvent,
  verifyWiseSignature,
  mapWiseStateToPaymentStatus,
  isWiseReversalState,
} from "@/lib/payout/wise-webhook";

// F9 — direct unit tests for the pure state classifiers. These pin the exact
// terminal-vs-non-terminal split the webhook + poll backstop rely on.
describe("F9 — mapWiseStateToPaymentStatus / isWiseReversalState (pure)", () => {
  it("bounced_back is NON-terminal → SENT (not FAILED)", () => {
    expect(mapWiseStateToPaymentStatus("bounced_back")).toBe("SENT");
  });

  it("only funds_refunded / cancelled / charged_back are terminal FAILED", () => {
    expect(mapWiseStateToPaymentStatus("funds_refunded")).toBe("FAILED");
    expect(mapWiseStateToPaymentStatus("cancelled")).toBe("FAILED");
    expect(mapWiseStateToPaymentStatus("charged_back")).toBe("FAILED");
  });

  it("outgoing_payment_sent → CONFIRMED; unknown → null", () => {
    expect(mapWiseStateToPaymentStatus("outgoing_payment_sent")).toBe("CONFIRMED");
    expect(mapWiseStateToPaymentStatus("some_unknown_state")).toBeNull();
  });

  it("isWiseReversalState covers the money-came-back states (incl. bounced_back) but not delivery/progress states", () => {
    expect(isWiseReversalState("bounced_back")).toBe(true);
    expect(isWiseReversalState("funds_refunded")).toBe(true);
    expect(isWiseReversalState("charged_back")).toBe(true);
    expect(isWiseReversalState("outgoing_payment_sent")).toBe(false);
    expect(isWiseReversalState("processing")).toBe(false);
  });
});

// ── Helpers ────────────────────────────────────────────────────────────────

interface StateChangeOpts {
  transferId?: number | string;
  state: string;
  deliveryId?: string;
}

function stateChangeEvent(opts: StateChangeOpts) {
  return {
    event_type: "transfers#state-change" as const,
    data: {
      resource: {
        id: opts.transferId ?? 5555,
        type: "transfer",
        profile_id: 123,
      },
      current_state: opts.state,
    },
  };
}

function paymentFixture(overrides: Partial<Record<string, unknown>> = {}) {
  const transactionOverride = overrides.transaction as
    | { paymentId: string; webhookEvents: unknown[] }
    | undefined;
  const { transaction: _t, ...paymentFields } = overrides;
  const payment = {
    id: "payment-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    provider: "WISE",
    status: "SENT",
    amount: 100,
    currency: "USD",
    providerPayoutId: "5555",
    confirmedAt: null,
    ...paymentFields,
  };
  // Seed in-memory store so updateMany + findUnique on paymentTransaction
  // reflect the fixture.
  store.payments.set(payment.id as string, { ...payment });
  store.transactions.set(payment.id as string, {
    paymentId: payment.id,
    webhookEvents: transactionOverride?.webhookEvents ?? [],
  });
  return payment;
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("handleWiseWebhookEvent — transfers#state-change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  it("outgoing_payment_sent → Payment.status = CONFIRMED", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "outgoing_payment_sent" }),
      { deliveryId: "d-1" },
    );

    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "payment-1" }),
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "creator-1",
        type: "PAYMENT_CONFIRMED",
      }),
    );
  });

  it("funds_refunded → FAILED", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "funds_refunded" }),
      { deliveryId: "d-2" },
    );
    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("refunded (FAILED) payment is NOT re-confirmed by a delayed outgoing_payment_sent", async () => {
    // funds_refunded already marked this payment FAILED (terminal). An
    // out-of-order outgoing_payment_sent must NOT credit money never sent.
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({ status: "FAILED" }),
    );
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "outgoing_payment_sent" }),
      { deliveryId: "d-refund-race" },
    );
    // The FAILED row stays FAILED (CONFIRMED predicate excludes FAILED) …
    expect(store.payments.get("payment-1")?.status).toBe("FAILED");
    // … and no PAYMENT_CONFIRMED notification fires.
    expect(mockCreateNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYMENT_CONFIRMED" }),
    );
  });

  it("cancelled → FAILED", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "cancelled" }),
      { deliveryId: "d-3" },
    );
    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("F9: bounced_back → SENT (NON-terminal — a bounce can still deliver or later reverse; never terminal FAILED)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "bounced_back" }),
      { deliveryId: "d-4" },
    );
    // Non-terminal: the state update targets SENT, never terminal FAILED.
    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT" }),
      }),
    );
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("charged_back → FAILED", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "charged_back" }),
      { deliveryId: "d-5" },
    );
    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("processing (transient) → leaves status as SENT, no notification", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture({ status: "SENT" }));

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "processing" }),
      { deliveryId: "d-6" },
    );

    // Transaction record upserted. The SENT→SENT transition is guarded by
    // `status: { notIn: ["CONFIRMED", "FAILED", "SENT"] }`, so updateMany
    // returns count=0 and no notification fires.
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("balances#update → ignored, no throw", async () => {
    await expect(
      handleWiseWebhookEvent({ event_type: "balances#update", data: {} }, {}),
    ).resolves.toBeUndefined();

    expect(mockPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
  });

  it("Codex F6: a no-match (unrelated / pre-persist transfer) resolves benignly — no update, no throw (route still 200s)", async () => {
    // No Payment seeded → findFirst returns null (the brand's own unrelated Wise
    // transfer, or an event that beat providerPayoutId persistence).
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    await expect(
      handleWiseWebhookEvent(
        stateChangeEvent({ state: "outgoing_payment_sent" }),
        { deliveryId: "no-match-1" },
      ),
    ).resolves.toBeUndefined();

    // Never mutates and never throws → the route returns 200; Wise won't retry-storm
    // and disable the endpoint. The track backstop recovers a genuinely-ours row.
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("duplicate delivery ID → no-op (no update, no upsert)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({
        transaction: {
          paymentId: "payment-1",
          webhookEvents: [{ deliveryId: "dup-1" }],
        },
      }),
    );

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "outgoing_payment_sent" }),
      { deliveryId: "dup-1" },
    );

    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("terminal state protection: CONFIRMED payment stays CONFIRMED on funds_refunded (Codex G5(a): now ALSO alerts + notifies the brand)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({ status: "CONFIRMED" }),
    );

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "funds_refunded" }),
      { deliveryId: "d-7" },
    );

    // Transaction log is always recorded. updateMany runs but with
    // `status: { notIn: ["CONFIRMED", "FAILED"] }`, so count=0 and the
    // stored Payment stays CONFIRMED (protection intact).
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
    // Codex G5(a): a post-CONFIRM reversal is no longer SILENT — the brand is
    // notified and a REVERSED_POST_CONFIRM alert fires (money-return remediation).
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "WISE_PAYOUT_REVERSED_POST_CONFIRM" }),
    );
  });

  it("terminal state protection: FAILED stays FAILED on delayed processing state", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({ status: "FAILED" }),
    );

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "processing" }),
      { deliveryId: "d-7b" },
    );

    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("FAILED");
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("allows FAILED → CONFIRMED recovery if Wise retroactively delivers success", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({ status: "FAILED" }),
    );

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "outgoing_payment_sent" }),
      { deliveryId: "d-7c" },
    );

    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CONFIRMED" }),
      }),
    );
  });

  it("unknown transfer ID → no-op, no throw", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    await expect(
      handleWiseWebhookEvent(
        stateChangeEvent({ transferId: 9999, state: "outgoing_payment_sent" }),
        { deliveryId: "d-unknown" },
      ),
    ).resolves.toBeUndefined();

    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.paymentTransaction.upsert).not.toHaveBeenCalled();
  });

  it("looks up Payment by providerPayoutId=transferId (plus transaction fallback)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());

    await handleWiseWebhookEvent(
      stateChangeEvent({ transferId: 5555, state: "outgoing_payment_sent" }),
      { deliveryId: "d-look" },
    );

    expect(mockPrisma.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          provider: "WISE",
          OR: expect.arrayContaining([
            { providerPayoutId: "5555" },
            { transaction: { providerPayoutId: "5555" } },
          ]),
        }),
      }),
    );
  });
});

// Codex G5(F5): reversal-class states on an ALREADY-CONFIRMED payment, plus the new
// transfers#payout-failure / transfers#refund events. Alert-only — NEVER mutate status.
describe("handleWiseWebhookEvent — G5 post-CONFIRM reversals + failure/refund events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  function genericEvent(eventType: string, transferId: number | string = 5555) {
    return {
      event_type: eventType,
      data: { resource: { id: transferId, type: "transfer" } },
    };
  }

  it.each(["bounced_back", "funds_refunded", "charged_back"])(
    "%s on an already-CONFIRMED payment → REVERSED_POST_CONFIRM alert + brand notice, row STAYS CONFIRMED",
    async (state) => {
      mockPrisma.payment.findFirst.mockResolvedValue(
        paymentFixture({ status: "CONFIRMED" }),
      );

      await handleWiseWebhookEvent(stateChangeEvent({ state }), {
        deliveryId: `rev-${state}`,
      });

      // Row is NOT mutated — the FAILED guard leaves CONFIRMED untouched.
      expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
      const alerts = mockRecordAlert.mock.calls.filter(
        (c) => (c[0] as { code: string }).code === "WISE_PAYOUT_REVERSED_POST_CONFIRM",
      );
      expect(alerts).toHaveLength(1);
      expect(alerts[0][0]).toMatchObject({
        severity: "CRITICAL",
        entityType: "payment",
        entityId: "payment-1",
      });
      // Brand notified of the reversal.
      expect(mockCreateNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
      );
    },
  );

  it("F9: pre-CONFIRMED bounced_back (row already SENT) STAYS SENT — non-terminal, NO failure, NO post-confirm alert", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture({ status: "SENT" }));

    await handleWiseWebhookEvent(stateChangeEvent({ state: "bounced_back" }), {
      deliveryId: "pre-confirm-bounce",
    });

    // F9 fix: bounced_back is NON-terminal. A row already SENT is not flipped to
    // FAILED (the old false-FAILED / duplicate-pay risk) — it stays SENT so a later
    // delivered/refund webhook (or the track/backstop poll) resolves the real outcome.
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
    // Nothing failed → no brand PAYMENT_FAILED notice.
    expect(mockCreateNotification).not.toHaveBeenCalled();
    // Not CONFIRMED → the post-confirm reversal alert must NOT fire either.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("transfers#payout-failure matched by transferId → alert + brand notice, NO status mutation", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture({ status: "SENT" }));

    await handleWiseWebhookEvent(genericEvent("transfers#payout-failure"), {
      deliveryId: "pf-1",
    });

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "WISE_PAYOUT_FAILURE_EVENT", entityId: "payment-1" }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1" }),
    );
    // Alert-only — never opens the status transaction.
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
  });

  it("transfers#refund matched by transferId → alert + brand notice, NO status mutation", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture({ status: "CONFIRMED" }));

    await handleWiseWebhookEvent(genericEvent("transfers#refund"), {
      deliveryId: "rf-1",
    });

    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "WISE_PAYOUT_FAILURE_EVENT" }),
    );
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED"); // untouched
  });

  it("transfers#payout-failure with an UNMATCHED transferId → clean no-op (no alert, no notice, no throw)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    await expect(
      handleWiseWebhookEvent(genericEvent("transfers#payout-failure", 9999), {
        deliveryId: "pf-unmatched",
      }),
    ).resolves.toBeUndefined();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

// Codex G6(F6): infra failures PROPAGATE (route → 500 → Wise redelivers); business
// no-ops resolve (→ 200); redelivery is idempotent.
describe("handleWiseWebhookEvent — G6 durability + idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  it("a DB failure during processing PROPAGATES (handler rethrows → route 500)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    // The status transaction throws (infra/DB failure).
    mockPrisma.$transaction.mockImplementationOnce(async () => {
      throw new Error("db connection lost");
    });

    await expect(
      handleWiseWebhookEvent(stateChangeEvent({ state: "outgoing_payment_sent" }), {
        deliveryId: "infra-1",
      }),
    ).rejects.toThrow(/db connection lost/);
  });

  it("an unknown event type is a business no-op → resolves, no throw, no alert", async () => {
    await expect(
      handleWiseWebhookEvent({ event_type: "transfers#totally-unknown", data: {} }, {
        deliveryId: "unknown-1",
      }),
    ).resolves.toBeUndefined();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
  });

  it("the SAME event delivered twice → exactly ONE transition + ONE notification (idempotent)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture({ status: "SENT" }));

    await handleWiseWebhookEvent(stateChangeEvent({ state: "outgoing_payment_sent" }), {
      deliveryId: "same-delivery",
    });
    await handleWiseWebhookEvent(stateChangeEvent({ state: "outgoing_payment_sent" }), {
      deliveryId: "same-delivery",
    });

    // First call did the CONFIRMED transition; the second deduped (same deliveryId).
    const confirmedTransitions = mockPrisma.__tx.payment.updateMany.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "CONFIRMED",
    );
    expect(confirmedTransitions).toHaveLength(1);
    const confirmedNotices = mockCreateNotification.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "PAYMENT_CONFIRMED",
    );
    expect(confirmedNotices).toHaveLength(1);
  });
});

describe("verifyWiseSignature", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCryptoVerify.update.mockReset();
    mockCryptoVerify.end.mockReset();
    mockCryptoVerify.verify.mockReset();
    mockCreateVerify.mockReset();
    mockCreateVerify.mockReturnValue(mockCryptoVerify);
  });

  it("returns true when the RSA verifier reports valid", () => {
    mockCryptoVerify.verify.mockReturnValue(true);

    const ok = verifyWiseSignature("raw-body", "sig-base64", "-----PEM-----");

    expect(ok).toBe(true);
    expect(mockCreateVerify).toHaveBeenCalledWith("RSA-SHA256");
    expect(mockCryptoVerify.update).toHaveBeenCalledWith("raw-body");
    expect(mockCryptoVerify.end).toHaveBeenCalled();
  });

  it("returns false when the RSA verifier reports invalid", () => {
    mockCryptoVerify.verify.mockReturnValue(false);

    const ok = verifyWiseSignature("raw-body", "sig-base64", "-----PEM-----");

    expect(ok).toBe(false);
  });

  it("returns false when signature header is empty", () => {
    const ok = verifyWiseSignature("raw-body", "", "-----PEM-----");
    expect(ok).toBe(false);
  });

  it("returns false when public key is empty", () => {
    const ok = verifyWiseSignature("raw-body", "sig", "");
    expect(ok).toBe(false);
  });
});
