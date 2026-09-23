/**
 * Edge case — the email OUTBOX enqueue throws / DB is down when we notify a
 * creator.
 *
 * Target: lib/notification-service.ts → createNotification
 *   - Notification DB record is always written first.
 *   - The email side-channel (an OUTBOX enqueue with messageKey
 *     `notify-<notificationId>` — delivery itself is the outbox worker's job)
 *     is wrapped in its own try/catch: a thrown enqueue error must NEVER
 *     surface to the caller and must NEVER stop the rest of the
 *     payout/webhook flow.
 *
 * We also verify that downstream flows (paypal-webhook handler) complete
 * successfully even if notifications throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

// ── Outbox mock (throws on demand) ──────────────────────────────────────────
const outboxState = vi.hoisted(() => ({
  shouldThrow: false,
  enqueued: [] as Array<{ messageKey: string; to: string; subject: string }>,
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: async (input: {
    messageKey: string;
    to: string;
    subject: string;
    html: string;
  }) => {
    if (outboxState.shouldThrow) {
      throw new Error("outbox enqueue failed: DB is down");
    }
    outboxState.enqueued.push({
      messageKey: input.messageKey,
      to: input.to,
      subject: input.subject,
    });
    return { outboxId: "ob-1", deduped: false };
  },
}));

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
      findUnique: vi.fn(async ({ where }: { where: { dedupeKey: string } }) =>
        state.notifications.find((row) =>
          (row as { dedupeKey?: string }).dedupeKey === where.dedupeKey,
        ) ?? null),
      create: vi.fn(async ({ data }: { data: unknown }) => {
        state.notifications.push(data);
        // Real Prisma returns { id } (select: { id: true }) — the service
        // uses it as the outbox messageKey (`notify-<id>`).
        return { id: `n-${state.notifications.length}` };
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
  outboxState.shouldThrow = false;
  outboxState.enqueued.length = 0;
  vi.clearAllMocks();
});

describe("Notification service — email-outbox failure tolerance", () => {
  it("createNotification: DB record is created even when the enqueue throws (result.ok=true, emailError set)", async () => {
    outboxState.shouldThrow = true;
    const result = await createNotification({
      userId: "creator-1",
      type: "PAYOUT_SENT",
      title: "Payout on the way",
      body: "$50",
      linkUrl: "/creator/earnings",
    });
    expect(result.ok).toBe(true);
    expect(result.emailError).toMatch(/outbox enqueue failed/);
    expect(state.notifications).toHaveLength(1);
  });

  it("createNotification: enqueues exactly one outbox row keyed notify-<notificationId>", async () => {
    const result = await createNotification({
      userId: "creator-1",
      type: "PAYOUT_SENT",
      title: "Payout on the way",
      body: "$50",
      linkUrl: "/creator/earnings",
    });
    expect(result.ok).toBe(true);
    expect(outboxState.enqueued).toHaveLength(1);
    // Exact per-notification key — no recipient/subject/day collisions, and
    // the outbox's unique-key dedup makes caller retries exactly-once.
    expect(outboxState.enqueued[0].messageKey).toBe(
      `notify-${result.notificationId}`,
    );
    expect(outboxState.enqueued[0].to).toBe("jane@example.com");
  });

  it("createNotification: never propagates an enqueue error to the caller", async () => {
    outboxState.shouldThrow = true;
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

  it("notifyPayoutSent completes even when the email enqueue is down", async () => {
    outboxState.shouldThrow = true;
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
    // Force the notification path to throw by making
    // prisma.notification.create reject.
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

  // ── dedupeKey idempotency (worker sweeps + webhook retries) ───────────────
  it("createNotification: a dedupeKey P2002 collision is a no-op success (no row, no email)", async () => {
    // Second write of the same logical event → unique violation on
    // Notification.dedupeKey. The service must treat it as already-delivered.
    mockPrisma.notification.create.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });
    });
    const result = await createNotification({
      userId: "creator-1",
      type: "ROADMAP_STEP_DUE",
      title: "Roadmap step due today",
      body: "x",
      skipEmail: true,
      dedupeKey: "roadmap-due:step-1:creator-1",
    });
    expect(result.ok).toBe(true);
    // No inbox row persisted and no email side-channel fired on the redelivery.
    expect(state.notifications).toHaveLength(0);
    expect(outboxState.enqueued).toHaveLength(0);
  });

  it("createNotification: a P2002 WITHOUT a dedupeKey is still a real DB failure (ok=false)", async () => {
    // Guard: the swallow is scoped to intentional dedupe — an unexpected unique
    // violation elsewhere must still surface.
    mockPrisma.notification.create.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });
    });
    const result = await createNotification({
      userId: "creator-1",
      type: "PAYOUT_SENT",
      title: "x",
      body: "y",
    });
    expect(result.ok).toBe(false);
  });

  it("createNotification: forwards dedupeKey into the persisted row", async () => {
    await createNotification({
      userId: "creator-1",
      type: "TODO_DUE",
      title: "To-do due today",
      body: "x",
      skipEmail: true,
      dedupeKey: "todo-due:todo-1:42",
    });
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0]).toMatchObject({ dedupeKey: "todo-due:todo-1:42" });
  });

  /**
   * Bug 11 (RESOLVED): createNotification now returns a structured
   * { ok, notificationId?, error?, emailError? } so callers can observe
   * delivery failures without every call site having to add a try/catch.
   * Callers remain free to ignore the return value — notifications are
   * still best-effort.
   */
});
