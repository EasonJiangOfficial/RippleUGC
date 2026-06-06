/**
 * Adversarial edge-case tests for lib/payout/paypal-webhook.ts that the
 * existing paypal-webhook.test.ts does not cover:
 *
 *   - extractPaymentId precedence (sender_item_id > payout_item.sender_item_id
 *     > sender_batch_id with the `ripple-` prefix) and malformed/empty IDs
 *   - classifyEvent REFUNDED → brand "refunded" notification (not the generic
 *     creator+brand FAILED fan-out)
 *   - the MAX_WEBHOOK_EVENTS=50 cap on the appended JSON log (FIFO drop)
 *   - terminal-state protection: a SUCCEEDED arriving after FAILED is a no-op
 *   - failureReason is truncated to 500 chars
 *   - signature header normalisation + missing-header / bad-JSON rejection
 *
 * Prisma + notification-service are mocked; an in-memory payment/transaction
 * store mirrors the conditional-update semantics.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  payments: new Map<string, Record<string, unknown>>(),
  transactions: new Map<string, Record<string, unknown>>(),
}));

function matchesStatus(
  actual: string,
  filter: { in?: string[]; notIn?: string[] } | undefined,
): boolean {
  if (!filter) return true;
  if (filter.in) return filter.in.includes(actual);
  if (filter.notIn) return !filter.notIn.includes(actual);
  return true;
}

const mockPrisma = vi.hoisted(() => {
  const tx = {
    paymentTransaction: {
      findUnique: vi.fn(async ({ where }: { where: { paymentId: string } }) => {
        return store.transactions.get(where.paymentId) ?? null;
      }),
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
          if (store.transactions.has(where.paymentId)) {
            const existing = store.transactions.get(where.paymentId)!;
            const merged = { ...existing, ...update };
            store.transactions.set(where.paymentId, merged);
            return merged;
          }
          const rec = { ...create };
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
          if (!matchesStatus(row.status as string, where.status)) {
            return { count: 0 };
          }
          store.payments.set(where.id, { ...row, ...data });
          return { count: 1 };
        },
      ),
    },
  };
  return {
    __tx: tx,
    payment: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
});

const mockCreateNotification = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: mockCreateNotification,
}));

import {
  handlePayPalWebhookEvent,
  verifyPayPalWebhookSignature,
} from "@/lib/payout/paypal-webhook";

function paymentFixture(overrides: Record<string, unknown> = {}) {
  const { transaction, ...fields } = overrides as {
    transaction?: { webhookEvents: unknown[] };
  } & Record<string, unknown>;
  const payment = {
    id: "payment-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    status: "SENT",
    amount: { toFixed: (n: number) => (100).toFixed(n) } as { toFixed: (n: number) => string },
    brand: { id: "brand-1", name: "Acme", email: "b@x.co" },
    creator: { id: "creator-1", name: "Cleo", email: "c@x.co" },
    confirmedAt: null,
    ...fields,
  };
  store.payments.set(payment.id as string, { ...payment });
  if (transaction) {
    store.transactions.set(payment.id as string, {
      paymentId: payment.id,
      webhookEvents: transaction.webhookEvents,
    });
  }
  return payment;
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt-1",
    event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
    resource: { sender_item_id: "payment-1" },
    ...overrides,
  };
}

describe("handlePayPalWebhookEvent — extractPaymentId precedence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  it("ignores events with no id or no event_type (cannot dedupe → skip)", async () => {
    await handlePayPalWebhookEvent({ event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED" });
    await handlePayPalWebhookEvent({ id: "x" });
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it("resolves paymentId from sender_item_id", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture());
    await handlePayPalWebhookEvent(event({ resource: { sender_item_id: "payment-1" } }));
    expect(mockPrisma.payment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "payment-1" } }),
    );
  });

  it("resolves paymentId from nested payout_item.sender_item_id when top-level absent", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture());
    await handlePayPalWebhookEvent(
      event({ resource: { payout_item: { sender_item_id: "payment-1" } } }),
    );
    expect(mockPrisma.payment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "payment-1" } }),
    );
  });

  it("strips the `ripple-` prefix off sender_batch_id as the paymentId fallback", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture());
    await handlePayPalWebhookEvent(
      event({ resource: { sender_batch_id: "ripple-payment-1" } }),
    );
    expect(mockPrisma.payment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "payment-1" } }),
    );
  });

  it("does NOT treat a sender_batch_id WITHOUT the ripple- prefix as a paymentId", async () => {
    await handlePayPalWebhookEvent(
      event({ resource: { sender_batch_id: "some-other-batch" } }),
    );
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it("empty-string sender_item_id is rejected (falls through, no lookup)", async () => {
    await handlePayPalWebhookEvent(event({ resource: { sender_item_id: "" } }));
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it("unknown paymentId (payment not found) → no-op, no status change", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(null);
    await handlePayPalWebhookEvent(event());
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
  });
});

describe("handlePayPalWebhookEvent — state transitions & terminal guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
  });

  it("SUCCEEDED → CONFIRMED + creator PAYOUT_CONFIRMED notification", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "SENT" }));
    await handlePayPalWebhookEvent(event({ id: "ok-1" }));
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1", type: "PAYOUT_CONFIRMED" }),
    );
  });

  it("a delayed SUCCEEDED after FAILED is a no-op (does NOT re-confirm money never sent)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "FAILED" }));
    await handlePayPalWebhookEvent(event({ id: "late-success" }));
    expect(store.payments.get("payment-1")!.status).toBe("FAILED");
    expect(mockCreateNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYOUT_CONFIRMED" }),
    );
  });

  it("CONFIRMED stays CONFIRMED on a later DENIED (no terminal regression)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "CONFIRMED" }));
    await handlePayPalWebhookEvent(
      event({ id: "denied-1", event_type: "PAYMENT.PAYOUTS-ITEM.DENIED" }),
    );
    expect(store.payments.get("payment-1")!.status).toBe("CONFIRMED");
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("REFUNDED → FAILED with brand PAYOUT_REFUNDED notification (NOT the generic FAILED fan-out)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "SENT" }));
    await handlePayPalWebhookEvent(
      event({ id: "refund-1", event_type: "PAYMENT.PAYOUTS-ITEM.REFUNDED" }),
    );
    expect(store.payments.get("payment-1")!.status).toBe("FAILED");
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYOUT_REFUNDED" }),
    );
  });

  it("FAILED fan-out notifies BOTH the brand and the creator", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "SENT" }));
    await handlePayPalWebhookEvent(
      event({
        id: "fail-1",
        event_type: "PAYMENT.PAYOUTS-ITEM.FAILED",
        resource: { sender_item_id: "payment-1", errors: { message: "card declined" } },
      }),
    );
    expect(store.payments.get("payment-1")!.status).toBe("FAILED");
    const targets = mockCreateNotification.mock.calls.map((c) => c[0].userId);
    expect(targets).toEqual(expect.arrayContaining(["brand-1", "creator-1"]));
    // The brand message includes the surfaced PayPal error reason.
    const brandCall = mockCreateNotification.mock.calls.find((c) => c[0].userId === "brand-1");
    expect(brandCall![0].body).toContain("card declined");
  });

  it("UNCLAIMED / batch events do not change status (decision is null)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "SENT" }));
    await handlePayPalWebhookEvent(
      event({ id: "unclaimed-1", event_type: "PAYMENT.PAYOUTS-ITEM.UNCLAIMED" }),
    );
    // Transaction log written, but Payment stays SENT, no notification.
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalled();
    expect(store.payments.get("payment-1")!.status).toBe("SENT");
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("duplicate event id → no status change, no notification (dedupe inside txn)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(
      paymentFixture({ status: "SENT", transaction: { webhookEvents: [{ id: "dup-evt" }] } }),
    );
    await handlePayPalWebhookEvent(event({ id: "dup-evt" }));
    expect(mockPrisma.__tx.payment.updateMany).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("truncates a very long failureReason to 500 chars", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(paymentFixture({ status: "SENT" }));
    const longReason = "x".repeat(2000);
    await handlePayPalWebhookEvent(
      event({
        id: "long-fail",
        event_type: "PAYMENT.PAYOUTS-ITEM.FAILED",
        resource: { sender_item_id: "payment-1", errors: { message: longReason } },
      }),
    );
    const stored = store.payments.get("payment-1")!;
    expect((stored.failureReason as string).length).toBe(500);
  });

  it("caps the appended webhook-event log to MAX_WEBHOOK_EVENTS (50), FIFO-dropping the oldest", async () => {
    const seeded = Array.from({ length: 60 }, (_, i) => ({ id: `old-${i}` }));
    mockPrisma.payment.findUnique.mockResolvedValue(
      paymentFixture({ status: "SENT", transaction: { webhookEvents: seeded } }),
    );
    await handlePayPalWebhookEvent(event({ id: "new-evt" }));

    const upsertArg = mockPrisma.__tx.paymentTransaction.upsert.mock.calls[0][0];
    const persisted = upsertArg.update.webhookEvents as Array<{ id: string }>;
    expect(persisted).toHaveLength(50);
    // Newest is retained; the very oldest is dropped.
    expect(persisted[persisted.length - 1]!.id).toBe("new-evt");
    expect(persisted.some((e) => e.id === "old-0")).toBe(false);
    expect(persisted.some((e) => e.id === "old-59")).toBe(true);
  });
});

describe("verifyPayPalWebhookSignature", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  function okHeaders(): Record<string, string> {
    return {
      "PayPal-Auth-Algo": "SHA256withRSA",
      "PayPal-Cert-Url": "https://api.paypal.com/cert",
      "PayPal-Transmission-Id": "tx-id",
      "PayPal-Transmission-Sig": "sig",
      "PayPal-Transmission-Time": "2026-01-01T00:00:00Z",
    };
  }

  it("returns true when PayPal verifier reports SUCCESS (and normalises header casing)", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: async () => ({ verification_status: "SUCCESS" }),
    });
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      JSON.stringify({ id: "e" }),
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(true);
    // Forwarded payload carries the lower-cased transmission fields + webhook_id.
    const body = JSON.parse(
      (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string,
    );
    expect(body.webhook_id).toBe("wh-id");
    expect(body.transmission_id).toBe("tx-id");
  });

  it("returns false when PayPal verifier reports FAILURE", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: async () => ({ verification_status: "FAILURE" }),
    });
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      JSON.stringify({ id: "e" }),
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
  });

  it("returns false (without calling PayPal) when a required header is missing", async () => {
    const headers = okHeaders();
    delete headers["PayPal-Transmission-Sig"];
    const ok = await verifyPayPalWebhookSignature(
      headers,
      JSON.stringify({ id: "e" }),
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns false (without calling PayPal) when webhookId is empty", async () => {
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      JSON.stringify({ id: "e" }),
      "",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns false when the body is not valid JSON", async () => {
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      "{not-json",
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns false when the verifier endpoint responds non-2xx", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      json: async () => ({}),
    });
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      JSON.stringify({ id: "e" }),
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
  });

  it("returns false (never throws) when fetch rejects (network error)", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("network down"));
    const ok = await verifyPayPalWebhookSignature(
      okHeaders(),
      JSON.stringify({ id: "e" }),
      "wh-id",
      "token",
      "https://api-m.sandbox.paypal.com",
    );
    expect(ok).toBe(false);
  });
});
