/**
 * POST /api/stripe/webhook — PRO → MAX MID-CYCLE GRANTS THE **DIFFERENCE**.
 *
 * Owner, 2026-09-03, verbatim: *"make sure that if a person is on pro and
 * upgrades to max the new credits arent just added on top it needs to calculate
 * the difference between max and pro and add the correct amount"*.
 *
 * ═══ WHY THIS FILE EXISTS ALONGSIDE THE TWO SUITES THAT ALREADY PASS ═══════
 * The delta arithmetic itself is proved in `lib/credits/__tests__/activation.test.ts`
 * ("tops a PRO cycle up to MAX's allotment"), and the webhook's *dispatch* is
 * proved in `./credit-wiring.test.ts`. Neither proves the SEAM, because
 * credit-wiring MOCKS `grantCreditsOnPlanActivation` — so if the route ever
 * activated the wrong plan, wrote the plan AFTER the grant, or granted twice per
 * event, both suites would stay green.
 *
 * Here the route runs against the REAL activation module on the in-memory credit
 * store, and the route's `user.update` writes the SAME row the grant then sizes
 * itself from. So the number asserted is the number a real
 * `customer.subscription.updated` would post to the ledger:
 *
 *     MAX − PRO, ONCE. Never MAX's full allotment, never MAX + PRO.
 *
 * ═══ THE REDELIVERY CASE IS DELIBERATELY NOT SHORT-CIRCUITED ══════════════
 * The `StripeEvent` upsert is stubbed to report `succeeded: false` on every
 * call, so a replayed event id re-enters `dispatchStripeEvent` instead of being
 * fast-pathed by the event ledger. That is the STRICT reading of "the same event
 * delivered three times grants once": it proves the CREDIT ledger's own
 * idempotency (the `credit-plan-topup:…` key and the `CreditCycleEvent` unique
 * triple), not merely that the webhook remembered the event id. Credits ROLL
 * OVER — a double grant is permanent free money and nothing sweeps it — so the
 * event-ledger dedupe must never be the only thing standing in the way.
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
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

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

const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;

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

function seed(plan: "PRO" | "MAX") {
  fp.seedUser({
    id: USER_ID,
    plan,
    createdAt: ANCHOR_15,
    stripeSubscriptionId: "sub_delta",
  });
  // `stripeCustomerId` is not part of `FakeUserRow`; the route's customer
  // lookup is the only thing that reads it.
  (fp.users.get(USER_ID) as unknown as MutableUser).stripeCustomerId = CUSTOMER;
}

async function balance(): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER_ID } });
  return acct?.balanceCredits.toNumber() ?? 0;
}

function grantEntries() {
  return [...fp.ledgerEntries.values()].filter((e) => e.userId === USER_ID);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  fp.reset();
  seed("PRO");
});

describe("customer.subscription.updated — PRO → MAX", () => {
  it("grants the DIFFERENCE, not MAX's allotment on top of PRO's", async () => {
    await deliver("evt_pro", "price_pro");
    expect(await balance()).toBe(PRO_CREDITS);

    // Stripe swaps the item in place (lib/stripe/live-plan-change.ts) and fires
    // `updated` carrying the MAX price.
    await deliver("evt_upgrade", "price_max");

    expect(await balance()).toBe(MAX_CREDITS);
    const entries = grantEntries();
    expect(entries).toHaveLength(2);
    const topup = entries.find((e) => e.refType === "PLAN_UPGRADE")!;
    // `Number(...)`: the fake's raw row holds a plain number; only rows read back
    // THROUGH a delegate are wrapped as `Prisma.Decimal`.
    expect(Number(topup.amountCredits)).toBe(MAX_CREDITS - PRO_CREDITS);
  });

  it("REDELIVERY: the same event id three times grants exactly once", async () => {
    await deliver("evt_pro", "price_pro");

    for (let i = 0; i < 3; i++) await deliver("evt_upgrade", "price_max");

    expect(await balance()).toBe(MAX_CREDITS);
    expect(grantEntries()).toHaveLength(2);
  });

  it("a SAME-PLAN update (card change, renewal date change) grants nothing", async () => {
    await deliver("evt_pro", "price_pro");
    await deliver("evt_noop", "price_pro");

    expect(await balance()).toBe(PRO_CREDITS);
    expect(grantEntries()).toHaveLength(1);
  });

  it("a DOWNGRADE claws nothing back and the balance survives", async () => {
    fp.reset();
    seed("MAX");
    await deliver("evt_max", "price_max");
    expect(await balance()).toBe(MAX_CREDITS);

    await deliver("evt_down", "price_pro");

    expect(await balance()).toBe(MAX_CREDITS);
    expect(grantEntries()).toHaveLength(1);
  });
});
