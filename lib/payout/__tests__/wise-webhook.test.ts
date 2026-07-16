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
    },
  };
  return {
    __tx: tx,
    payment: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>, _opts?: unknown) => {
      return fn(tx);
    }),
  };
});

const mockCreateNotification = vi.hoisted(() => vi.fn());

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
} from "@/lib/payout/wise-webhook";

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

  it("bounced_back → FAILED", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(paymentFixture());
    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "bounced_back" }),
      { deliveryId: "d-4" },
    );
    expect(mockPrisma.__tx.payment.updateMany).toHaveBeenCalledWith(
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

  it("terminal state protection: CONFIRMED payment stays CONFIRMED on funds_refunded", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      paymentFixture({ status: "CONFIRMED" }),
    );

    await handleWiseWebhookEvent(
      stateChangeEvent({ state: "funds_refunded" }),
      { deliveryId: "d-7" },
    );

    // Transaction log is always recorded. updateMany runs but with
    // `status: { notIn: ["CONFIRMED", "FAILED"] }`, so count=0 and the
    // stored Payment stays CONFIRMED. No notification fires.
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
    expect(mockCreateNotification).not.toHaveBeenCalled();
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
