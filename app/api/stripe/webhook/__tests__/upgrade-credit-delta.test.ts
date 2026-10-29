/**
 * POST /api/stripe/webhook — A PLAN ACTIVATION POSTS NO CREDITS.
 *
 * Owner, 2026-10-23: "Just offer editing services for Pro and Max. Don't offer
 * any credits." Until then `activatePro` called `grantCreditsOnPlanActivation`
 * and this file pinned the 2026-09-03 PRO → MAX rule (grant the DIFFERENCE,
 * once). That grant is gone, so the same seam now pins its absence: an
 * activation, an upgrade and a redelivery storm write ZERO ledger rows and ZERO
 * `CreditCycleEvent` rows, and a balance the creator already holds (bought
 * top-ups) is never touched. Spec change, not a loosened test.
 *
 * Here the route runs against the REAL credit modules on the in-memory credit
 * store, with nothing in lib/credits mocked, so ANY grant writer the route
 * reaches, directly or through a helper, would show up in the rows asserted.
 *
 * The `StripeEvent` upsert is stubbed to report `succeeded: false` on every
 * call, so a replayed event id re-enters `dispatchStripeEvent` instead of being
 * fast-pathed by the event ledger.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── the credit store, shared by the route and the assertions ───────────────
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

// ── Stripe: the price → plan map is the whole point — the second delivery
//    carries a DIFFERENT price than the first. ─────────────────────────────
const planByPrice: Record<string, string> = { price_pro: "PRO", price_max: "MAX" };
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (id: string) => planByPrice[id] ?? null,
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => mockConstructEvent(...a) },
    subscriptions: { retrieve: (...a: unknown[]) => mockSubRetrieve(...a) },
  },
}));

vi.mock("@/lib/campaign-archive", () => ({ restoreCampaignsOnUpgrade: vi.fn() }));
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: vi.fn(),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();

const CUSTOMER = "cus_delta";
const USER_ID = "u_delta";

/**
 * The fake credit store models only the credit tables. `activatePro` also needs
 * `user.findMany({ where: { stripeCustomerId } })` and `user.update` — both wired
 * to the SAME `fp.users` map the credit engine resolves the allotment plan from,
 * so the plan the route writes is the plan the grant sizes against. That coupling
 * IS the seam under test; stubbing the two halves apart would put the bug back in
 * the blind spot.
 */
type MutableUser = Record<string, unknown>;

const prismaForRoute = {
  ...fp.client,
  user: {
    ...fp.client.user,
    async findMany(args: { where?: { stripeCustomerId?: string } } = {}) {
      const customerId = args.where?.stripeCustomerId;
      if (customerId === undefined) return fp.client.user.findMany(args);
      return [...fp.users.entries()]
        .map(([id, row]) => ({ id, ...(row as unknown as MutableUser) }) as MutableUser)
        .filter((row) => row.stripeCustomerId === customerId);
    },
    async update({ where, data }: { where: { id: string }; data: MutableUser }) {
      const row = fp.users.get(where.id) as unknown as MutableUser | undefined;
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
holder.current = prismaForRoute;

import { POST } from "../route";

/** What the creator already holds — e.g. bought top-ups. Never moved. */
const HELD = 37.5;

/** Billing anchor day 15 — an ordinary long-standing account. */
const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

function subscription(priceId: string) {
  return {
    id: "sub_delta",
    customer: CUSTOMER,
    status: "active",
    created: 1_700_000_000,
    cancel_at: null,
    metadata: {},
    items: { data: [{ id: "si_1", price: { id: priceId } }] },
  };
}

function makeReq(): NextRequest {
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers: new Headers({ "stripe-signature": "sig" }),
    body: "{}",
  });
}

/** Drive one signature-verified `customer.subscription.updated` through POST. */
async function deliver(eventId: string, priceId: string) {
  const sub = subscription(priceId);
  mockConstructEvent.mockReturnValue({
    id: eventId,
    type: "customer.subscription.updated",
    data: { object: sub },
  });
  mockSubRetrieve.mockResolvedValue(sub);
  const res = await POST(makeReq());
  expect(res.status).toBe(200);
}

async function seed(plan: "FREE" | "PRO" | "MAX") {
  fp.seedUser({
    id: USER_ID,
    plan,
    createdAt: ANCHOR_15,
    stripeSubscriptionId: "sub_delta",
  });
  // `stripeCustomerId` is not part of `FakeUserRow`; the route's customer
  // lookup is the only thing that reads it.
  (fp.users.get(USER_ID) as unknown as MutableUser).stripeCustomerId = CUSTOMER;
  await fp.client.creditAccount.create({ data: { userId: USER_ID, balanceCredits: HELD } });
}

async function balance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
  return acct?.balanceCredits.toNumber() ?? 0;
}

function ledgerRows() {
  return [...fp.ledgerEntries.values()].filter((e) => e.userId === USER_ID);
}

function cycleRows() {
  return [...fp.cycleEvents.values()].filter((e) => e.userId === USER_ID);
}

function plan(): unknown {
  return (fp.users.get(USER_ID) as unknown as MutableUser).plan;
}

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  fp.reset();
});

describe("plan activation posts no credits (owner, 2026-10-23)", () => {
  it.each(["PRO", "MAX"] as const)(
    "a %s activation with a positive balance writes 0 GRANT ledger rows and 0 CreditCycleEvent GRANT rows",
    async (target) => {
      await seed("FREE");

      await deliver(`evt_${target}`, target === "PRO" ? "price_pro" : "price_max");

      expect(plan()).toBe(target);
      expect(ledgerRows().filter((e) => e.type === "GRANT")).toHaveLength(0);
      expect(cycleRows().filter((e) => e.kind === "GRANT")).toHaveLength(0);
      expect(await balance()).toBe(HELD);
    },
  );

  it("PRO → MAX mid-cycle writes no PLAN_UPGRADE entry, and no entry at all", async () => {
    await seed("PRO");
    await deliver("evt_pro", "price_pro");

    // Stripe swaps the item in place (lib/stripe/live-plan-change.ts) and fires
    // `updated` carrying the MAX price.
    await deliver("evt_upgrade", "price_max");

    expect(plan()).toBe("MAX");
    expect(ledgerRows().filter((e) => e.refType === "PLAN_UPGRADE")).toHaveLength(0);
    expect(ledgerRows()).toHaveLength(0);
    expect(cycleRows()).toHaveLength(0);
    expect(await balance()).toBe(HELD);
  });

  it("REDELIVERY: the same upgrade event three times still writes nothing", async () => {
    await seed("PRO");
    for (let i = 0; i < 3; i++) await deliver("evt_upgrade", "price_max");

    expect(ledgerRows()).toHaveLength(0);
    expect(cycleRows()).toHaveLength(0);
    expect(await balance()).toBe(HELD);
  });

  it("a DOWNGRADE claws nothing back and the balance survives", async () => {
    await seed("MAX");
    await deliver("evt_down", "price_pro");

    expect(plan()).toBe("PRO");
    expect(ledgerRows()).toHaveLength(0);
    expect(await balance()).toBe(HELD);
  });
});
