/**
 * NO PLAN CHANGE POSTS CREDITS — proved over the real in-memory ledger.
 *
 * Owner, 2026-10-23: "Just offer editing services for Pro and Max. Don't offer
 * any credits." This file used to pin that the price restore's
 * `customer.subscription.updated` reached `grantCreditsOnPlanActivation` and
 * posted no SECOND allotment in the same cycle. Neither the webhook nor the
 * live plan change calls that grant any more, so the file now pins the
 * stronger fact on both paths that used to: the restore swap's webhook and an
 * in-place PRO → MAX change write ZERO ledger rows and ZERO `CreditCycleEvent`
 * rows, and the balance the creator already holds is untouched.
 *
 * Nothing in lib/credits is mocked: any grant writer either path reaches would
 * land in the rows asserted. Stripe is a fake; nothing here reaches the network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const m = vi.hoisted(() => ({ constructEvent: vi.fn(), retrieve: vi.fn(), update: vi.fn() }));
const planByPrice: Record<string, string> = {
  price_pro_69: "PRO",
  price_pro_149: "PRO",
  price_max_99: "MAX",
};
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  getStripe: () => ({}),
  PLANS: {
    PRO: { monthlyPriceId: "price_pro_69", yearlyPriceId: "price_pro_588" },
    MAX: { monthlyPriceId: "price_max_99", yearlyPriceId: "price_max_948" },
  },
  planForPriceId: (id: string) => planByPrice[id] ?? null,
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => m.constructEvent(...a) },
    subscriptions: {
      retrieve: (...a: unknown[]) => m.retrieve(...a),
      update: (...a: unknown[]) => m.update(...a),
    },
  },
}));
vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn(), markPortfolioPaidFree: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
type Row = Record<string, unknown>;
holder.current = {
  ...fp.client,
  user: {
    ...fp.client.user,
    async findMany(args: { where?: { stripeCustomerId?: string } } = {}) {
      const customerId = args.where?.stripeCustomerId;
      if (customerId === undefined) return fp.client.user.findMany(args);
      return [...fp.users.entries()]
        .map(([id, row]) => ({ id, ...(row as unknown as Row) }) as Row)
        .filter((row) => row.stripeCustomerId === customerId);
    },
    async update({ where, data }: { where: { id: string }; data: Row }) {
      const row = fp.users.get(where.id) as unknown as Row | undefined;
      if (!row) throw new Error(`fake user.update: no user ${where.id}`);
      Object.assign(row, data);
      return { id: where.id, ...row };
    },
  },
  stripeEvent: {
    upsert: vi.fn(async () => ({ id: "ledger_1", succeeded: false })),
    update: vi.fn(async () => ({})),
  },
};

import { POST } from "@/app/api/stripe/webhook/route";
import { applyLivePlanChange } from "../live-plan-change";

const HELD = 42;
const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

function liveSub(priceId: string, unitAmount: number, metadata: Row = {}) {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    created: 1_700_000_000,
    cancel_at: null,
    cancel_at_period_end: false,
    metadata,
    items: {
      data: [{ id: "si_1", price: { id: priceId, unit_amount: unitAmount, recurring: { interval: "month", interval_count: 1 } } }],
    },
  };
}

async function seed(plan: "PRO" | "MAX") {
  fp.seedUser({ id: "u1", plan, createdAt: ANCHOR_15, stripeSubscriptionId: "sub_1" });
  (fp.users.get("u1") as unknown as Row).stripeCustomerId = "cus_1";
  await fp.client.creditAccount.create({ data: { userId: "u1", balanceCredits: HELD } });
}

async function balance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
  return acct?.balanceCredits.toNumber() ?? 0;
}

const ledgerRows = () => [...fp.ledgerEntries.values()].filter((e) => e.userId === "u1");
const cycleRows = () => [...fp.cycleEvents.values()].filter((e) => e.userId === "u1");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  fp.reset();
});

describe("no plan change posts credits", () => {
  it("the restore swap's customer.subscription.updated keeps PRO and writes nothing to the ledger", async () => {
    await seed("PRO");
    const sub = liveSub("price_pro_69", 6900, { userId: "u1", ripple_price_restore: "price_pro_69" });
    m.retrieve.mockResolvedValue(sub);
    m.constructEvent.mockReturnValue({ id: "evt_restore", type: "customer.subscription.updated", data: { object: sub } });

    const res = await POST(
      new NextRequest("https://example.com/api/stripe/webhook", {
        method: "POST",
        headers: new Headers({ "stripe-signature": "sig" }),
        body: "{}",
      }),
    );

    expect(res.status).toBe(200);
    expect((fp.users.get("u1") as unknown as Row).plan).toBe("PRO");
    expect(ledgerRows()).toHaveLength(0);
    expect(cycleRows()).toHaveLength(0);
    expect(await balance()).toBe(HELD);
  });

  it("an in-place PRO → MAX change writes no PLAN_UPGRADE entry, and no entry at all", async () => {
    await seed("PRO");
    m.retrieve.mockResolvedValue(liveSub("price_pro_69", 6900));
    m.update.mockResolvedValue({ ...liveSub("price_max_99", 9900), cancel_at: null });

    const res = await applyLivePlanChange({
      user: { id: "u1", plan: "PRO", stripeSubscriptionId: "sub_1", migratedFromV1At: null, createdAt: ANCHOR_15, v2LoyaltyClaimedAt: null },
      priceId: "price_max_99",
      interval: "monthly",
      fallbackTier: "MAX",
      successUrl: "https://app.test/ok",
      logLabel: "test",
    });

    expect(res?.status).toBe(200);
    expect(m.update).toHaveBeenCalledTimes(1);
    expect((fp.users.get("u1") as unknown as Row).plan).toBe("MAX");
    expect(ledgerRows().filter((e) => e.refType === "PLAN_UPGRADE")).toHaveLength(0);
    expect(ledgerRows()).toHaveLength(0);
    expect(cycleRows()).toHaveLength(0);
    expect(await balance()).toBe(HELD);
  });
});
