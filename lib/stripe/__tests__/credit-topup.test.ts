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
import { readFileSync } from "fs";
import { join } from "path";
import type Stripe from "stripe";

import { minimumSellablePackCents } from "@/lib/credits/pack-floor";

/**
 * The prices the five packs actually sell at, as corrected on 2026-09-06 after
 * three of them were found selling below the redemption floor. Pinned here
 * rather than read from Stripe: this file is a unit test, and the point of the
 * case is that the GUARD admits the real ladder.
 */
const CORRECTED_LADDER: Record<string, number> = {
  refill: 2500,
  starter: 9500,
  creator: 28200,
  studio: 69800,
  agency: 165600,
};


import { stripComments } from "@/__tests__/design/strip-comments";
import { CREDIT_PACKS } from "@/lib/credits/packs";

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
const mockCreateNotification = vi.fn(async (_input: unknown) => ({ ok: true }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (input: unknown) => mockCreateNotification(input),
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
  return acct?.balanceCredits.toNumber() ?? 0;
}

beforeEach(() => {
  fp.reset();
  mockRecordAlert.mockClear();
  mockCreateNotification.mockClear();
  // The buyer. A paid PRO by default — the handler now asks whether the account
  // can hold credits at all before it posts one, so the user row has to exist.
  fp.seedUser({ id: "u1", plan: "PRO" });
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
    expect(acct!.lifetimeGrantedCredits.toNumber()).toBe(100);
    expect(acct!.lifetimeSpentCredits.toNumber()).toBe(0);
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

  /**
   * ⬅️ ADDED 2026-08-08 with the four-size pack ladder (25 / 100 / 300 / 750).
   *
   * Until then every top-up was 100 credits, so "the replay credited the same
   * amount" was true by construction and untested. With packs of different
   * sizes it stops being free: `refId` is the session id, and if the SIZE were
   * not also part of the idempotency contract then a second delivery claiming
   * `credits: "750"` for a session that bought 25 would either double-credit or
   * silently upgrade the purchase.
   *
   * It cannot, because `postCreditEntry` compares the whole payload —
   * `amountCredits` included — and THROWS `IdempotencyPayloadMismatchError`
   * rather than acking (lib/credits/ledger.ts). Throwing is the right answer
   * even though it makes Stripe retry: the entry is already written, the money
   * is already right, and a mismatch means something upstream changed shape and
   * a human should see it.
   */
  it("⛔ a replay claiming a DIFFERENT pack size is REFUSED, never acked or upgraded", async () => {
    await creditTopupFromCheckoutSession(
      session({ metadata: { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "25" } }),
    );
    expect(await balanceOf("u1")).toBe(25);

    await expect(
      creditTopupFromCheckoutSession(
        // SAME session id, bigger claim.
        session({ metadata: { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "750" } }),
      ),
    ).rejects.toThrow();

    expect(await balanceOf("u1")).toBe(25);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("credits EXACTLY what the session's metadata says, at every pack size", async () => {
    // Derived from the real table so a pack added tomorrow is covered here.
    let expected = 0;
    for (const pack of CREDIT_PACKS) {
      await creditTopupFromCheckoutSession(
        session({
          id: `cs_${pack.id}`,
          metadata: {
            kind: CREDIT_TOPUP_KIND,
            userId: "u1",
            credits: String(pack.credits),
          },
        }),
      );
      expected += pack.credits;
      expect(await balanceOf("u1")).toBe(expected);
    }
    expect(fp.ledgerEntries.size).toBe(CREDIT_PACKS.length);
  });
});

/**
 * ═══ THE KEY IS THE SESSION, AND THAT MUST STAY TRUE BY INSPECTION ════════
 *
 * Every behavioural test above would still pass if the key were changed to
 * something else session-scoped, but the failure mode this guards is specific
 * and expensive: keying on the EVENT id. One session produces two events with
 * different ids and the same money (`checkout.session.completed` unpaid, then
 * `async_payment_succeeded` paid), so an event-keyed handler double-credits a
 * pack — permanently, because credits roll over.
 *
 * A source-level assertion is warranted because the tempting wrong key is the
 * OBVIOUS one, and because `creditTopupFromCheckoutSession` is not even handed
 * the event — a future refactor that passes it in would have to add the
 * parameter, and this test is what makes that visible.
 *
 * ⚠️ COMMENTS ARE STRIPPED FIRST. The module's own docblock discusses `event.id`
 * at length, explaining why it is the wrong key. Matching raw source would
 * punish the file for documenting the rule it obeys — a mistake this repo has
 * made before.
 */
describe("the idempotency key is derived from the SESSION, not the event", () => {
  const SRC = stripComments(
    readFileSync(join(process.cwd(), "lib/stripe/credit-topup.ts"), "utf8"),
  );

  it("is not vacuous — the stripped source still contains the handler", () => {
    expect(SRC).toContain("creditTopupFromCheckoutSession");
    expect(SRC.length).toBeGreaterThan(500);
  });

  it("keys on session.id", () => {
    expect(SRC).toMatch(/idempotencyKey:\s*`credit-topup:\$\{session\.id\}`/);
  });

  it("⛔ never reads an event id anywhere in the executable source", () => {
    expect(SRC).not.toMatch(/event/i);
  });

  it("refId is the SESSION id too — a replay must present an identical payload", () => {
    // NOT the PaymentIntent: `session.payment_intent` is absent on an unsettled
    // snapshot of the same session, so a PI refId would make the settled
    // delivery look like a different payload and throw instead of deduping.
    expect(SRC).toMatch(/refId:\s*session\.id/);
    expect(SRC).not.toMatch(/refId:\s*paymentIntentId/);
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

/**
 * ═══ THE SOURCE OF THE STRANDING ══════════════════════════════════════════
 *
 * This handler had NO plan check: it credited whatever account the metadata
 * named. A LITE user who reached checkout (a stale tab, a downgrade mid-flow,
 * a direct link) paid real money for credits that `debitCredits` structurally
 * never spends — money-shaped, unspendable, and silent.
 *
 * Silence is the bug. The customer was charged either way; the only question is
 * whether a human is told. Crediting the account hides it behind a number
 * nobody can use, so the handler now refuses and alerts CRITICAL — the same
 * treatment unusable metadata already gets, for the same reason.
 */
describe("a Stripe top-up for a LITE user does not silently strand money", () => {
  it("credits nothing, creates no account, and alerts CRITICAL", async () => {
    fp.seedUser({ id: "u1", plan: "LITE" });

    const res = await creditTopupFromCheckoutSession(session());

    expect(res.credited).toBe(false);
    expect(res.reason).toBe("CANNOT_HOLD_CREDITS");
    expect(fp.ledgerEntries.size).toBe(0);
    // No CreditAccount materialised for a plan that must never hold one.
    expect(fp.accounts.size).toBe(0);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "CRITICAL",
      code: "CREDIT_TOPUP_UNCREDITED",
      // The alert has to be actionable: which session, so a human can refund it.
      message: expect.stringContaining("cs_test_1"),
    });
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "CREDIT_TOPUP_UNCREDITED",
        dedupeKey: "credit-topup-uncredited:cs_test_1",
      }),
    );
  });

  it("⛔ INVERTED 2026-08-31 — a TRIAL-funded buyer IS credited, because they can spend it", async () => {
    // Owner, verbatim: *"but still issue credits"*. This asserted
    // `CANNOT_HOLD_CREDITS` until that ruling, on the reasoning that a trial
    // was never charged so a top-up would be a number rather than credits. A
    // trialing creator is metered now and spends for real, so refusing here
    // would BE the stranding this whole block exists to prevent — the customer
    // was charged and the balance is usable. The rule did not change: it is
    // still holdability, and the answer to it changed.
    //
    // ⛔ THIS IS NOT "TRIALS CAN BUY CREDITS". The refusal for that is at
    // CHECKOUT — `app/api/credits/topup/route.ts` 403s any `trialFunded`
    // caller (owner, same day: *"don't allow them to buy credits on trial"*),
    // so no session is minted in the first place. This path only decides what
    // to do with one that settled anyway.
    fp.seedUser({
      id: "u1",
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });

    const res = await creditTopupFromCheckoutSession(session());

    expect(res).toMatchObject({ credited: true, reason: "CREDITED" });
    expect(fp.ledgerEntries.size).toBe(1);
    // Nothing to page a human about — the money is not stranded.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("⛔ a LAPSED trial on a LITE row is STILL refused — LITE is untouched", async () => {
    // The other side, and the proof the inversion above is the TRIAL being
    // metered rather than this guard being weakened. Once the clock runs out
    // the row resolves to LITE/FREE, cannot spend, and the money is stranded
    // exactly as before.
    fp.seedUser({
      id: "u1",
      plan: "LITE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() - 86_400_000),
      trialDecisionMade: false,
    });

    const res = await creditTopupFromCheckoutSession(session());

    expect(res.credited).toBe(false);
    expect(res.reason).toBe("CANNOT_HOLD_CREDITS");
    expect(fp.ledgerEntries.size).toBe(0);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("a paid PRO buyer is unaffected — the refusal is not blanket", async () => {
    const res = await creditTopupFromCheckoutSession(session());
    expect(res).toMatchObject({ credited: true, reason: "CREDITED" });
    expect(mockRecordAlert).not.toHaveBeenCalled();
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

// ═══════════════════════════════════════════════════════════════════════════
describe("the money is reconciled against the credits (2026-09-06)", () => {
  /**
   * ⛔ THE HOLE. Everything else here range-checks `metadata.credits`;
   * `amount_total` was never read. Both halves are stamped by our own route,
   * but from DIFFERENT sources — the credits from the pack catalogue in code,
   * the price from `STRIPE_CREDIT_PACK_*_PRICE_ID`, an env var edited in a
   * dashboard. Measured on the QA lane: `amount_total: 30000` ($300, the
   * CREATOR pack) with `metadata.credits: "750"` (the STUDIO pack) credited
   * 750 — $750 of value for $300, silently, with the ledger memo recording
   * only the credits.
   *
   * ⛳ THE FLOOR, NOT THE LIST PRICE. An exact price match would refuse a
   * legitimate purchase after a coupon or a ladder rounding change, stranding a
   * paying customer — the failure `CANNOT_HOLD_CREDITS` exists to prevent. The
   * question asked is the owner's ruling: *"there shuold never be a case where
   * credits give me negative margin"*. A discount above the redemption floor
   * still credits.
   */
  it("refuses, alerts and posts NOTHING when the money is below the floor", async () => {
    const res = await creditTopupFromCheckoutSession(
      session({ amount_total: 30_000, metadata: {
        kind: CREDIT_TOPUP_KIND, userId: "u1", credits: "750",
      } } as never),
    );

    expect(res).toMatchObject({ credited: false, reason: "PRICE_MISMATCH", credits: 0 });
    expect(await balanceOf("u1")).toBe(0);
    expect(fp.ledgerEntries.size, "nothing may be written on a refusal").toBe(0);
  });

  it("credits every pack in the live ladder at its own price", async () => {
    // ⛳ THE HALF THAT PROVES THE GUARD IS NOT TOO TIGHT. A floor check that
    // also refuses real purchases is a worse bug than the one it replaced, so
    // every pack is driven through at the price it actually sells for.
    for (const pack of CREDIT_PACKS) {
      const cents = CORRECTED_LADDER[pack.id];
      expect(cents, `${pack.id} missing from the corrected ladder`).toBeDefined();
      const res = await creditTopupFromCheckoutSession(
        session({
          id: `cs_ladder_${pack.id}`,
          amount_total: cents,
          metadata: {
            kind: CREDIT_TOPUP_KIND,
            userId: "u1",
            credits: String(pack.credits),
          },
        } as never),
      );
      expect(
        res,
        `${pack.id}: ${pack.credits} credits at ${cents}c must credit — the floor ` +
          `is ${minimumSellablePackCents(pack.credits)}c`,
      ).toMatchObject({ credited: true, reason: "CREDITED", credits: pack.credits });
    }
  });

  it("does NOT refuse when Stripe sends no amount_total", async () => {
    // Absent means "not checkable here", not "suspicious". Refusing on absence
    // would strand real buyers to catch a case there is no evidence for — and
    // every other test in this file relies on that, since the shared fixture
    // carries no amount_total.
    const res = await creditTopupFromCheckoutSession(session());
    expect(res).toMatchObject({ credited: true, reason: "CREDITED" });
  });

  it("still credits a discount that stays ABOVE the floor", async () => {
    // A coupon is a legitimate reason for amount_total to be below list price.
    // One cent above the floor is the boundary, and it must credit.
    const credits = 300;
    const floor = minimumSellablePackCents(credits);
    const res = await creditTopupFromCheckoutSession(
      session({
        id: "cs_coupon",
        amount_total: floor,
        metadata: { kind: CREDIT_TOPUP_KIND, userId: "u1", credits: String(credits) },
      } as never),
    );
    expect(res).toMatchObject({ credited: true, reason: "CREDITED", credits });
  });
});
