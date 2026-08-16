/**
 * ⛳ NET-PAID-NESS FOR AN ACCOUNT THAT IS NOT CREDIT-METERED AT ALL.
 *
 * `premiumPostChargeState` is the ONE place "has this post net-paid for the
 * premium rail?" is answered, and the reschedule seam in
 * `PATCH /api/posts/[id]` uses it to decide whether a post may STAY on the
 * partner rail. It used to answer that question by looking for a DEBIT row:
 * no `CreditAccount` ⇒ `paid: false`.
 *
 * A TRIAL-FUNDED creator has no `CreditAccount` — by design, and it is the
 * dominant population (`lib/scheduling/destination.ts` records 135 of
 * production's 140 MAX rows as trial-created). `debitCreditsInTx` check (0b)
 * returns `{ ok: true, metered: false }` for them and writes NO ledger entry,
 * so the sum is 0 for a post that was CORRECTLY free. Reading that 0 as
 * "unpaid" downgraded every trialing creator's premium post to the free API
 * rail at reschedule — while the four other rail re-resolutions, which route
 * through `recordScheduledPostPublishable` and never consult paid-ness, kept
 * handing the same post to the Sheet. The trial is sold as "5 videos with
 * autowarmup", and autowarmup IS this rail (lib/plan/premium-rail-gate.ts).
 *
 * `paid` means NOTHING IS OUTSTANDING, not "a DEBIT row exists".
 *
 * ⚠️ THE KEY MUST NOT MOVE. `refundUnplaceableScheduledPost` derives the
 * REFUND key from this function's `idempotencyKey`
 * (`${key}:unplaceable-refund`), and `recordScheduledPostPublishable` charges
 * under it. A predicate fix that shifted the key would silently strand every
 * refund and re-charge, so the key is asserted byte-for-byte here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  creditAccount: { findUnique: vi.fn(async (): Promise<unknown> => null) },
  user: { findUnique: vi.fn(async (): Promise<unknown> => null) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

/**
 * PARTIAL mock — only the ledger SUM is stubbed, so the metered path below is
 * the real `premiumPostChargeState` arithmetic over a ledger position this test
 * controls. Everything else in the module stays real.
 */
const refundableCreditsMock = vi.hoisted(() =>
  vi.fn(async () => ({
    chargedCredits: 2,
    alreadyRefundedCredits: 0,
    refundableCredits: 2,
  })),
);
vi.mock("@/lib/credits/refund", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/credits/refund")>()),
  refundableCredits: refundableCreditsMock,
}));

import { premiumPostChargeState, scheduledPostChargeKey } from "@/lib/scheduling/hooks";

const USER = "u_trial";
const POST = "post_1";

/** Today's key, written out rather than imported, so a drift is visible here. */
const KEY = `scheduled-post:${POST}:POST`;

function user(over: Record<string, unknown> = {}) {
  return {
    plan: "MAX",
    // In the FUTURE and no subscription ⇒ Ripple is paying ⇒ `isTrialFunded`.
    trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.creditAccount.findUnique.mockResolvedValue(null);
  db.user.findUnique.mockResolvedValue(null);
  refundableCreditsMock.mockResolvedValue({
    chargedCredits: 2,
    alreadyRefundedCredits: 0,
    refundableCredits: 2,
  });
});

describe("premiumPostChargeState — a NOT-credit-metered account owes nothing", () => {
  it("the key is what it always was, and it is what the refund key is built from", () => {
    expect(scheduledPostChargeKey(POST)).toBe(KEY);
  });

  it("⛳ a TRIAL-FUNDED creator with no CreditAccount is NET-PAID", async () => {
    db.user.findUnique.mockResolvedValue(user());

    const state = await premiumPostChargeState(USER, POST);

    // NOT a status code: the NET ledger position. Nothing was debited and
    // nothing ever can be (`debitCreditsInTx` check 0b), so nothing is
    // outstanding — the post keeps the premium rail it was granted.
    expect(state.paid).toBe(true);
    // BYTE-IDENTICAL. The charge key and `${key}:unplaceable-refund` both.
    expect(state.idempotencyKey).toBe(KEY);
    expect(`${state.idempotencyKey}:unplaceable-refund`).toBe(
      "scheduled-post:post_1:POST:unplaceable-refund",
    );
  });

  it("a trial creator who ALREADY decided is still trial-funded until the window ends", async () => {
    db.user.findUnique.mockResolvedValue(user({ trialDecisionMade: true }));

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(true);
    expect(state.idempotencyKey).toBe(KEY);
  });
});

describe("premiumPostChargeState — a METERED account is unchanged, and fail-closed", () => {
  it("a PRO creator with no CreditAccount has paid NOTHING", async () => {
    db.user.findUnique.mockResolvedValue(
      user({ plan: "PRO", trialEndsAt: null, stripeSubscriptionId: "sub_live" }),
    );

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(false);
    expect(state.idempotencyKey).toBe(KEY);
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was gated by a past `trialEndsAt`
  // alone — `isTrialFunded`'s old date check. The owner ruling deleted the
  // clock, and `CREDIT_EFFECTIVE_PLAN_SELECT` (this call path's whole input)
  // never selects `trialPostsPublished`, so a past date with no subscription
  // now reads as STILL trial-funded (see `isTrialFunded`'s docblock: absent
  // count "stays true indefinitely, and that is deliberate — strictly less
  // money, not more"). The real fact this test protects — a trial that has
  // genuinely ended is billed again — still holds; the fixture now models the
  // one signal this path DOES read: a real Stripe subscription, which ends
  // the exemption on `isTrialFunded`'s own first line.
  it("an EXPIRED trial that CONVERTED is metered again — the exemption ends with the window", async () => {
    db.user.findUnique.mockResolvedValue(
      user({
        trialEndsAt: new Date(Date.now() - 60_000),
        trialDecisionMade: true,
        stripeSubscriptionId: "sub_live",
      }),
    );

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(false);
  });

  it("an expired, UNDECIDED trial resolves to FREE — outside the credit system, so nothing is owed", async () => {
    // Not a loophole, and it is what `debitCredits` check (0) already does:
    // FREE is not credit-metered, so no charge can ever be collected and
    // nothing can be outstanding. It is also inert at every call site — FREE
    // is not `isExternalHandoffPlan`, so the post cannot reach the Sheet for
    // this answer to be ANDed with, and `recordScheduledPostPublishable`
    // returns at its non-metered gate before ever asking.
    db.user.findUnique.mockResolvedValue(
      user({ trialEndsAt: new Date(Date.now() - 60_000) }),
    );

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(true);
  });

  it("a COMPED account (any truthy subscription id) is metered, never trial-funded", async () => {
    db.user.findUnique.mockResolvedValue(
      user({ stripeSubscriptionId: "admin-override" }),
    );

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(false);
  });

  it("a MISSING user row is fail-CLOSED — a bug or a race, never a free tier", async () => {
    db.user.findUnique.mockResolvedValue(null);

    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(false);
    expect(state.idempotencyKey).toBe(KEY);
  });

  /**
   * ⛳ THE FAST PATH, PINNED BY ITS REAL PRECONDITION (revised 2026-08-14).
   *
   * This used to read "does not read the User at all when a CreditAccount
   * EXISTS", and the existence of the row was the wrong precondition — a
   * TRIAL-FUNDED creator who buys a credit pack gets one
   * (`lib/stripe/credit-topup.ts:158` materialises an account for any user id in
   * a paid session's metadata) and then sums 0, so answering them from the
   * ledger alone downgraded them off the rail their trial pays for.
   *
   * The precondition that actually holds is the NET POSITION, not the row: when
   * Σ DEBIT − Σ REFUND > 0, money was taken and not given back, so the post has
   * paid regardless of who the user turns out to be — and THAT is why the second
   * read is skippable. Same skipped read, stated for the reason that is true.
   */
  it("a NET-POSITIVE ledger answers alone — the User is never read", async () => {
    db.creditAccount.findUnique.mockResolvedValue({ id: "acct_1" });

    const state = await premiumPostChargeState(USER, POST);

    // Σ DEBIT (2) − Σ REFUND (0) > 0 ⇒ paid, on today's untouched arithmetic.
    expect(state.paid).toBe(true);
    expect(state.idempotencyKey).toBe(KEY);
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("a fully REFUNDED post is still unpaid, and its key still carries the refund", async () => {
    db.creditAccount.findUnique.mockResolvedValue({ id: "acct_1" });
    refundableCreditsMock.mockResolvedValue({
      chargedCredits: 2,
      alreadyRefundedCredits: 2,
      refundableCredits: 0,
    });

    // The ledger is NOT net-positive, so the User decides — and there is no row,
    // which is fail-CLOSED.
    const state = await premiumPostChargeState(USER, POST);
    expect(state.paid).toBe(false);
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
    expect(state.idempotencyKey).toBe(`${KEY}@r2`);
  });

  /**
   * ⛔ THE KEY IS DERIVED FROM THE LEDGER ON **EVERY** PATH, INCLUDING THE
   * NOT-METERED ONE. A shape that answered "not metered ⇒ paid" *before* reading
   * the ledger had to return the BARE key, because it had not counted the
   * refunds yet — and `refundUnplaceableScheduledPost` builds
   * `${key}:unplaceable-refund` from this value. A post carrying refunds would
   * then be refunded and re-charged under a key two characters different from
   * the one the ledger already claimed. Nothing in the code forbids a
   * not-metered account from carrying entries (it can have been metered when
   * they were written), so this is asserted rather than assumed.
   */
  it("a NOT-metered creator's key still carries the refund it is sitting on", async () => {
    db.creditAccount.findUnique.mockResolvedValue({ id: "acct_1" });
    db.user.findUnique.mockResolvedValue(user());
    refundableCreditsMock.mockResolvedValue({
      chargedCredits: 2,
      alreadyRefundedCredits: 2,
      refundableCredits: 0,
    });

    const state = await premiumPostChargeState(USER, POST);

    // Owes nothing — nothing is outstanding for an account the system does not
    // meter — but the key is the LEDGER's, never the bare one.
    expect(state.paid).toBe(true);
    expect(state.idempotencyKey).toBe(`${KEY}@r2`);
  });
});
