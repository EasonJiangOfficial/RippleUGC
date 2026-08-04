/**
 * `creditTopupFromCheckoutSession` (lib/stripe/credit-topup.ts) — the first and
 * only writer of a `TOPUP` ledger entry.
 *
 * THE REPLAY CASE IS THE POINT. One Checkout session can produce TWO events
 * (`checkout.session.completed` unpaid, then
 * `checkout.session.async_payment_succeeded` paid) and Stripe redelivers each
 * for up to 3 days. Credits roll over, so a double-credit is permanent. The
 * handler is keyed on the SESSION id for exactly that reason, and the tests
 * below assert the BALANCE after a replay, not a returned flag.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type Stripe from "stripe";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const mockRecordAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import {
  CREDIT_TOPUP_KIND,
  CREDIT_TOPUP_PACK_CREDITS,
  creditTopupFromCheckoutSession,
  creditTopupPriceId,
  isCreditTopupSession,
} from "@/lib/stripe/credit-topup";

type Session = Stripe.Checkout.Session;

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "cs_test_1",
    mode: "payment",
    payment_status: "paid",
    payment_intent: "pi_1",
    metadata: {
      kind: CREDIT_TOPUP_KIND,
      userId: "u1",
      credits: String(CREDIT_TOPUP_PACK_CREDITS),
    },
    ...overrides,
  } as unknown as Session;
}

async function balanceOf(userId: string): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct?.balanceCredits ?? 0;
}

beforeEach(() => {
  fp.reset();
  mockRecordAlert.mockClear();
});

describe("isCreditTopupSession", () => {
  it("matches only our own one-time top-up sessions", () => {
    expect(isCreditTopupSession(session())).toBe(true);
    // A portfolio payment shares mode "payment" — the kind is what separates them.
    expect(
      isCreditTopupSession(session({ metadata: { kind: "portfolio", portfolioId: "p1" } })),
    ).toBe(false);
    expect(isCreditTopupSession(session({ mode: "subscription" }))).toBe(false);
    expect(isCreditTopupSession(session({ metadata: null }))).toBe(false);
  });
});

describe("crediting a paid pack", () => {
  it("posts a TOPUP and moves the balance", async () => {
    const res = await creditTopupFromCheckoutSession(session());

    expect(res).toMatchObject({ credited: true, reason: "CREDITED", credits: 100 });
    expect(await balanceOf("u1")).toBe(100);

    const entry = [...fp.ledgerEntries.values()][0];
    expect(entry.type).toBe("TOPUP");
    expect(entry.amountCredits).toBe(100);
    expect(entry.refType).toBe("STRIPE_TOPUP");
    // The SESSION id, not the PaymentIntent — a replayed unsettled snapshot has
    // no PI, and a payload mismatch would THROW instead of acking.
    expect(entry.refId).toBe("cs_test_1");
    expect(entry.idempotencyKey).toBe("credit-topup:cs_test_1");
  });

  it("creates the CreditAccount when the buyer has none yet", async () => {
    expect(fp.accounts.size).toBe(0);
    await creditTopupFromCheckoutSession(session());
    expect(fp.accounts.size).toBe(1);
  });

  it("counts as GRANTED, not spent, in the lifetime rollups", async () => {
    await creditTopupFromCheckoutSession(session());
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.lifetimeGrantedCredits).toBe(BigInt(100));
    expect(acct!.lifetimeSpentCredits).toBe(BigInt(0));
  });
});

describe("REPLAY", () => {
  it("a redelivered event for the SAME session credits nothing", async () => {
    await creditTopupFromCheckoutSession(session());
    const replay = await creditTopupFromCheckoutSession(session());

    expect(replay).toMatchObject({ credited: false, reason: "REPLAY" });
    expect(await balanceOf("u1")).toBe(100);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("the unpaid→settled PAIR for one session credits exactly once", async () => {
    // `checkout.session.completed` for an async payment method: same session id,
    // not yet paid.
    const pending = await creditTopupFromCheckoutSession(
      session({ payment_status: "unpaid", payment_intent: null }),
    );
    expect(pending).toMatchObject({ credited: false, reason: "NOT_PAID" });
    expect(fp.ledgerEntries.size).toBe(0);

    // `checkout.session.async_payment_succeeded` — the money landed.
    const settled = await creditTopupFromCheckoutSession(session());
    expect(settled.credited).toBe(true);

    // …and then Stripe redelivers BOTH.
    await creditTopupFromCheckoutSession(
      session({ payment_status: "unpaid", payment_intent: null }),
    );
    await creditTopupFromCheckoutSession(session());

    expect(await balanceOf("u1")).toBe(100);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("two DIFFERENT sessions are two real purchases", async () => {
    await creditTopupFromCheckoutSession(session());
    await creditTopupFromCheckoutSession(session({ id: "cs_test_2" }));
    expect(await balanceOf("u1")).toBe(200);
  });
});

describe("refusals", () => {
  it("credits nothing for an unpaid session", async () => {
    const res = await creditTopupFromCheckoutSession(
      session({ payment_status: "unpaid" }),
    );
    expect(res).toMatchObject({ credited: false, reason: "NOT_PAID" });
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it.each([
    ["missing userId", { kind: CREDIT_TOPUP_KIND, credits: "100" }],
    ["missing credits", { kind: CREDIT_TOPUP_KIND, userId: "u1" }],
    ["non-numeric credits", { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "lots" }],
    ["zero credits", { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "0" }],
    ["negative credits", { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "-100" }],
    ["absurd credits", { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "999999999" }],
  ])("alerts CRITICAL and credits nothing on %s", async (_label, metadata) => {
    const res = await creditTopupFromCheckoutSession(
      session({ metadata: metadata as Stripe.Metadata }),
    );

    expect(res).toMatchObject({ credited: false, reason: "BAD_METADATA" });
    expect(fp.ledgerEntries.size).toBe(0);
    // The customer PAID. Silence here is a stolen $. Loud, and CRITICAL.
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "CRITICAL",
      code: "CREDIT_TOPUP_UNCREDITED",
    });
  });
});

describe("configuration", () => {
  it("reports the price id as UNCONFIGURED when the env var is unset or blank", () => {
    const prev = process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;
    try {
      delete process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;
      expect(creditTopupPriceId()).toBeNull();
      process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "   ";
      expect(creditTopupPriceId()).toBeNull();
      process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = " price_abc ";
      expect(creditTopupPriceId()).toBe("price_abc");
    } finally {
      if (prev === undefined) delete process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;
      else process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = prev;
    }
  });
});
