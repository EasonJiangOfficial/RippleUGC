/**
 * Stress + concurrency tests — Payout idempotency.
 *
 * Scenario: brand double/triple/10x-clicks "Pay Now" on a Payment row.
 * Expected: exactly ONE PayPal payout is triggered, exactly ONE
 * PaymentTransaction row exists, and the final Payment row is SENT with
 * a single providerPayoutId.
 *
 * We run all 10 handler invocations via `Promise.all(...)` so they interleave
 * under the Node microtask/macrotask scheduler. The mocked `sendPayPalPayout`
 * introduces a small async delay so the race window is real.
 *
 * NOTE: These tests surface behaviour of the current implementation. Where the
 * implementation does NOT have an idempotency guard, the relevant assertions
 * are marked with "EXPECTED FAIL / KNOWN ISSUE".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mock brand-auth ────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  })),
);
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
  requireBrandOwner: () => mockRequireBrandSession(),
}));

// ─── Mock Prisma with in-memory store ──────────────────────────────────────
const store = vi.hoisted(() => ({
  payments: new Map<string, any>(),
  transactions: new Map<string, any>(), // key: paymentId
  payoutInfos: new Map<string, any>(), // key: `${creatorId}:${brandId}`
  notifications: [] as any[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    payment: {
      findUnique: vi.fn(async ({ where, include }: any) => {
        const p = store.payments.get(where.id);
        if (!p) return null;
        if (!include) return p;
        return {
          ...p,
          brand: { id: p.brandId, name: "Acme", email: "brand@acme.com" },
          creator: {
            id: p.creatorId,
            name: "Jane",
            email: "jane@example.com",
          },
          campaign: { id: p.campaignId, name: "Summer UGC" },
        };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = store.payments.get(where.id);
        if (!p) throw new Error("Not found");
        const next = { ...p, ...data };
        store.payments.set(where.id, next);
        return next;
      }),
      // Atomic claim used by the idempotency guard — only first caller whose
      // where clause matches the current row state wins; others get count=0.
      updateMany: vi.fn(async ({ where, data }: any) => {
        const p = store.payments.get(where.id);
        if (!p) return { count: 0 };
        if (where.brandId && p.brandId !== where.brandId) return { count: 0 };
        if (where.status?.in && !where.status.in.includes(p.status)) {
          return { count: 0 };
        }
        if (where.OR) {
          const ok = where.OR.some((cond: any) => {
            if (cond.provider === null) return p.provider == null;
            if (cond.provider) return p.provider === cond.provider;
            return false;
          });
          if (!ok) return { count: 0 };
        }
        const next = { ...p, ...data };
        store.payments.set(where.id, next);
        return { count: 1 };
      }),
    },
    creatorPayoutInfo: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
        return store.payoutInfos.get(key) ?? null;
      }),
    },
    paymentTransaction: {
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
    },
    // Consumed by the community gating guard (blockIfCommunityOrg). The brand
    // under test is a normal BRAND org, so the guard always passes through.
    user: {
      findUnique: vi.fn(async () => ({ orgType: "BRAND" })),
    },
    // Consumed by the PayPal emergency stop (getPayPalAllSendsEnabled). Kept at
    // its schema default (true, sends allowed) — this suite is about atomic-claim
    // idempotency, not the kill switch's own gating behaviour (covered in
    // app/api/brand/payments/[id]/payout/paypal/__tests__/route.kill-switch.test.ts).
    siteSettings: {
      findUnique: vi.fn(async () => ({ id: "default", paypalAllSendsEnabled: true })),
    },
    // The settle claim now runs inside prisma.$transaction (under the campaign
    // boundary lock). Pass the SAME store-backed client as the tx so the atomic
    // conditional updateMany is unchanged — the interleaving semantics this
    // stress test exercises are preserved. The tx has no $executeRaw and the
    // seeded payment has no payCycle, so the best-effort boundary lock no-ops.
    $transaction: vi.fn(async (fn: (tx: any) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma };
});

// ─── Mock encrypt ──────────────────────────────────────────────────────────
vi.mock("@/lib/encrypt", () => ({
  decrypt: (v: string) => {
    if (v === "enc-paypal-details")
      return JSON.stringify({ paypalEmail: "creator@example.com" });
    return v;
  },
  encrypt: (v: string) => v,
}));

// ─── Mock notification-service ─────────────────────────────────────────────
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

// ─── Mock sendPayPalPayout with an ASYNC DELAY so races are real ───────────
const payoutState = vi.hoisted(() => ({
  callCount: 0,
  // concurrent-call tracking (callCount increments BEFORE the delay)
  inFlightPeak: 0,
  inFlight: 0,
}));

vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: vi.fn(async (brandId: string, input: any) => {
    payoutState.callCount += 1;
    payoutState.inFlight += 1;
    if (payoutState.inFlight > payoutState.inFlightPeak) {
      payoutState.inFlightPeak = payoutState.inFlight;
    }
    // Simulate provider latency — important: this is where racing happens.
    await new Promise((r) => setTimeout(r, 15));
    payoutState.inFlight -= 1;
    return {
      ok: true,
      payoutBatchId: `batch-${payoutState.callCount}`,
      requestPayload: { safe: true },
      responsePayload: {
        batch_header: { payout_batch_id: `batch-${payoutState.callCount}` },
      },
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

// ─── Imports AFTER mocks ────────────────────────────────────────────────────
const paypalRoute = await import(
  "@/app/api/brand/payments/[id]/payout/paypal/route"
);

// ─── Helpers ────────────────────────────────────────────────────────────────
function seedPayment(overrides: Record<string, unknown> = {}) {
  store.payments.set("pay-1", {
    id: "pay-1",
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
    failureReason: null,
    ...overrides,
  });
  store.payoutInfos.set("creator-1:brand-1", {
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "PAYPAL",
    details: "enc-paypal-details",
  });
}

function req() {
  return new NextRequest(
    "http://localhost/api/brand/payments/pay-1/payout/paypal",
    { method: "POST" },
  );
}

function ctx() {
  return { params: Promise.resolve({ id: "pay-1" }) };
}

async function fireConcurrent(n: number) {
  return Promise.all(
    Array.from({ length: n }, () => paypalRoute.POST(req(), ctx())),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  store.payments.clear();
  store.transactions.clear();
  store.payoutInfos.clear();
  store.notifications.length = 0;
  store.seq = 0;
  payoutState.callCount = 0;
  payoutState.inFlight = 0;
  payoutState.inFlightPeak = 0;
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("Stress: POST /api/brand/payments/[id]/payout/paypal — idempotency", () => {
  it("10 concurrent POSTs trigger the provider exactly once (atomic claim prevents duplicates)", async () => {
    seedPayment();

    const responses = await fireConcurrent(10);

    // All 10 requests resolved — not hanging
    expect(responses).toHaveLength(10);

    // Idempotency guard: the `updateMany({ where: { status: PENDING|APPROVED }, data: { status: SENT } })`
    // conditional claim means only the first request wins; others see count=0
    // and bail with 409 before the provider is ever called.
    expect(payoutState.callCount).toBe(1);

    // Exactly 1 success (200) and 9 conflicts (409)
    const statusCodes = responses.map((r) => r.status).sort();
    expect(statusCodes[0]).toBe(200);
    expect(statusCodes.slice(1).every((s) => s === 409)).toBe(true);
  });

  it("final Payment row settles to SENT with exactly one providerPayoutId", async () => {
    seedPayment();

    await fireConcurrent(10);

    const finalPayment = store.payments.get("pay-1")!;
    expect(finalPayment.status).toBe("SENT");
    expect(typeof finalPayment.providerPayoutId).toBe("string");
    expect(finalPayment.providerPayoutId).toMatch(/^batch-\d+$/);
    expect(finalPayment.provider).toBe("PAYPAL");
  });

  it("PaymentTransaction row has exactly 1 row per payment (upsert collapses the duplicates)", async () => {
    seedPayment();

    await fireConcurrent(10);

    // Because upsert uses (where paymentId) as unique, the in-memory store keeps
    // exactly one row — BUT in real Postgres, concurrent upserts can race and
    // lose writes unless PaymentTransaction has a UNIQUE constraint on
    // paymentId. This test asserts the logical "1 row" invariant.
    expect(store.transactions.size).toBe(1);
    const txn = store.transactions.get("pay-1")!;
    expect(txn.provider).toBe("PAYPAL");
    expect(txn.providerStatus).toBe("PENDING");
  });

  it("notifications fire exactly once — no leaks under concurrency", async () => {
    seedPayment();

    await fireConcurrent(10);

    const payoutSentNotifs = store.notifications.filter(
      (n) => n.type === "PAYOUT_SENT",
    );

    // With the atomic claim, only the winning request ever calls the provider
    // or sends the notification. Exactly 1 expected.
    expect(payoutSentNotifs.length).toBe(1);
  });

  it("3 concurrent calls still complete within 500ms (performance guard)", async () => {
    seedPayment();

    const t0 = Date.now();
    await fireConcurrent(3);
    const elapsed = Date.now() - t0;

    // Each mocked provider call takes 15ms; 3 concurrent should take ~15ms,
    // not 45ms. If it takes >500ms, something is serializing badly.
    expect(elapsed).toBeLessThan(500);
  });

  it("after payout SENT, a re-trigger is rejected because status is no longer PENDING/APPROVED (sequential)", async () => {
    seedPayment();

    // First call — should succeed (sequential, no race)
    const r1 = await paypalRoute.POST(req(), ctx());
    expect(r1.status).toBe(200);
    expect(store.payments.get("pay-1")!.status).toBe("SENT");

    // Second call — should be rejected (status is now SENT)
    const r2 = await paypalRoute.POST(req(), ctx());
    expect(r2.status).toBe(400);
    const body = await r2.json();
    expect(body.error).toMatch(/cannot be paid out/i);
  });
});
