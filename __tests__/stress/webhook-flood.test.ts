/**
 * Stress tests — Webhook flood.
 *
 * PayPal aggressively retries webhooks. We must:
 *   1. Deduplicate by event.id so the same logical event doesn't mutate state twice
 *   2. Protect terminal states (CONFIRMED / FAILED) from regression
 *   3. Avoid fanout of N notifications for N duplicate events
 *
 * We exercise `handlePayPalWebhookEvent` directly — NOT the HTTP route — because
 * the HTTP route requires PayPal signature verification, which is out of scope
 * here and covered by separate tests.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock — shared in-memory store ───────────────────────────────────
const store = vi.hoisted(() => ({
  payments: new Map<string, any>(),
  transactions: new Map<string, any>(), // key: paymentId
  notifications: [] as any[],
  seq: 0,
}));

/**
 * Mutex guarding the fake "Serializable" transaction. The real database would
 * linearize concurrent $transaction blocks under Serializable isolation; we
 * replicate that here with a simple promise chain so the post-fix test can
 * assert deterministic single-winner behaviour without depending on a real
 * Postgres.
 */
const txMutex = vi.hoisted(() => ({ tail: Promise.resolve() }));

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = txMutex.tail.then(fn);
  txMutex.tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

vi.mock("@/lib/prisma", () => {
  function matchesStatusFilter(
    actual: string,
    filter: { in?: string[]; notIn?: string[] } | string | undefined,
  ): boolean {
    if (filter === undefined) return true;
    if (typeof filter === "string") return actual === filter;
    if (filter.in) return filter.in.includes(actual);
    if (filter.notIn) return !filter.notIn.includes(actual);
    return true;
  }

  const payment = {
    findUnique: vi.fn(async ({ where, include }: any) => {
      const p = store.payments.get(where.id);
      if (!p) return null;
      const hydrated: any = { ...p };
      if (include?.transaction) {
        hydrated.transaction = store.transactions.get(where.id) ?? null;
      }
      if (include?.brand) {
        hydrated.brand = {
          id: p.brandId,
          name: "Acme",
          email: "brand@acme.com",
        };
      }
      if (include?.creator) {
        hydrated.creator = {
          id: p.creatorId,
          name: "Jane",
          email: "jane@example.com",
        };
      }
      return hydrated;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const p = store.payments.get(where.id);
      if (!p) throw new Error("Not found");
      const next = { ...p, ...data };
      store.payments.set(where.id, next);
      return next;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const p = store.payments.get(where.id);
      if (!p) return { count: 0 };
      if (!matchesStatusFilter(p.status, where.status)) {
        return { count: 0 };
      }
      store.payments.set(where.id, { ...p, ...data });
      return { count: 1 };
    }),
  };

  const paymentTransaction = {
    findUnique: vi.fn(async ({ where }: any) => {
      return store.transactions.get(where.paymentId) ?? null;
    }),
    upsert: vi.fn(async ({ where, update, create }: any) => {
      if (store.transactions.has(where.paymentId)) {
        const existing = store.transactions.get(where.paymentId);
        const next = { ...existing, ...update };
        store.transactions.set(where.paymentId, next);
        return next;
      }
      const rec = { ...create, id: `txn-${++store.seq}` };
      store.transactions.set(where.paymentId, rec);
      return rec;
    }),
  };

  const prisma = {
    payment,
    paymentTransaction,
    /**
     * Minimal `$transaction` stub: runs the callback inside a mutex so
     * concurrent callers serialize, mirroring Serializable isolation.
     */
    $transaction: vi.fn(async (fnOrArr: any, _opts?: unknown) => {
      if (typeof fnOrArr === "function") {
        return serialize(() => fnOrArr(prisma));
      }
      // Array form not used in webhook handlers — just resolve.
      return Promise.all(fnOrArr);
    }),
  };
  return { prisma };
});

const mockCreateNotification = vi.hoisted(() =>
  vi.fn(async (params: any) => {
    store.notifications.push({
      ...params,
      id: `notif-${++store.seq}`,
      createdAt: new Date(),
    });
    return { id: "notif" };
  }),
);
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) =>
    mockCreateNotification(...(args as [any])),
}));

const { handlePayPalWebhookEvent } = await import(
  "@/lib/payout/paypal-webhook"
);

// ─── Helpers ────────────────────────────────────────────────────────────────
function seedSentPayment(overrides: Record<string, unknown> = {}) {
  store.payments.set("pay-1", {
    id: "pay-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    amount: 50,
    currency: "USD",
    status: "SENT",
    provider: "PAYPAL",
    providerPayoutId: "batch-1",
    ...overrides,
  });
  // Start with an existing transaction row (as would exist after payout POST)
  store.transactions.set("pay-1", {
    id: "txn-1",
    paymentId: "pay-1",
    provider: "PAYPAL",
    providerStatus: "PENDING",
    providerPayoutId: "batch-1",
    webhookEvents: [],
  });
}

function succeededEvent(id: string) {
  return {
    id,
    event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
    resource: {
      sender_item_id: "pay-1",
      transaction_status: "SUCCESS",
      batch_header: {
        payout_batch_id: "batch-1",
        sender_batch_header: { sender_batch_id: "ripple-pay-1" },
      },
    },
  };
}

function failedEvent(id: string) {
  return {
    id,
    event_type: "PAYMENT.PAYOUTS-ITEM.FAILED",
    resource: {
      sender_item_id: "pay-1",
      transaction_status: "FAILED",
      errors: { name: "RECEIVER_UNREGISTERED", message: "Receiver unregistered" },
      batch_header: {
        payout_batch_id: "batch-1",
        sender_batch_header: { sender_batch_id: "ripple-pay-1" },
      },
    },
  };
}

function unclaimedEvent(id: string) {
  return {
    id,
    event_type: "PAYMENT.PAYOUTS-ITEM.UNCLAIMED",
    resource: {
      sender_item_id: "pay-1",
      transaction_status: "UNCLAIMED",
      batch_header: {
        payout_batch_id: "batch-1",
        sender_batch_header: { sender_batch_id: "ripple-pay-1" },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.payments.clear();
  store.transactions.clear();
  store.notifications.length = 0;
  store.seq = 0;
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Stress: webhook flood handling", () => {
  it("100 duplicate SUCCEEDED events with the SAME event.id → state changes exactly once, notification fires exactly once", async () => {
    seedSentPayment();
    const events = Array.from({ length: 100 }, () => succeededEvent("evt-42"));

    // Sequential flood (PayPal retries one at a time)
    for (const e of events) {
      await handlePayPalWebhookEvent(e);
    }

    // Payment state updated ONCE to CONFIRMED
    const final = store.payments.get("pay-1")!;
    expect(final.status).toBe("CONFIRMED");
    expect(final.confirmedAt).toBeInstanceOf(Date);

    // Notification fired ONCE (not 100 times)
    const confirmedNotifs = store.notifications.filter(
      (n) => n.type === "PAYOUT_CONFIRMED",
    );
    expect(confirmedNotifs).toHaveLength(1);

    // webhookEvents log has ONE entry (dedupe by event.id)
    const txn = store.transactions.get("pay-1")!;
    expect(Array.isArray(txn.webhookEvents)).toBe(true);
    expect(txn.webhookEvents).toHaveLength(1);
    expect(txn.webhookEvents[0].id).toBe("evt-42");
  });

  it("100 duplicate events fired concurrently (Promise.all) — dedupe + serializable transaction → exactly one notification", async () => {
    seedSentPayment();
    const events = Array.from({ length: 100 }, () => succeededEvent("evt-42"));

    await Promise.all(events.map((e) => handlePayPalWebhookEvent(e)));

    // After the fix: read-check-update for webhookEvents runs inside a
    // Serializable transaction, and the Payment status update is a
    // conditional `updateMany` that only transitions when status is not
    // already terminal. Only the first winner both dedupes and sees a
    // `count === 1` — so exactly one notification fires.
    const confirmedNotifs = store.notifications.filter(
      (n) => n.type === "PAYOUT_CONFIRMED",
    );
    expect(confirmedNotifs).toHaveLength(1);

    // State is CONFIRMED once.
    expect(store.payments.get("pay-1")!.status).toBe("CONFIRMED");

    // Dedupe log has exactly one entry (same event.id).
    const txn = store.transactions.get("pay-1")!;
    expect(txn.webhookEvents).toHaveLength(1);
  });

  it("out-of-order: UNCLAIMED arriving after SUCCEEDED does NOT regress CONFIRMED → SENT", async () => {
    seedSentPayment();

    // SUCCEEDED arrives first → CONFIRMED
    await handlePayPalWebhookEvent(succeededEvent("evt-success"));
    expect(store.payments.get("pay-1")!.status).toBe("CONFIRMED");

    // UNCLAIMED arrives later — should NOT regress
    await handlePayPalWebhookEvent(unclaimedEvent("evt-unclaimed"));
    expect(store.payments.get("pay-1")!.status).toBe("CONFIRMED");

    // But the event IS logged (for audit)
    const txn = store.transactions.get("pay-1")!;
    expect(txn.webhookEvents.length).toBe(2);
  });

  it("mixed flood: 50x SUCCEEDED + 50x FAILED arriving sequentially — first terminal wins, no bouncing", async () => {
    seedSentPayment();
    const events: any[] = [];
    for (let i = 0; i < 50; i += 1) {
      events.push(succeededEvent(`evt-s-${i}`));
      events.push(failedEvent(`evt-f-${i}`));
    }

    // SUCCEEDED is first in the interleaved list → CONFIRMED is terminal
    for (const e of events) {
      await handlePayPalWebhookEvent(e);
    }

    const final = store.payments.get("pay-1")!;
    expect(final.status).toBe("CONFIRMED");

    // One CONFIRMED notification, zero FAILED notifications (terminal lock)
    expect(
      store.notifications.filter((n) => n.type === "PAYOUT_CONFIRMED"),
    ).toHaveLength(1);
    expect(
      store.notifications.filter((n) => n.type === "PAYOUT_FAILED"),
    ).toHaveLength(0);

    // webhookEvents capped at MAX_WEBHOOK_EVENTS (50) — we still log every
    // delivery, but retain only the most recent 50 entries.
    const txn = store.transactions.get("pay-1")!;
    expect(txn.webhookEvents.length).toBe(50);
  });

  it("FAILED arriving first is terminal — subsequent SUCCEEDED is ignored", async () => {
    seedSentPayment();

    await handlePayPalWebhookEvent(failedEvent("evt-f-1"));
    expect(store.payments.get("pay-1")!.status).toBe("FAILED");

    await handlePayPalWebhookEvent(succeededEvent("evt-s-1"));
    expect(store.payments.get("pay-1")!.status).toBe("FAILED");
  });

  it("100 events with UNIQUE ids: webhookEvents log is capped at MAX_WEBHOOK_EVENTS (50)", async () => {
    seedSentPayment();

    for (let i = 0; i < 100; i += 1) {
      await handlePayPalWebhookEvent(unclaimedEvent(`evt-u-${i}`));
    }

    const txn = store.transactions.get("pay-1")!;
    // Post-fix: webhookEvents is a bounded FIFO capped at 50 entries. The
    // most recent 50 deliveries are retained (evt-u-50 through evt-u-99).
    expect(txn.webhookEvents.length).toBe(50);
    expect(txn.webhookEvents[0].id).toBe("evt-u-50");
    expect(txn.webhookEvents[49].id).toBe("evt-u-99");
  });

  it("performance: 100 sequential duplicate events process in <1s", async () => {
    seedSentPayment();

    const t0 = Date.now();
    for (let i = 0; i < 100; i += 1) {
      await handlePayPalWebhookEvent(succeededEvent("evt-42"));
    }
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(1000);
  });
});
