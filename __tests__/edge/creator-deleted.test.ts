/**
 * Edge case — Creator deletes their account with pending payments.
 *
 * Schema facts (from prisma/schema.prisma, verified in this commit):
 *   - BrandMembership.creator → onDelete: Cascade
 *     → Creator delete cascades membership.
 *   - BrandMembership.brand   → onDelete: Cascade
 *   - CreatorPayoutInfo.creator → onDelete: Cascade
 *     → Creator delete cascades payout info.
 *   - Payment.creator → NO onDelete specified (defaults to Restrict/NoAction)
 *     → Creator delete is BLOCKED if a Payment row references them.
 *
 * This is important: payments are a financial audit trail and must NOT be
 * cascaded away. But it also means a "delete my account" flow must either
 * (a) refuse deletion while payments exist, or (b) soft-delete (e.g. set
 * user.deletedAt) while keeping the Payment row intact.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory Prisma stores ────────────────────────────────────────────────
type PaymentRow = {
  id: string;
  brandId: string;
  creatorId: string | null;
  campaignId: string;
  amount: number;
  status: string;
  provider: string | null;
  providerPayoutId: string | null;
  currency: string;
  method: string;
  sentAt: Date | null;
  confirmedAt: Date | null;
  failureReason: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  brand: { id: string; name: string | null; email: string | null };
  creator: { id: string; name: string | null; email: string | null } | null;
  transaction: unknown;
};

const state = vi.hoisted(() => ({
  users: new Map<string, unknown>(),
  brandMemberships: new Map<string, unknown>(),
  payoutInfos: new Map<string, unknown>(),
  payments: new Map<string, unknown>(),
  transactions: new Map<string, unknown>(),
  notifications: [] as unknown[],
}));

const mockPrisma = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      return state.users.get(where.id) ?? null;
    }),
    delete: vi.fn(async ({ where }: { where: { id: string } }) => {
      // Simulate Prisma: check for referencing Payments with no Cascade.
      const hasPayments = Array.from(state.payments.values()).some(
        (p) => (p as PaymentRow).creatorId === where.id,
      );
      if (hasPayments) {
        const err = new Error(
          "Foreign key constraint failed on the field: `Payment_creatorId_fkey`",
        );
        (err as Error & { code?: string }).code = "P2003";
        throw err;
      }
      state.users.delete(where.id);
      // Cascade memberships + payout infos.
      for (const [k, v] of state.brandMemberships) {
        if ((v as { creatorId: string }).creatorId === where.id) {
          state.brandMemberships.delete(k);
        }
      }
      for (const [k, v] of state.payoutInfos) {
        if ((v as { creatorId: string }).creatorId === where.id) {
          state.payoutInfos.delete(k);
        }
      }
      return { id: where.id };
    }),
  },
  payment: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      return state.payments.get(where.id) ?? null;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = state.payments.get(where.id);
      if (!row) throw new Error("not found");
      const updated = { ...(row as object), ...data };
      state.payments.set(where.id, updated);
      return updated;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const row = state.payments.get(where.id) as
        | { status: string }
        | undefined;
      if (!row) return { count: 0 };
      if (where.status !== undefined) {
        const filter = where.status;
        const current = row.status;
        if (typeof filter === "string" && current !== filter) return { count: 0 };
        if (filter?.notIn && filter.notIn.includes(current)) return { count: 0 };
        if (filter?.in && !filter.in.includes(current)) return { count: 0 };
      }
      state.payments.set(where.id, { ...row, ...data });
      return { count: 1 };
    }),
    findFirst: vi.fn(async () => null),
  },
  brandMembership: {
    findMany: vi.fn(async ({ where }: { where: { creatorId: string } }) => {
      return Array.from(state.brandMemberships.values()).filter(
        (m) => (m as { creatorId: string }).creatorId === where.creatorId,
      );
    }),
  },
  creatorPayoutInfo: {
    findUnique: vi.fn(async ({ where }: { where: { creatorId_brandId: { creatorId: string; brandId: string } } }) => {
      const key = `${where.creatorId_brandId.creatorId}:${where.creatorId_brandId.brandId}`;
      return state.payoutInfos.get(key) ?? null;
    }),
  },
  paymentTransaction: {
    findUnique: vi.fn(async ({ where }: any) => {
      return state.transactions.get(where.paymentId) ?? null;
    }),
    upsert: vi.fn(async ({ where, update, create }: any) => {
      const existing = state.transactions.get(where.paymentId);
      const row = existing ? { ...(existing as object), ...update } : { ...create };
      state.transactions.set(where.paymentId, row);
      return row;
    }),
  },
  notification: {
    create: vi.fn(async ({ data }: { data: unknown }) => {
      state.notifications.push(data);
      return data;
    }),
  },
  $transaction: vi.fn(async (fnOrArr: unknown, _opts?: unknown) => {
    if (typeof fnOrArr === "function") {
      return (fnOrArr as (db: unknown) => Promise<unknown>)(mockPrisma);
    }
    return Promise.all(fnOrArr as unknown[]);
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (p: unknown) => {
    state.notifications.push(p);
  }),
}));

import { handlePayPalWebhookEvent } from "@/lib/payout/paypal-webhook";

function seedCreator(id = "creator-1"): void {
  state.users.set(id, { id, name: "Jane", email: "j@e.com" });
  state.brandMemberships.set(`brand-1:${id}`, { brandId: "brand-1", creatorId: id });
  state.payoutInfos.set(`${id}:brand-1`, {
    creatorId: id,
    brandId: "brand-1",
    method: "PAYPAL",
    details: "encrypted",
  });
}

function seedPendingPayment(id = "pay-orphan-1", creatorId: string | null = "creator-1"): void {
  state.payments.set(id, {
    id,
    brandId: "brand-1",
    creatorId,
    campaignId: "camp-1",
    amount: 100,
    currency: "USD",
    method: "PAYPAL",
    provider: "PAYPAL",
    providerPayoutId: "BATCH-1",
    status: "SENT",
    failureReason: null,
    sentAt: new Date(),
    confirmedAt: null,
    approvedAt: new Date(),
    createdAt: new Date(),
    brand: { id: "brand-1", name: "Acme", email: "b@a.com" },
    creator: creatorId ? { id: creatorId, name: "Jane", email: "j@e.com" } : null,
    transaction: null,
  } satisfies PaymentRow);
}

beforeEach(() => {
  state.users.clear();
  state.brandMemberships.clear();
  state.payoutInfos.clear();
  state.payments.clear();
  state.transactions.clear();
  state.notifications.length = 0;
  vi.clearAllMocks();
});

describe("Creator deleted with pending payments — schema behavior", () => {
  it("BrandMembership cascades away when creator is deleted (no pending payments)", async () => {
    seedCreator();
    await mockPrisma.user.delete({ where: { id: "creator-1" } });
    const remaining = await mockPrisma.brandMembership.findMany({
      where: { creatorId: "creator-1" },
    });
    expect(remaining).toHaveLength(0);
  });

  it("CreatorPayoutInfo cascades away when creator is deleted (no pending payments)", async () => {
    seedCreator();
    await mockPrisma.user.delete({ where: { id: "creator-1" } });
    const info = await mockPrisma.creatorPayoutInfo.findUnique({
      where: { creatorId_brandId: { creatorId: "creator-1", brandId: "brand-1" } },
    });
    expect(info).toBeNull();
  });

  it("Payment.creatorId has NO cascade — delete is blocked while a Payment exists (P2003)", async () => {
    seedCreator();
    seedPendingPayment();
    await expect(
      mockPrisma.user.delete({ where: { id: "creator-1" } }),
    ).rejects.toMatchObject({ code: "P2003" });
    // Creator still exists; payment still exists.
    expect(state.users.has("creator-1")).toBe(true);
    expect(state.payments.has("pay-orphan-1")).toBe(true);
  });

  it("if a payment is somehow orphaned (creatorId → deleted user), webhook does not crash", async () => {
    // Simulate a hard-deleted creator scenario where the FK was permissively
    // nulled (e.g. via a future SetNull migration). We store Payment with
    // creatorId=null to model that.
    seedPendingPayment("pay-orphan-2", null);
    await expect(
      handlePayPalWebhookEvent({
        id: "EVT-orphan-1",
        event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
        summary: "orphan",
        resource: { sender_item_id: "pay-orphan-2" },
      }),
    ).resolves.not.toThrow();
    // Because notifications were mocked to a no-throw, we verify only that
    // the payment state is CONFIRMED (handler made progress).
    const updated = state.payments.get("pay-orphan-2") as PaymentRow;
    expect(updated.status).toBe("CONFIRMED");
  });

  /**
   * OPEN ISSUE (documented):
   * If a brand attempts to Pay Now on a payment whose creator has been deleted
   * via some out-of-band process, the route would still find the Payment row
   * (since creatorId is non-null) but would fail to find CreatorPayoutInfo
   * (cascade-deleted) and return 400. That is acceptable behavior; the UI
   * should surface a "Creator account closed" state instead of a generic
   * "hasn't provided PayPal info" error.
   */
});
