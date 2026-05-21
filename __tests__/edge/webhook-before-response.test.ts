/**
 * Edge case — PayPal webhook arrives BEFORE the POST /payout/paypal route has
 * finished writing providerPayoutId / status=SENT.
 *
 * Timeline under test:
 *   T=0    Brand clicks Pay Now → route starts
 *   T=100  PayPal API returns payoutBatchId
 *   T=125  PayPal sends webhook SUCCEEDED (arrives at our handler)
 *   T=200  Route finishes and sets Payment.status=SENT
 *
 * Expectations:
 *   - Webhook handler can find the payment by sender_item_id (= paymentId).
 *   - If webhook arrives BEFORE providerPayoutId is set, it still matches and
 *     does NOT crash.
 *   - Idempotency: a re-delivered webhook after the route commits transitions
 *     correctly to CONFIRMED (or no-ops if already CONFIRMED).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type PaymentRow = {
  id: string;
  brandId: string;
  creatorId: string;
  amount: number;
  currency: string;
  status: string;
  provider: string | null;
  providerPayoutId: string | null;
  confirmedAt: Date | null;
  failureReason: string | null;
  brand: { id: string; name: string | null; email: string | null };
  creator: { id: string; name: string | null; email: string | null };
  transaction: {
    paymentId: string;
    provider: string;
    providerStatus: string | null;
    webhookEvents: Array<Record<string, unknown>>;
  } | null;
};

const state = vi.hoisted(() => ({
  payments: new Map<string, unknown>(),
  transactions: new Map<string, unknown>(),
  notifications: [] as unknown[],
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
  const prisma: {
    payment: Record<string, ReturnType<typeof vi.fn>>;
    paymentTransaction: Record<string, ReturnType<typeof vi.fn>>;
    $transaction: ReturnType<typeof vi.fn>;
  } = {
    payment: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return state.payments.get(where.id) ?? null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = state.payments.get(where.id);
        if (!row) throw new Error("not found");
        const merged = { ...(row as object), ...data };
        state.payments.set(where.id, merged);
        return merged;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = state.payments.get(where.id) as
          | { status: string }
          | undefined;
        if (!row) return { count: 0 };
        if (!matchesStatus(row.status, where.status)) return { count: 0 };
        const merged = { ...(row as object), ...data };
        state.payments.set(where.id, merged);
        return { count: 1 };
      }),
    },
    paymentTransaction: {
      findUnique: vi.fn(async ({ where }: any) => {
        return state.transactions.get(where.paymentId) ?? null;
      }),
      upsert: vi.fn(async ({ where, update, create }: any) => {
        const existing = state.transactions.get(where.paymentId);
        const row = existing
          ? { ...(existing as object), ...update }
          : { ...create };
        state.transactions.set(where.paymentId, row);
        const payment = state.payments.get(where.paymentId) as
          | PaymentRow
          | undefined;
        if (payment) {
          payment.transaction = row as PaymentRow["transaction"];
        }
        return row;
      }),
    },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (fnOrArr: unknown, _opts?: unknown) => {
      if (typeof fnOrArr === "function") return (fnOrArr as (db: typeof prisma) => Promise<unknown>)(prisma);
      return Promise.all(fnOrArr as Array<unknown>);
    },
  );
  return prisma;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (p: unknown) => {
    state.notifications.push(p);
  }),
}));

import { handlePayPalWebhookEvent } from "@/lib/payout/paypal-webhook";

function seedPendingPayment(id: string): PaymentRow {
  const row: PaymentRow = {
    id,
    brandId: "brand-1",
    creatorId: "creator-1",
    amount: 42,
    currency: "USD",
    status: "PENDING",
    provider: null,
    providerPayoutId: null,
    confirmedAt: null,
    failureReason: null,
    brand: { id: "brand-1", name: "Acme", email: "b@a.com" },
    creator: { id: "creator-1", name: "Jane", email: "j@e.com" },
    transaction: null,
  };
  state.payments.set(id, row);
  return row;
}

beforeEach(() => {
  state.payments.clear();
  state.transactions.clear();
  state.notifications.length = 0;
  vi.clearAllMocks();
});

describe("Webhook arrives before route finishes", () => {
  it("webhook finds payment by sender_item_id even when status is still PENDING and providerPayoutId is null", async () => {
    seedPendingPayment("pay-ea-1");

    await handlePayPalWebhookEvent({
      id: "EVT-pre-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "early arrival",
      resource: { sender_item_id: "pay-ea-1", payout_batch_id: "BATCH-1" },
    });

    const row = state.payments.get("pay-ea-1") as PaymentRow;
    expect(row.status).toBe("CONFIRMED");
    expect(row.confirmedAt).toBeInstanceOf(Date);
  });

  it("webhook looks up by sender_batch_id='ripple-<paymentId>' when sender_item_id is absent", async () => {
    seedPendingPayment("pay-ea-2");

    await handlePayPalWebhookEvent({
      id: "EVT-pre-2",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "batch-scoped",
      resource: {
        batch_header: {
          payout_batch_id: "BATCH-2",
          sender_batch_header: { sender_batch_id: "ripple-pay-ea-2" },
        },
      },
    });

    const row = state.payments.get("pay-ea-2") as PaymentRow;
    expect(row.status).toBe("CONFIRMED");
  });

  it("webhook for a completely unknown payment ID does NOT crash — silent no-op", async () => {
    // Nothing seeded.
    await expect(
      handlePayPalWebhookEvent({
        id: "EVT-unknown",
        event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
        summary: "unknown payment",
        resource: { sender_item_id: "pay-doesnt-exist" },
      }),
    ).resolves.not.toThrow();
    expect(state.payments.size).toBe(0);
  });

  it("idempotent: same event replayed twice only transitions once", async () => {
    seedPendingPayment("pay-idem-1");
    const event = {
      id: "EVT-idem-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "ok",
      resource: { sender_item_id: "pay-idem-1" },
    };

    await handlePayPalWebhookEvent(event);
    const firstConfirmedAt = (state.payments.get("pay-idem-1") as PaymentRow).confirmedAt;

    // Replay — dedupe keyed on event.id.
    await handlePayPalWebhookEvent(event);
    const secondConfirmedAt = (state.payments.get("pay-idem-1") as PaymentRow).confirmedAt;

    expect(secondConfirmedAt).toEqual(firstConfirmedAt);
  });

  it("later webhook after route has set SENT still transitions SENT → CONFIRMED", async () => {
    seedPendingPayment("pay-late-1");
    // Simulate the route completing now.
    await (mockPrisma.payment.update as (args: unknown) => Promise<unknown>)({
      where: { id: "pay-late-1" },
      data: {
        status: "SENT",
        provider: "PAYPAL",
        providerPayoutId: "BATCH-LATE",
        sentAt: new Date(),
      },
    });
    // Now a later webhook arrives.
    await handlePayPalWebhookEvent({
      id: "EVT-late-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "ok",
      resource: { sender_item_id: "pay-late-1" },
    });
    const row = state.payments.get("pay-late-1") as PaymentRow;
    expect(row.status).toBe("CONFIRMED");
  });
});
