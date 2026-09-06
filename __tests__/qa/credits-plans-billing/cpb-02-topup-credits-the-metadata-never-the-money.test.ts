/**
 * credits-plans-billing-02 — a Stripe credit-pack top-up credits `metadata.credits` and never
 * looks at what was PAID.
 *
 * `creditTopupFromCheckoutSession` (lib/stripe/credit-topup.ts:162-190) range-checks `metadata.credits`
 * and nothing else: `session.amount_total`, `session.line_items` and the price id are never
 * read, and the pack→price mapping is an env var resolved at request time
 * (app/api/credits/topup/route.ts, lib/credits/packs.ts:364-410). One mis-set
 * `STRIPE_CREDIT_PACK_*_PRICE_ID` therefore charges one pack's price and credits another
 * pack's credits, with no alert and no test.
 *
 * MEASURED in lane credits_plans_billing: a signed `checkout.session.completed` with
 * `amount_total: 30000` ($300 — the CREATOR pack) and `metadata.credits: "750"` posted a
 * TOPUP of 750 credits ($750 of value at CREDIT_CENTS=100). The ledger memo records
 * "credit pack purchase (750 credits)" — the credits, never the money.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const posted: { amountCredits: number; memo: string | null }[] = [];
vi.mock("@/lib/credits", () => ({
  MAX_CREDIT_AMOUNT: 10_000_000,
  getOrCreateCreditAccount: vi.fn(async () => ({ id: "acct-1", balanceCredits: { toNumber: () => 0 } })),
  postCreditEntry: vi.fn(async (input: { amountCredits: number; memo?: string | null }) => {
    posted.push({ amountCredits: input.amountCredits, memo: input.memo ?? null });
    return {
      duplicate: false,
      entry: { id: "e1" },
      account: { balanceCredits: { toNumber: () => input.amountCredits } },
    };
  }),
}));
vi.mock("@/lib/credits/adjust", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveCreditHoldability: vi.fn(async () => ({ canHold: true, reason: null })),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn(async () => undefined) }));

const { creditTopupFromCheckoutSession } = await import("@/lib/stripe/credit-topup");

beforeEach(() => { posted.length = 0; });

describe("credits-plans-billing-02: the top-up must reconcile credits against the money paid", () => {
  it("refuses to credit 750 for a session that only collected the 300-credit pack's price", async () => {
    const session = {
      id: "cs_qa_cpb02", object: "checkout.session", mode: "payment", livemode: false,
      payment_status: "paid", payment_intent: "pi_qa_cpb02", currency: "usd",
      amount_total: 30_000, // $300 — the CREATOR pack
      metadata: { kind: "credit-topup", userId: "u1", credits: "750" }, // the STUDIO pack's credits
    } as never;

    const result = await creditTopupFromCheckoutSession(session);

    // THE DEFECT: it credits 750 and reports CREDITED, having never read amount_total.
    expect({ reason: result.reason, credits: result.credits }).not.toEqual({
      reason: "CREDITED", credits: 750,
    });
    expect(posted).toEqual([]);
  });
});
