/**
 * Money-boundary edge-case tests across the payout senders + the Wise webhook
 * state machine, covering gaps the existing suites leave open:
 *
 *   - sendPayPalPayout / sendPartnerPayout: amount is wired to PayPal as a
 *     2-dp string (`.toFixed(2)`); fractional, sub-cent, and large amounts;
 *     missing batch id → ok:false.
 *   - sendWisePayout: amount sent to the quote verbatim; sub-cent amount.
 *   - Wise webhook: the SENT (non-terminal progress) transitions and the
 *     unmapped-state path that mapWiseStateToPaymentStatus returns null for,
 *     plus confirmedAt-preservation on re-confirm.
 *
 * All I/O (prisma, fetch, encrypt, notifications, crypto) is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Shared hoisted mocks ─────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: { findUnique: vi.fn(), findFirst: vi.fn() },
}));
const mockDecrypt = vi.hoisted(() => vi.fn((v: string) => v));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({
  decrypt: (...a: unknown[]) => mockDecrypt(...(a as [string])),
  encrypt: vi.fn((v: string) => v),
}));

import { sendPayPalPayout } from "@/lib/payout/paypal-payouts";
import { sendWisePayout } from "@/lib/payout/wise-payouts";

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const PAYPAL_INTEGRATION = {
  paypalClientId: "enc-id",
  paypalClientSecret: "enc-secret",
  paypalLive: false,
  status: "CONNECTED",
};

describe("sendPayPalPayout — amount formatting boundaries", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env.PAYMENT_MODE = "sandbox";
    mockDecrypt.mockImplementation((v: string) => v);
    mockPrisma.paymentIntegration.findUnique.mockResolvedValue(PAYPAL_INTEGRATION);
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });
  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  function queueOkPayout(batchId = "B-1") {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok" }))
      .mockResolvedValueOnce(jsonResponse(201, { batch_header: { payout_batch_id: batchId } }));
  }

  function payoutBody(): { items: Array<{ amount: { value: string; currency: string } }> } {
    return JSON.parse((fetchSpy.mock.calls[1][1] as { body: string }).body);
  }

  // The paypal-payouts module caches the OAuth token per brandId in module
  // scope. Use a UNIQUE brandId per test so the OAuth fetch (call #0) always
  // fires and the payout is reliably call #1.
  let _brandSeq = 0;
  function uniqueBrand(): string {
    _brandSeq += 1;
    return `brand-money-${Date.now()}-${_brandSeq}`;
  }

  it("sends a clean 2-dp string for a whole-dollar amount (100 → '100.00')", async () => {
    queueOkPayout();
    const r = await sendPayPalPayout(uniqueBrand(), {
      paymentId: "p1",
      recipientEmail: "c@x.co",
      amount: 100,
      currency: "USD",
    });
    expect(r.ok).toBe(true);
    expect(payoutBody().items[0].amount.value).toBe("100.00");
    expect(payoutBody().items[0].amount.currency).toBe("USD");
  });

  it("rounds a 3-decimal amount to 2 dp via toFixed (12.345 → '12.35' banker-free half-up)", async () => {
    queueOkPayout();
    await sendPayPalPayout(uniqueBrand(), {
      paymentId: "p2",
      recipientEmail: "c@x.co",
      amount: 12.345,
      currency: "USD",
    });
    // Number.prototype.toFixed(2) on 12.345 yields "12.35" in V8.
    expect(payoutBody().items[0].amount.value).toBe("12.35");
  });

  it("formats a sub-cent amount (0.01) without scientific notation", async () => {
    queueOkPayout();
    await sendPayPalPayout(uniqueBrand(), {
      paymentId: "p3",
      recipientEmail: "c@x.co",
      amount: 0.01,
      currency: "USD",
    });
    expect(payoutBody().items[0].amount.value).toBe("0.01");
  });

  it("formats a large amount without thousands separators (1234567.5 → '1234567.50')", async () => {
    queueOkPayout();
    await sendPayPalPayout(uniqueBrand(), {
      paymentId: "p4",
      recipientEmail: "c@x.co",
      amount: 1234567.5,
      currency: "USD",
    });
    expect(payoutBody().items[0].amount.value).toBe("1234567.50");
  });

  it("returns ok:false when PayPal omits the payout_batch_id", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok" }))
      .mockResolvedValueOnce(jsonResponse(201, { batch_header: {} })); // no id
    const r = await sendPayPalPayout(uniqueBrand(), {
      paymentId: "p5",
      recipientEmail: "c@x.co",
      amount: 5,
      currency: "USD",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/batch id/i);
  });

  it("uses a deterministic sender_batch_id derived from paymentId (ripple-<paymentId>) for idempotency", async () => {
    queueOkPayout();
    await sendPayPalPayout(uniqueBrand(), {
      paymentId: "pay-DETERMINISTIC",
      recipientEmail: "c@x.co",
      amount: 5,
      currency: "USD",
    });
    const body = JSON.parse((fetchSpy.mock.calls[1][1] as { body: string }).body);
    expect(body.sender_batch_header.sender_batch_id).toBe("ripple-pay-DETERMINISTIC");
    expect(body.items[0].sender_item_id).toBe("pay-DETERMINISTIC");
  });
});

describe("sendWisePayout — amount wired to the quote", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PAYMENT_MODE = "sandbox";
    mockDecrypt.mockImplementation((v: string) => v);
    mockPrisma.paymentIntegration.findFirst.mockResolvedValue({
      wiseApiToken: "enc-token",
      wiseProfileId: 99,
      wiseLive: false,
    });
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });
  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  function queueHappyPath() {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { id: 1 })) // recipient
      .mockResolvedValueOnce(jsonResponse(200, { id: "q1" })) // quote
      .mockResolvedValueOnce(jsonResponse(200, { id: 42 })) // transfer
      .mockResolvedValueOnce(jsonResponse(200, {})); // fund
  }

  it("passes the exact sourceAmount into the quote body (sub-cent 0.01)", async () => {
    queueHappyPath();
    const r = await sendWisePayout("brand-x", {
      paymentId: "p1",
      recipientEmail: "c@x.co",
      recipientName: "C",
      amount: 0.01,
      currency: "USD",
    });
    expect(r.ok).toBe(true);
    const quoteBody = JSON.parse((fetchSpy.mock.calls[1][1] as { body: string }).body);
    expect(quoteBody.sourceAmount).toBe(0.01);
    expect(quoteBody.sourceCurrency).toBe("USD");
    expect(quoteBody.targetCurrency).toBe("USD");
  });

  it("passes a fractional amount (123.45) verbatim to the quote", async () => {
    queueHappyPath();
    await sendWisePayout("brand-x", {
      paymentId: "p2",
      recipientEmail: "c@x.co",
      recipientName: "C",
      amount: 123.45,
      currency: "USD",
    });
    const quoteBody = JSON.parse((fetchSpy.mock.calls[1][1] as { body: string }).body);
    expect(quoteBody.sourceAmount).toBe(123.45);
  });

  it("passes the Decimal(12,2) MAX (9999999999.99) verbatim to the quote (no overflow/scientific notation)", async () => {
    queueHappyPath();
    const r = await sendWisePayout("brand-x", {
      paymentId: "pMax",
      recipientEmail: "c@x.co",
      recipientName: "C",
      amount: 9999999999.99, // the largest a Decimal(12,2) money column can hold
      currency: "USD",
    });
    expect(r.ok).toBe(true);
    const quoteBody = JSON.parse((fetchSpy.mock.calls[1][1] as { body: string }).body);
    expect(quoteBody.sourceAmount).toBe(9999999999.99);
    // Serialized as a plain decimal, never 1e10-style scientific notation.
    expect((fetchSpy.mock.calls[1][1] as { body: string }).body).toContain(
      "9999999999.99",
    );
  });

  it("S3: rejects a non-USD amount BEFORE any provider call (no fetch, no false USD send)", async () => {
    const r = await sendWisePayout("brand-x", {
      paymentId: "pJPY",
      recipientEmail: "c@x.co",
      recipientName: "C",
      amount: 100000,
      // The 100,000-JPY spoof: a runtime currency the "USD" literal type wouldn't allow.
      currency: "JPY" as unknown as "USD",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/USD/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns the structured failure (with transferId) when funding fails AFTER a transfer was created", async () => {
    // A created-but-unfunded transfer is a money-relevant partial state — the
    // caller needs the transferId to reconcile/cancel, so it must be surfaced.
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { id: 1 }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "q1" }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 42 }))
      .mockResolvedValueOnce(
        jsonResponse(422, { errors: [{ message: "Insufficient balance" }] }),
      );
    const r = await sendWisePayout("brand-x", {
      paymentId: "p3",
      recipientEmail: "c@x.co",
      recipientName: "C",
      amount: 10,
      currency: "USD",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("Insufficient balance");
    expect(r.transferId).toBe(42);
  });
});

// ── Wise webhook state-machine coverage gaps ─────────────────────────────────

describe("Wise webhook — SENT progress states & confirmedAt preservation", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    delete process.env.PAYMENT_MODE;
  });

  const store = {
    payments: new Map<string, Record<string, unknown>>(),
    transactions: new Map<string, Record<string, unknown>>(),
  };

  function matchesStatus(
    actual: string,
    filter: { in?: string[]; notIn?: string[] } | undefined,
  ): boolean {
    if (!filter) return true;
    if (filter.in) return filter.in.includes(actual);
    if (filter.notIn) return !filter.notIn.includes(actual);
    return true;
  }

  async function loadHandler() {
    const tx = {
      paymentTransaction: {
        findUnique: vi.fn(async ({ where }: { where: { paymentId: string } }) =>
          store.transactions.get(where.paymentId) ?? null,
        ),
        upsert: vi.fn(
          async ({
            where,
            update,
            create,
          }: {
            where: { paymentId: string };
            update: Record<string, unknown>;
            create: Record<string, unknown>;
          }) => {
            const existing = store.transactions.get(where.paymentId);
            const rec = existing ? { ...existing, ...update } : { ...create };
            store.transactions.set(where.paymentId, rec);
            return rec;
          },
        ),
      },
      payment: {
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; status?: { notIn?: string[] } };
            data: Record<string, unknown>;
          }) => {
            const row = store.payments.get(where.id);
            if (!row) return { count: 0 };
            if (!matchesStatus(row.status as string, where.status)) return { count: 0 };
            store.payments.set(where.id, { ...row, ...data });
            return { count: 1 };
          },
        ),
      },
    };
    const prismaMock = {
      payment: {
        findFirst: vi.fn(async () => store.payments.get("payment-1") ?? null),
      },
      $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const notify = vi.fn();
    vi.doMock("@/lib/prisma", () => ({ prisma: prismaMock }));
    vi.doMock("@/lib/notification-service", () => ({ createNotification: notify }));
    const mod = await import("@/lib/payout/wise-webhook");
    return { mod, tx, notify };
  }

  function seedPayment(overrides: Record<string, unknown> = {}) {
    store.payments.clear();
    store.transactions.clear();
    const payment = {
      id: "payment-1",
      brandId: "brand-1",
      creatorId: "creator-1",
      provider: "WISE",
      status: "PENDING",
      amount: { toFixed: () => "10.00" },
      currency: "USD",
      providerPayoutId: "5555",
      confirmedAt: null,
      ...overrides,
    };
    store.payments.set("payment-1", { ...payment });
    store.transactions.set("payment-1", { paymentId: "payment-1", webhookEvents: [] });
    return payment;
  }

  function stateEvent(state: string) {
    return {
      event_type: "transfers#state-change" as const,
      data: { resource: { id: 5555 }, current_state: state },
    };
  }

  it("processing → SENT only from a PRE-sent status (PENDING → SENT)", async () => {
    seedPayment({ status: "PENDING" });
    const { mod, notify } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("processing"), { deliveryId: "d1" });
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
    expect(notify).not.toHaveBeenCalled(); // SENT is silent
  });

  it("incoming_payment_waiting maps to SENT (covered progress state)", async () => {
    seedPayment({ status: "PENDING" });
    const { mod } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("incoming_payment_waiting"), { deliveryId: "d2" });
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
  });

  it("funds_converted maps to SENT (covered progress state)", async () => {
    seedPayment({ status: "PENDING" });
    const { mod } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("funds_converted"), { deliveryId: "d3" });
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
  });

  it("a SENT progress event does NOT regress an already-SENT payment (guard via notIn SENT)", async () => {
    seedPayment({ status: "SENT" });
    const { mod, tx } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("processing"), { deliveryId: "d4" });
    // updateMany ran with notIn including SENT → count 0 → status unchanged.
    expect(tx.payment.updateMany).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
  });

  it("an unmapped/unknown state is logged but performs NO status update (mapWiseState → null)", async () => {
    seedPayment({ status: "PENDING" });
    const { mod, tx } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("some_brand_new_wise_state"), { deliveryId: "d5" });
    // Transaction log still upserted, but no payment.updateMany (decision null).
    expect(tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(tx.payment.updateMany).not.toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("PENDING");
  });

  it("outgoing_payment_sent sets confirmedAt when it was previously null", async () => {
    seedPayment({ status: "SENT", confirmedAt: null });
    const { mod, tx } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("outgoing_payment_sent"), { deliveryId: "d6" });
    const confirmCall = tx.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data: { status?: string } }).data.status === "CONFIRMED",
    );
    expect(confirmCall![0].data.confirmedAt).toBeInstanceOf(Date);
  });

  it("re-confirm does NOT overwrite an existing confirmedAt (idempotent timestamp)", async () => {
    const priorTs = new Date("2026-01-01T00:00:00Z");
    // Payment is still confirmable (not terminal) but already carries a
    // confirmedAt — the update must omit confirmedAt so it isn't clobbered.
    seedPayment({ status: "SENT", confirmedAt: priorTs });
    const { mod, tx } = await loadHandler();
    await mod.handleWiseWebhookEvent(stateEvent("outgoing_payment_sent"), { deliveryId: "d7" });
    const confirmCall = tx.payment.updateMany.mock.calls.find(
      (c) => (c[0] as { data: { status?: string } }).data.status === "CONFIRMED",
    );
    expect(confirmCall![0].data).not.toHaveProperty("confirmedAt");
  });
});
