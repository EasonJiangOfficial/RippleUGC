/**
 * Stress + scale: payment flow.
 *
 * Two scenarios:
 *   1. Sustained atomic-claim pattern across MANY payments — 200 PENDING
 *      payments, each hit by 5 concurrent "Pay Now" clicks. The atomic claim
 *      must call the provider exactly once per payment (not 5x).
 *   2. Webhook flood under sustained load — 100 SENT payments, each delivered
 *      50 duplicate webhook events concurrently. Dedupe + Serializable txn
 *      must produce exactly one state change and one notification per payment.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Brand auth mock — per-call brandId via sentinel in URL ────────────────
const mockBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  })),
);
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockBrandSession(),
  requireBrandOwner: () => mockBrandSession(),
}));

// ─── Prisma mock ───────────────────────────────────────────────────────────
const store = vi.hoisted(() => ({
  payments: new Map<string, Record<string, unknown>>(),
  transactions: new Map<string, Record<string, unknown>>(),
  payoutInfos: new Map<string, Record<string, unknown>>(),
  notifications: [] as Record<string, unknown>[],
  seq: 0,
}));

// Serializable transaction mutex for webhook handler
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
  function statusMatches(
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
    findUnique: vi.fn(async ({ where, include }: { where: { id: string }; include?: Record<string, unknown> }) => {
      const p = store.payments.get(where.id);
      if (!p) return null;
      if (!include) return p;
      const h = { ...p } as Record<string, unknown>;
      if (include.brand)
        h.brand = { id: p.brandId, name: "Acme", email: "brand@acme.com" };
      if (include.creator)
        h.creator = { id: p.creatorId, name: "Jane", email: "jane@acme.com" };
      if (include.campaign) h.campaign = { id: p.campaignId, name: "UGC" };
      return h;
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const p = store.payments.get(where.id);
      if (!p) throw new Error("Not found");
      const next = { ...p, ...data };
      store.payments.set(where.id, next);
      return next;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const p = store.payments.get(where.id as string);
      if (!p) return { count: 0 };
      if (where.brandId && p.brandId !== where.brandId) return { count: 0 };
      if (!statusMatches(p.status as string, where.status as { in?: string[]; notIn?: string[] } | string | undefined))
        return { count: 0 };
      if (where.OR) {
        const ok = (where.OR as Array<Record<string, unknown>>).some((cond) => {
          if (cond.provider === null) return p.provider == null;
          return p.provider === cond.provider;
        });
        if (!ok) return { count: 0 };
      }
      store.payments.set(where.id as string, { ...p, ...data });
      return { count: 1 };
    }),
  };

  const creatorPayoutInfo = {
    findUnique: vi.fn(async ({ where }: { where: { creatorId_brandId: { creatorId: string; brandId: string } } }) => {
      const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
      return store.payoutInfos.get(key) ?? null;
    }),
  };

  const paymentTransaction = {
    findUnique: vi.fn(async ({ where }: { where: { paymentId: string } }) => {
      return store.transactions.get(where.paymentId) ?? null;
    }),
    upsert: vi.fn(async ({ where, update, create }: { where: { paymentId: string }; update: Record<string, unknown>; create: Record<string, unknown> }) => {
      if (store.transactions.has(where.paymentId)) {
        const existing = store.transactions.get(where.paymentId)!;
        const next = { ...existing, ...update };
        store.transactions.set(where.paymentId, next);
        return next;
      }
      const rec = { ...create, id: `txn-${++store.seq}` };
      store.transactions.set(where.paymentId, rec);
      return rec;
    }),
  };

  // Consumed by the community gating guard (blockIfCommunityOrg). The brand
  // under test is a normal BRAND org, so the guard always passes through.
  const user = {
    findUnique: vi.fn(async () => ({ orgType: "BRAND" })),
  };

  // Consumed by the PayPal emergency stop (getPayPalAllSendsEnabled). Kept at
  // its schema default (true, sends allowed) — this suite is about atomic-claim
  // idempotency, not the kill switch's own gating behaviour (covered in
  // app/api/brand/payments/[id]/payout/paypal/__tests__/route.kill-switch.test.ts).
  const siteSettings = {
    findUnique: vi.fn(async () => ({ id: "default", paypalAllSendsEnabled: true })),
  };

  const prisma = {
    payment,
    creatorPayoutInfo,
    paymentTransaction,
    user,
    siteSettings,
    $transaction: vi.fn(async (fnOrArr: unknown) => {
      if (typeof fnOrArr === "function") {
        return serialize(() => (fnOrArr as (p: unknown) => Promise<unknown>)(prisma));
      }
      return Promise.all(fnOrArr as Promise<unknown>[]);
    }),
  };
  return { prisma };
});

vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => {
    if (v === "enc-paypal") return JSON.stringify({ paypalEmail: "c@x.com" });
    return v;
  },
  encrypt: (v: string) => v,
}));

const createNotificationSpy = vi.hoisted(() =>
  vi.fn(async (p: Record<string, unknown>) => {
    store.notifications.push({
      ...p,
      id: `n-${++store.seq}`,
      createdAt: new Date(),
    });
    return { id: "n" };
  }),
);
vi.mock("@/lib/notification-service", () => ({
  createNotification: (p: Record<string, unknown>) => createNotificationSpy(p),
}));

// ─── Mock PayPal send with tiny delay to allow interleaving ────────────────
const payoutState = vi.hoisted(() => ({ callCount: 0 }));
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: vi.fn(async (_brandId: string, input: Record<string, unknown>) => {
    payoutState.callCount += 1;
    await new Promise((r) => setTimeout(r, 2));
    return {
      ok: true,
      payoutBatchId: `batch-${input.paymentId}`,
      requestPayload: { safe: true },
      responsePayload: { ok: true },
    };
  }),
}));

// The manual PayPal route now consults the payout launch gate BEFORE doing any
// work. Run the REAL gate (lib/payout/launch-gate.ts) and mock only the
// SiteSettings read it depends on — an EMPTY allowlist, which is production's
// actual configuration and allows every brand. This suite is about the atomic
// claim and provider-call idempotency DOWNSTREAM of the gate; the gate's own
// allow/refuse behaviour is covered against the real policy in
// app/api/brand/payments/[id]/payout/paypal/__tests__/route.test.ts.
const mockGetPayoutLaunchAllowlist = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => [] as string[]),
);
vi.mock("@/lib/site-settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/site-settings")>("@/lib/site-settings");
  return {
    ...actual,
    getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
  };
});

// ─── Routes / lib imports after mocks ──────────────────────────────────────
const paypalRoute = await import(
  "@/app/api/brand/payments/[id]/payout/paypal/route"
);
const { handlePayPalWebhookEvent } = await import(
  "@/lib/payout/paypal-webhook"
);

// ─── Helpers ───────────────────────────────────────────────────────────────
function seedPayment(paymentId: string, overrides: Record<string, unknown> = {}) {
  store.payments.set(paymentId, {
    id: paymentId,
    brandId: "brand-1",
    creatorId: "creator-1",
    campaignId: "camp-1",
    amount: 50,
    currency: "USD",
    status: "PENDING",
    provider: null,
    providerPayoutId: null,
    approvedAt: null,
    sentAt: null,
    confirmedAt: null,
    failureReason: null,
    ...overrides,
  });
  store.payoutInfos.set("creator-1:brand-1", {
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "PAYPAL",
    details: "enc-paypal",
  });
}

function reqFor(paymentId: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/brand/payments/${paymentId}/payout/paypal`,
    { method: "POST" },
  );
}

function ctxFor(paymentId: string) {
  return { params: Promise.resolve({ id: paymentId }) };
}

function succeededEvt(id: string, paymentId: string) {
  return {
    id,
    event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
    resource: {
      sender_item_id: paymentId,
      transaction_status: "SUCCESS",
      batch_header: {
        payout_batch_id: `batch-${paymentId}`,
        sender_batch_header: { sender_batch_id: `ripple-${paymentId}` },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.payments.clear();
  store.transactions.clear();
  store.payoutInfos.clear();
  store.notifications.length = 0;
  store.seq = 0;
  payoutState.callCount = 0;
  txMutex.tail = Promise.resolve();
});

// ─── Tests ─────────────────────────────────────────────────────────────────
describe("Stress: payment flow at scale", () => {
  it("200 PENDING payments × 5 concurrent Pay Now each → provider called exactly 200 times", async () => {
    const PAYMENT_COUNT = 200;
    const CLICKS_PER = 5;

    // Seed 200 PENDING payments
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      seedPayment(`pay-${i}`);
    }

    // Fire 5 concurrent POSTs per payment (1000 total)
    const allRequests: Promise<Response>[] = [];
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const pid = `pay-${i}`;
      for (let k = 0; k < CLICKS_PER; k += 1) {
        allRequests.push(
          paypalRoute.POST(reqFor(pid), ctxFor(pid)) as unknown as Promise<Response>,
        );
      }
    }

    const t0 = Date.now();
    const responses = await Promise.all(allRequests);
    const elapsed = Date.now() - t0;

    // Provider called exactly 200 times — not 1000.
    expect(payoutState.callCount).toBe(PAYMENT_COUNT);

    // Success/conflict split: 200 successes, 800 conflicts.
    const codes = responses.map((r) => r.status);
    const successes = codes.filter((c) => c === 200).length;
    const conflicts = codes.filter((c) => c === 409).length;
    expect(successes).toBe(PAYMENT_COUNT);
    expect(conflicts).toBe(PAYMENT_COUNT * CLICKS_PER - PAYMENT_COUNT);

    // All payments now SENT
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const p = store.payments.get(`pay-${i}`)!;
      expect(p.status).toBe("SENT");
      expect(typeof p.providerPayoutId).toBe("string");
    }

    // Exactly 200 PAYOUT_SENT notifications
    const sentNotifs = store.notifications.filter(
      (n) => (n as Record<string, unknown>).type === "PAYOUT_SENT",
    );
    expect(sentNotifs).toHaveLength(PAYMENT_COUNT);

    // Reasonable wall clock — 200 payments x 5 clicks, 2ms provider delay each
    // Should not be pathologically slow (e.g. <20s).
    expect(elapsed).toBeLessThan(20_000);
  }, 30_000);

  it("webhook flood: 100 SENT payments × 50 webhooks each → 1 notification per payment, no oscillation", async () => {
    const PAYMENT_COUNT = 100;
    const EVENTS_PER = 50;

    // Seed 100 SENT payments + matching transactions
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const pid = `pay-${i}`;
      seedPayment(pid, {
        status: "SENT",
        provider: "PAYPAL",
        providerPayoutId: `batch-${pid}`,
        sentAt: new Date(),
      });
      store.transactions.set(pid, {
        id: `txn-${pid}`,
        paymentId: pid,
        provider: "PAYPAL",
        providerStatus: "PENDING",
        providerPayoutId: `batch-${pid}`,
        webhookEvents: [],
      });
    }

    // Build 50 events per payment — all with the SAME event.id per payment
    // (PayPal redelivering the same logical event). Fire them concurrently.
    const promises: Promise<void>[] = [];
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const pid = `pay-${i}`;
      for (let k = 0; k < EVENTS_PER; k += 1) {
        promises.push(handlePayPalWebhookEvent(succeededEvt(`evt-${pid}`, pid)));
      }
    }

    const t0 = Date.now();
    await Promise.all(promises);
    const elapsed = Date.now() - t0;

    // Every payment ends up CONFIRMED — terminal, no oscillation
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const p = store.payments.get(`pay-${i}`)!;
      expect(p.status).toBe("CONFIRMED");
      expect(p.confirmedAt).toBeInstanceOf(Date);
    }

    // Exactly 1 PAYOUT_CONFIRMED notification per payment (not 50)
    const confirmed = store.notifications.filter(
      (n) => (n as Record<string, unknown>).type === "PAYOUT_CONFIRMED",
    );
    expect(confirmed).toHaveLength(PAYMENT_COUNT);

    // Each transaction has exactly 1 logged event (dedupe by event.id)
    for (let i = 0; i < PAYMENT_COUNT; i += 1) {
      const txn = store.transactions.get(`pay-${i}`)!;
      const events = (txn as Record<string, unknown>).webhookEvents as Array<{ id: string }>;
      expect(events).toHaveLength(1);
    }

    // Reasonable wall-clock — 5000 events total, mutex-serialized, but tiny ops
    expect(elapsed).toBeLessThan(30_000);
  }, 60_000);
});
