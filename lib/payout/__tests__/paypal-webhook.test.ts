/**
 * Unit tests for handlePayPalWebhookEvent + verifyPayPalWebhookSignature
 * in lib/payout/paypal-webhook.ts.
 *
 * Verifies:
 * - SUCCEEDED / FAILED / UNCLAIMED / REFUNDED handling
 * - Dedupe by event ID
 * - Terminal-state guard (CONFIRMED never regresses)
 * - Unknown payment / unknown event = no-op
 * - Signature verification happy + failure paths
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
// In-memory store keyed by paymentId so updateMany/findUnique on
// paymentTransaction can interact with state seeded by individual tests.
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
  const payment = {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const row = store.payments.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesStatus(row.status as string, where.status)) {
        return { count: 0 };
      }
      store.payments.set(where.id, { ...row, ...data });
      return { count: 1 };
    }),
  };
  const paymentTransaction = {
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
  };
  const prisma = {
    payment,
    paymentTransaction,
    $transaction: vi.fn(async (fnOrArr: any, _opts?: unknown) => {
      if (typeof fnOrArr === "function") return fnOrArr(prisma);
      return Promise.all(fnOrArr);
    }),
  };
  return prisma;
});

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// ── Mock notification-service ──────────────────────────────────────────────
const mockCreateNotification = vi.hoisted(() => vi.fn());

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  handlePayPalWebhookEvent,
  verifyPayPalWebhookSignature,
} from "@/lib/payout/paypal-webhook";

// ── Fixtures ───────────────────────────────────────────────────────────────
/**
 * Seeds an in-memory Payment + optional PaymentTransaction. Returns a
 * `findUnique` return value (sans `transaction`, which is now loaded via the
 * separate paymentTransaction.findUnique call inside the $transaction).
 */
function seedPayment(
  overrides: Record<string, unknown> = {},
  transactionOverrides: Record<string, unknown> | null = {},
): Record<string, unknown> {
  const status = (overrides.status as string | undefined) ?? "SENT";
  const payment = {
    id: "pay-1",
    amount: 50,
    currency: "USD",
    brandId: "brand-1",
    creatorId: "creator-1",
    status,
    brand: { id: "brand-1", name: "Acme", email: "brand@acme.com" },
    creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
    ...overrides,
  };
  store.payments.set("pay-1", { ...payment, status });
  if (transactionOverrides !== null) {
    store.transactions.set("pay-1", {
      paymentId: "pay-1",
      provider: "PAYPAL",
      providerStatus: "PENDING",
      webhookEvents: [],
      ...transactionOverrides,
    });
  }
  return payment;
}

function buildEvent(
  eventType: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `EVT-${eventType}-${Math.random().toString(36).slice(2, 8)}`,
    event_type: eventType,
    summary: `${eventType} test event`,
    resource: {
      sender_item_id: "pay-1",
      payout_batch_id: "BATCH-1",
      batch_header: { payout_batch_id: "BATCH-1" },
      ...(overrides.resource as Record<string, unknown> | undefined),
    },
    ...overrides,
  };
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

// ───────────────────────────────────────────────────────────────────────────

describe("handlePayPalWebhookEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.payments.clear();
    store.transactions.clear();
    mockCreateNotification.mockResolvedValue(undefined);
  });

  it("SUCCEEDED: marks payment CONFIRMED, sets confirmedAt, notifies creator", async () => {
    const payment = seedPayment();
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent(
      buildEvent("PAYMENT.PAYOUTS-ITEM.SUCCEEDED"),
    );

    // Transaction upserted with event appended
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);

    // Payment moves to CONFIRMED via the conditional updateMany
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = mockPrisma.payment.updateMany.mock.calls[0]![0] as any;
    expect(updateArgs.where).toMatchObject({
      id: "pay-1",
      status: { notIn: ["CONFIRMED", "FAILED"] },
    });
    expect(updateArgs.data).toMatchObject({ status: "CONFIRMED" });
    expect(updateArgs.data.confirmedAt).toBeInstanceOf(Date);

    // State actually changed
    expect(store.payments.get("pay-1")!.status).toBe("CONFIRMED");

    // Creator notified
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification.mock.calls[0]![0]).toMatchObject({
      userId: "creator-1",
      type: "PAYOUT_CONFIRMED",
    });
  });

  it("FAILED: marks payment FAILED, stores failureReason, notifies brand and creator", async () => {
    const payment = seedPayment();
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    const event = buildEvent("PAYMENT.PAYOUTS-ITEM.FAILED", {
      resource: {
        sender_item_id: "pay-1",
        errors: { message: "Insufficient funds" },
      },
    });

    await handlePayPalWebhookEvent(event);

    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = mockPrisma.payment.updateMany.mock.calls[0]![0] as any;
    expect(updateArgs.data).toMatchObject({ status: "FAILED" });
    expect(updateArgs.data.failureReason).toMatch(/insufficient funds/i);

    // Two notifications: brand + creator
    expect(mockCreateNotification).toHaveBeenCalledTimes(2);
    const types = mockCreateNotification.mock.calls.map(
      (c) => (c[0] as { type: string; userId: string }).type,
    );
    const userIds = mockCreateNotification.mock.calls.map(
      (c) => (c[0] as { type: string; userId: string }).userId,
    );
    expect(types).toContain("PAYOUT_FAILED");
    expect(userIds).toContain("brand-1");
    expect(userIds).toContain("creator-1");
  });

  it("UNCLAIMED: no payment status change, but event still logged", async () => {
    const payment = seedPayment();
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent(
      buildEvent("PAYMENT.PAYOUTS-ITEM.UNCLAIMED"),
    );

    // Transaction upsert records the event
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    // No status change (updateMany not called)
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    // No notifications
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("REFUNDED: marks payment FAILED with refund reason", async () => {
    const payment = seedPayment();
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent(
      buildEvent("PAYMENT.PAYOUTS-ITEM.REFUNDED"),
    );

    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = mockPrisma.payment.updateMany.mock.calls[0]![0] as any;
    expect(updateArgs.data.status).toBe("FAILED");
    expect(updateArgs.data.failureReason).toMatch(/unclaimed|refund/i);
  });

  it("Duplicate event (same ID in webhookEvents): no-op, doesn't update Payment twice", async () => {
    const duplicateId = "EVT-DUPE-1";
    const payment = seedPayment(
      {},
      { webhookEvents: [{ id: duplicateId, type: "prev" }] },
    );
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent({
      id: duplicateId,
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      resource: { sender_item_id: "pay-1" },
    });

    // Dedupe inside the transaction short-circuits — no upsert, no update.
    expect(mockPrisma.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("Terminal CONFIRMED: incoming FAILED does not regress state", async () => {
    const payment = seedPayment({ status: "CONFIRMED" });
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent(
      buildEvent("PAYMENT.PAYOUTS-ITEM.FAILED", {
        resource: {
          sender_item_id: "pay-1",
          errors: { message: "Late failure" },
        },
      }),
    );

    // Transaction log still gets the event (audit trail)
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    // updateMany runs but returns count=0 because status is terminal
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    expect(store.payments.get("pay-1")!.status).toBe("CONFIRMED");
    // No notifications — count===0 means no state actually changed
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("Unknown payment (sender_item_id doesn't match any payment): no-op, no throw", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(null);

    await expect(
      handlePayPalWebhookEvent({
        id: "EVT-UNKNOWN",
        event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
        resource: { sender_item_id: "does-not-exist" },
      }),
    ).resolves.toBeUndefined();

    expect(mockPrisma.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("Unknown event type: logs event but no state change", async () => {
    const payment = seedPayment();
    mockPrisma.payment.findUnique.mockResolvedValueOnce(payment);

    await handlePayPalWebhookEvent({
      id: "EVT-UNKNOWN-TYPE",
      event_type: "PAYMENT.SOMETHING.WEIRD",
      resource: { sender_item_id: "pay-1" },
    });

    // Event is still appended to the transaction log
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    // No state change, no notifications
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────

describe("verifyPayPalWebhookSignature", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  const baseHeaders = {
    "paypal-auth-algo": "SHA256withRSA",
    "paypal-cert-url": "https://cert.paypal.test/cert.pem",
    "paypal-transmission-id": "tx-1",
    "paypal-transmission-sig": "sig-abc",
    "paypal-transmission-time": "2026-04-11T00:00:00Z",
  };

  beforeEach(() => {
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  it("returns true when PayPal verifier responds with verification_status=SUCCESS", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, { verification_status: "SUCCESS" }),
    );

    const ok = await verifyPayPalWebhookSignature(
      baseHeaders,
      JSON.stringify({ id: "EVT-1", event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED" }),
      "webhook-id-1",
      "access-token-1",
      "https://api-m.sandbox.paypal.com",
    );

    expect(ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v1/notifications/verify-webhook-signature");
    expect(init.method).toBe("POST");
  });

  it("returns false when PayPal verifier responds with verification_status=FAILURE", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(200, { verification_status: "FAILURE" }),
    );

    const ok = await verifyPayPalWebhookSignature(
      baseHeaders,
      JSON.stringify({ id: "EVT-2" }),
      "webhook-id-1",
      "access-token-1",
      "https://api-m.sandbox.paypal.com",
    );

    expect(ok).toBe(false);
  });
});
