/**
 * Edge case — Resend email API throws / is down when we notify a creator.
 *
 * Target: lib/notification-service.ts → createNotification
 *   - DB record is always written first.
 *   - Email send is wrapped in its own try/catch: a thrown Resend error must
 *     NEVER surface to the caller and must NEVER stop the rest of the
 *     payout/webhook flow.
 *
 * We also verify that downstream flows (paypal-webhook handler) complete
 * successfully even if notifications throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Resend mock (throws on demand) ─────────────────────────────────────────
const resendState = vi.hoisted(() => ({ shouldThrow: false }));

vi.mock("resend", () => {
  // Must be a constructor — lib/notification-service.ts uses `new Resend(...)`.
  class MockResend {
    emails = {
      send: async () => {
        if (resendState.shouldThrow) {
          throw new Error("Resend API is down");
        }
        return { id: "em-1" };
      },
    };
  }
  return { Resend: MockResend };
});

// ── Prisma mock ────────────────────────────────────────────────────────────
const state = vi.hoisted(() => ({
  notifications: [] as unknown[],
  payments: new Map<string, unknown>(),
  transactions: new Map<string, unknown>(),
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
  const prisma = {
    notification: {
      create: vi.fn(async ({ data }: { data: unknown }) => {
        state.notifications.push(data);
        return data;
      }),
    },
    user: {
      findUnique: vi.fn(async () => ({ email: "jane@example.com" })),
    },
    payment: {
      findUnique: vi.fn(async ({ where }: any) => {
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
        state.payments.set(where.id, { ...row, ...data });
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
        return row;
      }),
    },
    $transaction: vi.fn(async (fnOrArr: unknown, _opts?: unknown) => {
      if (typeof fnOrArr === "function") {
        return (fnOrArr as (db: unknown) => Promise<unknown>)(prisma);
      }
      return Promise.all(fnOrArr as unknown[]);
    }),
  };
  return prisma;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Ensure RESEND_API_KEY is set so getResend() doesn't throw.
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY ?? "re_test";
process.env.NEXTAUTH_URL = process.env.NEXTAUTH_URL ?? "http://localhost:3000";

import { createNotification, notifyPayoutSent } from "@/lib/notification-service";
import { handlePayPalWebhookEvent } from "@/lib/payout/paypal-webhook";

function seedPayment(id = "pay-nf-1"): void {
  state.payments.set(id, {
    id,
    brandId: "brand-1",
    creatorId: "creator-1",
    amount: 50,
    currency: "USD",
    status: "SENT",
    provider: "PAYPAL",
    providerPayoutId: "BATCH-NF",
    failureReason: null,
    confirmedAt: null,
    brand: { id: "brand-1", name: "Acme", email: "b@a.com" },
    creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
    transaction: null,
  });
}

beforeEach(() => {
  state.notifications.length = 0;
  state.payments.clear();
  state.transactions.clear();
  resendState.shouldThrow = false;
  vi.clearAllMocks();
});

describe("Notification service — Resend failure tolerance", () => {
  it("createNotification: DB record is created even when Resend throws (result.ok=true, emailError set)", async () => {
    resendState.shouldThrow = true;
    const result = await createNotification({
      userId: "creator-1",
      type: "PAYOUT_SENT",
      title: "Payout on the way",
      body: "$50",
      linkUrl: "/creator/earnings",
    });
    expect(result.ok).toBe(true);
    expect(result.emailError).toMatch(/Resend API is down/);
    expect(state.notifications).toHaveLength(1);
  });

  it("createNotification: never propagates Resend error to caller", async () => {
    resendState.shouldThrow = true;
    let threw = false;
    try {
      await createNotification({
        userId: "creator-1",
        type: "PAYOUT_SENT",
        title: "x",
        body: "y",
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
  });

  it("createNotification: DB write failure surfaces result.ok=false (Bug 11 visibility fix)", async () => {
    mockPrisma.notification.create.mockImplementationOnce(async () => {
      throw new Error("DB offline");
    });
    const result = await createNotification({
      userId: "creator-1",
      type: "PAYOUT_SENT",
      title: "x",
      body: "y",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/DB offline/);
    expect(state.notifications).toHaveLength(0);
  });

  it("notifyPayoutSent completes even when email sender is down", async () => {
    resendState.shouldThrow = true;
    const result = await notifyPayoutSent({
      userId: "creator-1",
      amount: 42,
      currency: "USD",
      brandName: "Acme",
    });
    expect(result.ok).toBe(true);
    expect(state.notifications).toHaveLength(1);
  });

  it("webhook handler SUCCEEDED → still transitions payment to CONFIRMED even when createNotification throws", async () => {
    seedPayment();
    // Force the notification path to throw. We simulate this by wrapping
    // prisma.notification.create to reject, and clearing Resend mock.
    mockPrisma.notification.create.mockImplementationOnce(async () => {
      throw new Error("DB write failed for notifications");
    });

    await handlePayPalWebhookEvent({
      id: "EVT-nf-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      summary: "ok",
      resource: { sender_item_id: "pay-nf-1" },
    });

    // Payment row still transitioned — handler swallowed the notification failure.
    const row = state.payments.get("pay-nf-1") as { status: string };
    expect(row.status).toBe("CONFIRMED");
  });

  /**
   * Bug 11 (RESOLVED): createNotification now returns a structured
   * { ok, notificationId?, error?, emailError? } so callers can observe
   * delivery failures without every call site having to add a try/catch.
   * Callers remain free to ignore the return value — notifications are
   * still best-effort.
   */
});
