/**
 * U02 — a cancelled LITE subscription MUST be downgraded to FREE.
 *
 * `deactivatePro` pinned its updateMany WHERE to `plan IN (PRO, MAX)`. After the
 * V2 launch migration (prisma/manual/20260814120000_v2_all_users_to_lite.sql)
 * every non-ADMIN row is on LITE — including the ~60 rows that carry a live
 * Stripe subscription id — so EVERY cancellation matched 0 rows: the row kept
 * `plan='LITE'` and its now-dead `stripeSubscriptionId`, and the ex-customer
 * kept full paid access permanently. There is no other downgrade path and no
 * cron reconcile.
 *
 * `prisma.user.updateMany` is mocked with REAL filter semantics (it evaluates
 * the WHERE against an in-memory row and mutates it), so these tests assert the
 * PERSISTED row state — not a 200 status code, which the handler returns either
 * way.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
vi.mock("@/lib/stripe", () => ({
  planForPriceId: () => "LITE",
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: { retrieve: vi.fn() },
  },
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
type Row = {
  id: string;
  plan: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  trialEndsAt: Date | null;
};

/** The single in-memory user row under test. Reassigned per test. */
let row: Row;

const userFindManyMock = vi.fn(async () => [{ id: row.id }]);
/** Honest updateMany: evaluates the WHERE, mutates on match, returns count. */
const userUpdateManyMock = vi.fn(
  async (args: {
    where: { id: string; stripeSubscriptionId: string; plan?: { in: string[] } };
    data: Record<string, unknown>;
  }) => {
    const { where, data } = args;
    const matches =
      row.id === where.id &&
      row.stripeSubscriptionId === where.stripeSubscriptionId &&
      (where.plan?.in ? where.plan.in.includes(row.plan) : true);
    if (!matches) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  },
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: () => userFindManyMock(),
      updateMany: (a: unknown) => userUpdateManyMock(a as never),
    },
    stripeEvent: {
      upsert: async () => ({ id: "ledger_1", succeeded: false }),
      update: async () => ({}),
    },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/stripe/webhook/route";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeRow(overrides: Partial<Row> = {}): Row {
  return {
    id: "user_1",
    plan: "LITE",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1",
    stripePriceId: "price_lite",
    trialEndsAt: null,
    ...overrides,
  };
}

/** A signature-verified customer.subscription.deleted for cus_1 / sub_1. */
async function fireSubscriptionDeleted(eventId: string) {
  mockConstructEvent.mockReturnValue({
    id: eventId,
    type: "customer.subscription.deleted",
    data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
  });
  const headers = new Headers({ "stripe-signature": "sig" });
  return POST(
    new NextRequest("https://example.com/api/stripe/webhook", {
      method: "POST",
      headers,
      body: "{}",
    }),
  );
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("deactivatePro — the sold-tier downgrade set", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    row = makeRow();
  });

  it("downgrades a cancelled LITE subscriber to FREE and clears the dead sub id", async () => {
    row = makeRow({ plan: "LITE" });

    const res = await fireSubscriptionDeleted("evt_lite_1");

    expect(res.status).toBe(200);
    expect(row.plan).toBe("FREE");
    expect(row.stripeSubscriptionId).toBeNull();
    expect(row.stripePriceId).toBeNull();
  });

  it("still downgrades PRO (no regression)", async () => {
    row = makeRow({ plan: "PRO" });

    await fireSubscriptionDeleted("evt_pro_1");

    expect(row.plan).toBe("FREE");
    expect(row.stripeSubscriptionId).toBeNull();
  });

  it("still downgrades MAX and clears a trial grant", async () => {
    row = makeRow({ plan: "MAX", trialEndsAt: new Date("2099-01-01") });

    await fireSubscriptionDeleted("evt_max_1");

    expect(row.plan).toBe("FREE");
    expect(row.trialEndsAt).toBeNull();
  });

  it("never downgrades ADMIN (a comped account keeps its plan)", async () => {
    row = makeRow({ plan: "ADMIN" });

    await fireSubscriptionDeleted("evt_admin_1");

    expect(row.plan).toBe("ADMIN");
    expect(row.stripeSubscriptionId).toBe("sub_1");
  });

  it("is a no-op on a redelivery for a row already on FREE", async () => {
    row = makeRow({ plan: "FREE" });

    await fireSubscriptionDeleted("evt_free_1");

    expect(row.plan).toBe("FREE");
    // Untouched — not a redundant write that re-nulls already-null fields.
    expect(row.stripeSubscriptionId).toBe("sub_1");
  });

  it("does not downgrade when the cancelled sub is not the user's current one", async () => {
    row = makeRow({ plan: "LITE", stripeSubscriptionId: "sub_other_live" });

    await fireSubscriptionDeleted("evt_stale_1");

    expect(row.plan).toBe("LITE");
    expect(row.stripeSubscriptionId).toBe("sub_other_live");
  });
});
