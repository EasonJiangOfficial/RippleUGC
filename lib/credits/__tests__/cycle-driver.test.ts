/**
 * `runCreditCycle` (lib/credits/cycle-driver.ts) — THE ENGINE'S ONLY CALLER.
 *
 * ═══ WHAT WOULD HAVE SHIPPED WITHOUT THIS ═════════════════════════════════
 * `grantCycleCredits` had ZERO call sites. The CHARGE path was wired, so every
 * credit-metered creator would have sat at a 0 balance and been refused
 * INSUFFICIENT_CREDITS on their first schedule attempt. The first test below is
 * the one that fails if the driver is ever reduced to a no-op.
 *
 * The other four claims, each a specific way this goes silently wrong:
 *   1. A BOUNDARY RUN EXPIRES NOTHING. ⚠️ 2026-07-31 — credits ROLL OVER,
 *      reversing owner spec Q2 ("Monthly allotment + top-ups, unused expire").
 *      The driver used to sweep the closing cycle's balance to zero before
 *      granting; that leg is gone. The tests below assert rollover as a POSITIVE
 *      property — balances accumulate across boundaries, purchased TOPUP credits
 *      survive, and NO EXPIRY entry or event is ever written by a run — so that
 *      re-adding a sweep in three months fails a named test rather than
 *      silently restoring behaviour the owner reversed.
 *   2. THE KEY IS THE BILLING PERIOD. Deriving it from `new Date()` double-grants
 *      every creator whose anchor is not the 1st, once per month, forever — and
 *      under rollover there is no sweep left to wash that away, so it compounds.
 *   3. REDELIVERY IS SAFE. A retried / overlapping / hand-re-run tick must grant
 *      nothing the second time and leave the balance untouched.
 *   4. ONE BAD USER MUST NOT COST EVERYONE ELSE THEIR MONTH.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

/**
 * ⬅️ 2026-08-08: the allotments MOVED (PRO 100→75, MAX 500→210). Read from the
 * policy module, never re-typed — this suite pins the DRIVER's idempotency and
 * rollover behaviour, not the size of an allotment. The allotment VALUES have
 * their own ratchets, with the owner's quote, in
 * lib/credits/__tests__/lite-not-metered.test.ts and
 * lib/__tests__/plan-pro-max-feature-parity.test.ts.
 */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;
/** One premium (partner warmup+post) charge — 2 credits at rate table v2. */
const PREMIUM_POST = priceCredits("PREMIUM_POST");

import { runCreditCycle, CREDIT_CYCLE_PAGE_SIZE } from "@/lib/credits/cycle-driver";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { debitCredits, quoteCredits } from "@/lib/credits/debit";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { assertCreditInvariant, postCreditEntry } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";

/** Anchor day 15 — deliberately NOT the 1st, so a wall-clock key differs. */
const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
/** Mid-period for an anchor-15 user: the 2026-07-15 cycle. */
const MID_CYCLE = new Date("2026-07-20T03:00:00.000Z");
/**
 * ⚠️ THE ANCHOR-15 USER'S PERIOD START — the day 2026-07-15 OPENS.
 *
 * Added with the V2-cutover fix. A driver run for an account that has NEVER
 * been granted anything now pays for the period ABOUT TO OPEN rather than the
 * one already running (cycle-driver.ts), so a suite that wants an account
 * holding the CONTAINING period's allotment must take its first tick HERE, on
 * the anchor day, not at `MID_CYCLE`. Every rollover test below that counts
 * allotments across boundaries opens with this date for exactly that reason —
 * their claims ("the balance carries", "top-ups survive") are unchanged; only
 * the day the FIRST tick lands moved.
 */
const FIRST_ANCHOR = new Date("2026-07-15T03:00:00.000Z");
/** The NEXT anchor day — the roll-over moment. */
const NEXT_ANCHOR = new Date("2026-08-15T03:00:00.000Z");
/** The anchor day AFTER that — a SECOND consecutive boundary. */
const THIRD_ANCHOR = new Date("2026-09-15T03:00:00.000Z");

/** A purchased top-up, as the Stripe webhook would post it. */
async function purchaseTopUp(userId: string, credits: number, key: string) {
  const account = await getOrCreateCreditAccount(userId);
  await postCreditEntry({
    creditAccountId: account.id,
    type: "TOPUP",
    amountCredits: credits,
    refType: "STRIPE_TOPUP",
    refId: key,
    idempotencyKey: key,
  });
}

const entryTypes = () => [...fp.ledgerEntries.values()].map((e) => e.type);

const balanceOf = async (userId: string) =>
  (await fp.client.creditAccount.findUnique({ where: { userId } }))?.balanceCredits.toNumber() ??
  null;

const eventsFor = async (userId: string) =>
  [...fp.cycleEvents.values()].filter((e) => e.userId === userId);

beforeEach(() => {
  fp.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("THE DRIVER GRANTS — the failure this unit exists to fix", () => {
  it("a PRO creator with no account gets an account and PRO's allotment", async () => {
    // ⚠️ MUTATION SENTINEL. Make `runCreditCycle` a no-op and this is the first
    // thing that fails. Before this module existed, THIS was production.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.granted).toBe(1);
    expect(s.grantedCredits).toBe(PRO_CREDITS);
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);
    // ⚠️ ADDED 2026-08-15. The amount assertions above were satisfied just as
    // happily by the V2-cutover DOUBLE GRANT — a first-ever grant taken
    // mid-period used to open 2026-07-15, the period this user was already
    // half-way through, and 2026-08-15 then granted again five days later. The
    // KEY is the only thing that distinguishes the two, so it is pinned here as
    // well as in its own block above.
    expect((await eventsFor("u_pro")).map((e) => e.cycleKey)).toEqual(["2026-08-15"]);
  });

  it("MAX gets its allotment and LITE gets nothing at all — not even an account (Q8)", async () => {
    fp.seedUser({ id: "u_max", plan: "MAX", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_lite", plan: "LITE", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(await balanceOf("u_max")).toBe(MAX_CREDITS);
    // A LITE user must never acquire a CreditAccount as a side effect of the
    // monthly cron — an account with a permanent 0 balance is the trap
    // lib/credits/plans.ts exists to prevent.
    expect(await balanceOf("u_lite")).toBe(null);
  });

  it("finds a real full admin on stored LITE and grants the MAX allotment", async () => {
    fp.seedUser({
      id: "u_admin",
      plan: "LITE",
      adminRole: "ADMIN",
      createdAt: ANCHOR_15,
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.scanned).toBe(1);
    expect(s.granted).toBe(1);
    expect(s.grantedCredits).toBe(MAX_CREDITS);
    expect(await balanceOf("u_admin")).toBe(MAX_CREDITS);
  });

  it("⚠️ RE-INVERTED 2026-08-13 — an ACTIVE TRIAL is NOT metered and is granted NOTHING", async () => {
    // ═══ THIS TEST HAS NOW BEEN INVERTED TWICE. READ BOTH REASONS. ═════════
    // Originally it asserted `balanceOf("u_trial") === MAX_CREDITS`. On
    // 2026-08-08 that was found to be a real bug — a trialing user was being
    // handed MAX's full PAID allotment on top of the registration grant — and
    // it was inverted to assert `TRIAL_GRANT_CREDITS` instead.
    //
    // On 2026-08-13 the owner removed credits from the trial altogether
    // ("honestly just dont even do credits for the trial"), so there is no
    // grant of any size: `lib/credits/trial-grant.ts` is deleted and
    // `rollUserCycle` skips a trial-funded user outright.
    //
    // ⚠️ ASSERTED ON THE SKIP, NOT JUST ON A NULL BALANCE. A bare
    // `balanceOf === null` would pass just as happily if the driver had stopped
    // SEEING trialing users entirely — and the difference matters, because
    // `plan: "MAX"` is what registration actually writes, so this row MUST
    // still be scanned and must be refused on purpose. `notMetered` is the
    // proof that the decision was made rather than missed.
    fp.seedUser({
      id: "u_trial",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    // SEEN — the candidate scan still reaches this row.
    expect(s.scanned).toBeGreaterThanOrEqual(1);
    // And DELIBERATELY REFUSED, not granted anything.
    expect(s.notMetered).toBe(1);
    expect(s.granted).toBe(0);
    expect(s.grantedCredits).toBe(0);
    // ⚠️ THE REGRESSION THIS EXISTS TO CATCH: falling through to the paid
    // allotment is strictly worse than the grant the owner just deleted.
    expect(await balanceOf("u_trial")).toBe(null);
    expect(await balanceOf("u_trial")).not.toBe(MAX_CREDITS);
  });

  it("a trialing account acquires NO CreditAccount and NO cycle event", async () => {
    // The LITE rule, now applying to the trial too (lib/credits/plans.ts's
    // header): materialising a zero-balance CreditAccount is the trap — it
    // looks like a legitimate metered account and the first code path that
    // debits it blocks that user forever. Absence of the row is what makes
    // "not metered" unambiguous.
    fp.seedUser({
      id: "u_trial2",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await runCreditCycle({ now: MID_CYCLE });
    // ⚠️ AND NOT ON A SECOND NIGHT EITHER. A daily cron runs ~7 times inside a
    // 7-day trial, so a leak here would compound rather than show up once.
    await runCreditCycle({ now: new Date(MID_CYCLE.getTime() + 86_400_000) });

    expect(await balanceOf("u_trial2")).toBe(null);
    const events = [...fp.cycleEvents.values()].filter(
      (e) => e.userId === "u_trial2",
    );
    expect(events).toHaveLength(0);
  });

  it("a PAYING subscriber whose trialEndsAt is still in the future keeps the FULL paid allotment", async () => {
    // Converting mid-trial does NOT clear `trialEndsAt` (only `deactivatePro`
    // does), so a real subscriber can carry a future trial date for days. They
    // are paying, so the trial rule must not touch them — this is the exact
    // shape that would break a naive `trialEndsAt > now` check.
    fp.seedUser({
      id: "u_converted",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: "sub_live_123",
      trialDecisionMade: true,
    });

    await runCreditCycle({ now: MID_CYCLE });

    expect(await balanceOf("u_converted")).toBe(MAX_CREDITS);
  });

  it("an operator-comped account (admin-override sentinel) also keeps the FULL paid allotment", async () => {
    // ANY truthy subscription id means committed, not trialing — the same
    // truthiness `needsTrialDecision` uses. A comped seat is a deliberate
    // decision, and metering it as a free trial would quietly cut it to 25.
    fp.seedUser({
      id: "u_comped",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: true,
    });

    await runCreditCycle({ now: MID_CYCLE });

    expect(await balanceOf("u_comped")).toBe(MAX_CREDITS);
  });

  it("an EXPIRED, undecided trial resolves to FREE and is NOT granted", async () => {
    // The other half of the same rule — `needsTrialDecision` wins over a stored
    // MAX. Registration sets plan = MAX and never auto-downgrades it, so
    // granting on the raw column would pay every lapsed signup.
    fp.seedUser({
      id: "u_lapsed",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-01-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.notMetered).toBe(1);
    expect(await balanceOf("u_lapsed")).toBe(null);
  });

  it("the ledger invariant holds for every account the driver touched", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    await runCreditCycle({ now: NEXT_ANCHOR }); // a second cycle rolled on top
    const accountId = (await fp.client.creditAccount.findUnique({
      where: { userId: "u_pro" },
    }))!.id;
    // Cached balance === the sum of every entry. A grant that wrote the balance
    // directly instead of appending a ledger row breaks this — and under
    // rollover the drift would never be reset away by a sweep either.
    await expect(assertCreditInvariant(accountId)).resolves.not.toThrow();
  });
});

describe("⚠️ V2 CUTOVER — A FIRST-EVER GRANT MUST NOT BUY THE PERIOD THEY ALREADY PAID FOR", () => {
  // ═══ THE $5.4k–$11.4k DEFECT, STATED AS A TEST ════════════════════════════
  // Until this block existed, `rollUserCycle` granted the period the user is
  // STANDING IN. At V2 cutover no subscriber has a CreditAccount, so the first
  // nightly tick opened a period that began BEFORE credits existed — and then
  // their createdAt anniversary opened the next one days later. TWO allotments
  // inside ONE Stripe billing month, for every existing subscriber, once, and
  // PERMANENTLY because credits roll over and nothing sweeps them.
  //
  // `activation.ts#activationCycleKey` already solved exactly this for the
  // checkout path ("the period you are standing in opened before you paid").
  // The cron now uses the same rule; these tests are what stops it drifting.

  it("THE DOUBLE GRANT: cutover + the next anniversary is ONE allotment, not two", async () => {
    // ⚠️ RED BEFORE THE FIX: balance 2 * PRO_CREDITS, keys
    // ["2026-07-15", "2026-08-15"]. That second allotment is the money.
    fp.seedUser({
      id: "u_sub",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_live_cutover",
    });

    // V2 ships. The 03:00 cron fires unattended, mid-period.
    const cutover = await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") });
    expect(cutover.granted).toBe(1);
    expect(await balanceOf("u_sub")).toBe(PRO_CREDITS);

    // 25 days later their createdAt anniversary comes round. Stripe has billed
    // them ONCE across that window, so there is exactly ONE allotment owed.
    const anniversary = await runCreditCycle({ now: NEXT_ANCHOR });

    expect(anniversary.granted).toBe(0);
    expect(anniversary.grantDuplicates).toBe(1);
    expect(await balanceOf("u_sub")).toBe(PRO_CREDITS);
    expect(await balanceOf("u_sub")).not.toBe(2 * PRO_CREDITS);
  });

  it("the first-ever grant is keyed to the period about to OPEN, not the one already running", async () => {
    // The KEY is the mechanism, so it is pinned directly: a fix that produced
    // the right balance by suppressing the grant would pass the test above and
    // starve the subscriber. This one says which period they were paid for.
    fp.seedUser({ id: "u_sub", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") });

    expect((await eventsFor("u_sub")).map((e) => e.cycleKey)).toEqual(["2026-08-15"]);
  });

  it("CREDITS STILL LAND ON THE FIRST TICK — the fix defers the PERIOD, never the money", async () => {
    // ⚠️ THE OTHER DIRECTION, AND THE ONE THAT COSTS SUBSCRIBERS INSTEAD OF THE
    // BUSINESS. "Skip a first-ever grant mid-period" also removes the double
    // grant — by giving every existing subscriber a ZERO balance for up to 30
    // days after cutover, which gates scheduling entirely. Not acceptable.
    fp.seedUser({ id: "u_sub", plan: "MAX", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") });

    expect(s.granted).toBe(1);
    expect(s.grantedCredits).toBe(MAX_CREDITS);
    expect(await balanceOf("u_sub")).toBe(MAX_CREDITS);
  });

  it("a user whose period opens TODAY is granted THAT period, undeferred", async () => {
    // The boundary of the rule. On the anchor day there is no unpaid stub to
    // skip past, so deferring would push their allotment a whole month out.
    fp.seedUser({ id: "u_sub", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: FIRST_ANCHOR });

    expect((await eventsFor("u_sub")).map((e) => e.cycleKey)).toEqual(["2026-07-15"]);
    expect(await balanceOf("u_sub")).toBe(PRO_CREDITS);
  });

  it("the deferral is ONE-TIME: from the second period on, every boundary grants again", async () => {
    // A rule that kept deferring would silently halve everyone's credits
    // forever. Three boundaries after cutover must be three allotments.
    fp.seedUser({ id: "u_sub", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") }); // grants 2026-08-15
    await runCreditCycle({ now: NEXT_ANCHOR }); // duplicate
    await runCreditCycle({ now: THIRD_ANCHOR }); // grants 2026-09-15
    await runCreditCycle({ now: new Date("2026-10-15T03:00:00.000Z") }); // grants 2026-10-15

    expect((await eventsFor("u_sub")).map((e) => e.cycleKey).sort()).toEqual([
      "2026-08-15",
      "2026-09-15",
      "2026-10-15",
    ]);
    expect(await balanceOf("u_sub")).toBe(3 * PRO_CREDITS);
  });

  it("A NIGHTLY RE-RUN INSIDE THE DEFERRED WINDOW GRANTS NOTHING", async () => {
    // The cron runs ~25 more times between cutover and the anniversary. The
    // deferred key is written to `currentCycleKey`, so every one of those ticks
    // hits the STRICTLY-GREATER guard and writes nothing. If the rule were
    // stateless-but-re-granting, this is where it would compound nightly.
    fp.seedUser({ id: "u_sub", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") });

    for (let d = 22; d <= 31; d += 1) {
      const s = await runCreditCycle({ now: new Date(`2026-07-${d}T03:00:00.000Z`) });
      expect(s.granted).toBe(0);
      expect(s.grantDuplicates).toBe(1);
    }

    expect(await balanceOf("u_sub")).toBe(PRO_CREDITS);
    expect(await eventsFor("u_sub")).toHaveLength(1);
  });

  it("an account that exists but was NEVER granted (top-up only) is deferred too", async () => {
    // `getOrCreateCreditAccount` materialises an account for a purchased
    // top-up, so "has an account" is NOT the same question as "has ever been
    // granted a cycle". Keying the rule on the account row would let this user
    // through and re-arm the double grant for anyone who bought credits first.
    fp.seedUser({ id: "u_topup", plan: "PRO", createdAt: ANCHOR_15 });
    await purchaseTopUp("u_topup", 20, "stripe-topup-pre-cutover");
    expect(await balanceOf("u_topup")).toBe(20);

    await runCreditCycle({ now: new Date("2026-07-21T03:00:00.000Z") });
    await runCreditCycle({ now: NEXT_ANCHOR });

    expect((await eventsFor("u_topup")).map((e) => e.cycleKey)).toEqual(["2026-08-15"]);
    expect(await balanceOf("u_topup")).toBe(20 + PRO_CREDITS);
  });
});

describe("A BOUNDARY RUN GRANTS AND EXPIRES NOTHING — credits ROLL OVER", () => {
  // ⚠️ 2026-07-31, REVERSING OWNER SPEC Q2. Q2 read "Monthly allotment +
  // top-ups, unused expire" and the driver used to sweep the closing cycle to
  // zero before granting. The owner changed their mind: credits roll over,
  // purchased credits included, with NO cap and NO inactivity expiry.
  //
  // These assertions are deliberately POSITIVE ("the balance accumulated", "no
  // EXPIRY entry exists") rather than an absence of code, because an absence of
  // code is exactly what somebody fills back in.

  it("⚠️ THE REVERSAL SENTINEL: a boundary run writes NO expiry, of any kind", async () => {
    // Re-add an expiry leg to `rollUserCycle` and this is the first thing that
    // fails — at BOTH layers: no negative EXPIRY ledger entry, and no EXPIRY
    // CreditCycleEvent (which a zero-balance sweep would still record).
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    // ⬅️ 2026-08-15: `FIRST_ANCHOR`, not `MID_CYCLE`. A first-ever grant taken
    // mid-period now opens the period ABOUT TO OPEN (the V2-cutover rule), so a
    // mid-period first tick would collapse the first two boundaries into one
    // and this sentinel would count two GRANTs where it means to count three.
    // The claim under test — a boundary writes NO expiry — is unchanged.
    await runCreditCycle({ now: FIRST_ANCHOR });
    await runCreditCycle({ now: NEXT_ANCHOR });
    await runCreditCycle({ now: THIRD_ANCHOR });

    expect(entryTypes()).not.toContain("EXPIRY");
    expect((await eventsFor("u_pro")).map((e) => e.kind)).toEqual(["GRANT", "GRANT", "GRANT"]);
    // Three allotments, none of them swept.
    expect(await balanceOf("u_pro")).toBe(3 * PRO_CREDITS);
  });

  it("the balance CARRIES ACROSS TWO CONSECUTIVE BOUNDARIES", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: FIRST_ANCHOR }); // opens 2026-07-15
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);

    await runCreditCycle({ now: NEXT_ANCHOR }); // opens 2026-08-15
    expect(await balanceOf("u_pro")).toBe(2 * PRO_CREDITS);

    await runCreditCycle({ now: THIRD_ANCHOR }); // opens 2026-09-15
    expect(await balanceOf("u_pro")).toBe(3 * PRO_CREDITS);
  });

  it("UNUSED CREDITS ROLL OVER — the leftover is ADDED to the new allotment, not swept", async () => {
    // ⚠️ THE MUTATION SENTINEL FOR THE OWNER'S REVERSAL. This test asserted the
    // exact opposite (a swept balance + `expired: 1`) until 2026-07-31.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR` — see the note on the reversal sentinel above.
    await runCreditCycle({ now: FIRST_ANCHOR });

    // Spend a fixed number of PREMIUM posts, leaving the rest unused at the end
    // of the period. Both the allotment and the per-post price moved on
    // 2026-08-08, so the quantities are DERIVED — a hard-coded "40 posts leaves
    // 60" silently became "80 credits spent" and would have measured nothing.
    const POSTS_SPENT = 10;
    const spent = POSTS_SPENT * PREMIUM_POST;
    for (let i = 0; i < POSTS_SPENT; i += 1) {
      await debitCredits({
        userId: "u_pro",
        plan: "PRO",
        action: "PREMIUM_POST",
        refType: "SCHEDULED_POST",
        refId: `p${i}`,
        idempotencyKey: `k${i}`,
      });
    }
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS - spent);

    await runCreditCycle({ now: NEXT_ANCHOR });

    // The leftover CARRIED and the new allotment was ADDED — not replaced.
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS - spent + PRO_CREDITS);
    expect(await balanceOf("u_pro")).not.toBe(PRO_CREDITS);
  });

  it("PURCHASED (TOPUP) CREDITS SURVIVE A BOUNDARY — the owner was explicit", async () => {
    // Purchased credits are not distinguished from granted ones at a boundary,
    // because the boundary does not touch the balance at all.
    fp.seedUser({ id: "u_max", plan: "MAX", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR` — see the note on the reversal sentinel above.
    await runCreditCycle({ now: FIRST_ANCHOR });
    await purchaseTopUp("u_max", 250, "stripe-topup-1");
    expect(await balanceOf("u_max")).toBe(MAX_CREDITS + 250);

    await runCreditCycle({ now: NEXT_ANCHOR });

    expect(await balanceOf("u_max")).toBe(2 * MAX_CREDITS + 250); // allotment + topup + allotment
    expect(entryTypes()).not.toContain("EXPIRY");
  });

  it("a run records ONLY grant events, and each names its OPENING cycle", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR` — see the note on the reversal sentinel above.
    await runCreditCycle({ now: FIRST_ANCHOR });
    await runCreditCycle({ now: NEXT_ANCHOR });

    const events = await eventsFor("u_pro");
    expect(events.filter((e) => e.kind === "GRANT").map((e) => e.cycleKey).sort()).toEqual([
      "2026-07-15",
      "2026-08-15",
    ]);
    expect(events.filter((e) => e.kind === "EXPIRY")).toEqual([]);
  });

  it("a DOWNGRADED user KEEPS their balance instead of having it swept", async () => {
    // Until 2026-07-31 a PRO → LITE downgrade had its "stranded" balance
    // expired at the next boundary. Under rollover the balance is simply theirs:
    // no new grant (LITE is outside the credit system, Q8), and no sweep.
    fp.seedUser({ id: "u_down", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    expect(await balanceOf("u_down")).toBe(PRO_CREDITS);

    fp.seedUser({ id: "u_down", plan: "LITE", createdAt: ANCHOR_15 });
    const s = await runCreditCycle({ now: NEXT_ANCHOR });

    expect(s.notMetered).toBe(1); // no new grant — LITE is outside the system
    expect(await balanceOf("u_down")).toBe(PRO_CREDITS); // ...and nothing was taken away
    expect(entryTypes()).not.toContain("EXPIRY");
  });

  it("A LAPSE TO FREE AND A LATER RESUBSCRIBE: the banked balance is still there", async () => {
    // Reachable only BECAUSE credits roll over — under expiry the balance was
    // gone by the next boundary. A lapsed user is scanned (they hold an
    // account), resolves to a non-metered plan, and is skipped without a sweep;
    // on resubscribe the new allotment lands ON TOP of what they banked.
    fp.seedUser({ id: "u_lapse", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    expect(await balanceOf("u_lapse")).toBe(PRO_CREDITS);

    // Subscription lapses: effective plan FREE.
    fp.seedUser({
      id: "u_lapse",
      plan: "FREE",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: null,
    });
    const lapsed = await runCreditCycle({ now: NEXT_ANCHOR });
    expect(lapsed.notMetered).toBe(1);
    expect(await balanceOf("u_lapse")).toBe(PRO_CREDITS); // dormant, not destroyed

    // ...and they come back on PRO.
    fp.seedUser({ id: "u_lapse", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: THIRD_ANCHOR });

    expect(await balanceOf("u_lapse")).toBe(2 * PRO_CREDITS);
  });

  it("NO OVERDRAFT: a rolled-over balance still cannot be spent below zero", async () => {
    // Rollover changes what the balance IS, never the floor under it.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR` — see the note on the reversal sentinel above.
    await runCreditCycle({ now: FIRST_ANCHOR });
    await runCreditCycle({ now: NEXT_ANCHOR }); // two allotments banked

    // ⬅️ DERIVED, not a literal 50. Two PRO allotments was 200 credits and 4
    // divided it exactly; after the 2026-08-08 re-derivation it is 110, which it
    // does NOT. A hard-coded iteration count would now either stop short (never
    // reaching the floor) or overshoot (hitting the refusal early, for a
    // different reason than the one under test). So the loop spends every WHOLE
    // edit the balance affords and the assertion is on the REMAINDER — which is
    // the more honest shape anyway: a real creator runs out mid-credit, not on
    // an exact boundary.
    const EDIT_CREDITS = priceCredits("EDIT");
    const banked = 2 * PRO_CREDITS;
    const affordable = Math.floor(banked / EDIT_CREDITS);
    const remainder = banked % EDIT_CREDITS;
    for (let i = 0; i < affordable; i += 1) {
      await debitCredits({
        userId: "u_pro",
        plan: "PRO",
        action: "EDIT",
        refType: "EDIT_JOB",
        refId: `j${i}`,
        idempotencyKey: `e${i}`,
      });
    }
    expect(await balanceOf("u_pro")).toBe(remainder);
    // Not a vacuous test: the balance left really is less than one edit.
    expect(remainder).toBeLessThan(EDIT_CREDITS);

    const refused = await debitCredits({
      userId: "u_pro",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "one-too-many",
      idempotencyKey: "e-over",
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("unreachable");
    expect(refused.reason).toBe("INSUFFICIENT_CREDITS");
    // Unchanged, and — the point of the test — never negative.
    expect(await balanceOf("u_pro")).toBe(remainder);
    expect(await balanceOf("u_pro")).toBeGreaterThanOrEqual(0);
  });
});

describe("LITE IS OUTSIDE THE CREDIT SYSTEM, AND ROLLOVER DID NOT CHANGE THAT (Q8)", () => {
  it("repeated boundaries never give a LITE user an account, an entry or an event", async () => {
    // "LITE has 0 credits" and "LITE is outside the credit system" look
    // identical in a table and behave in opposite ways. Rollover touched neither
    // — but it removed the sweep that used to be the ONLY other thing that could
    // have provisioned an account here, so the negative is re-pinned.
    fp.seedUser({ id: "u_lite", plan: "LITE", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: MID_CYCLE });
    await runCreditCycle({ now: NEXT_ANCHOR });
    await runCreditCycle({ now: THIRD_ANCHOR });

    expect(await balanceOf("u_lite")).toBe(null);
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
    expect(fp.cycleEvents.size).toBe(0);
  });

  it("a LITE user is never credit-CHECKED — no balance is ever consulted for them", async () => {
    fp.seedUser({ id: "u_lite", plan: "LITE", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });

    const q = await quoteCredits("u_lite", "LITE", "PREMIUM_POST", 1);
    expect(q.metered).toBe(false);
    expect(q.affordable).toBe(true); // NEVER an insufficient-credits block

    const res = await debitCredits({
      userId: "u_lite",
      plan: "LITE",
      action: "PREMIUM_POST",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "lite-1",
    });
    expect(res.ok).toBe(true);
    expect(res.metered).toBe(false);
    expect(fp.accounts.size).toBe(0);
  });
});

describe("THE KEY COMES FROM THE BILLING PERIOD, NOT THE CLOCK", () => {
  it("A NEW CALENDAR MONTH INSIDE THE SAME PERIOD GRANTS NOTHING", async () => {
    // ⚠️ THE MUTATION SENTINEL FOR THE CYCLE KEY, and the strongest form of it:
    // this asserts BEHAVIOUR, not a string. Swap `billingCycleKey` for a
    // `${y}-${m}` key off `new Date()` and the second run below mints "2026-08"
    // — a cycle key never seen before — so CreditCycleEvent's unique triple does
    // not fire, the grant lands, and the creator silently ends on double.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: new Date("2026-07-20T03:00:00Z") });
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);

    // 2026-08-01: a different MONTH, the same BILLING PERIOD (2026-07-15 →
    // 2026-08-15). This user has not earned a new allotment yet.
    const s = await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    expect(s.granted).toBe(0);
    expect(s.grantDuplicates).toBe(1);
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);
  });

  it("the recorded cycleKey is the period START, and it is not a month key", () => {
    // Pins the actual string the ledger will carry, so a silent format change
    // shows up here rather than in a reconciliation months later.
    const user = { createdAt: ANCHOR_15 };
    expect(billingCycleKey(user, new Date("2026-08-01T03:00:00Z"))).toBe("2026-07-15");
  });

  it("⚠️ INVERTED 2026-08-15 — a FIRST-EVER grant carries the period ABOUT TO OPEN", async () => {
    // ═══ THIS ASSERTION USED TO SAY "2026-07-15", AND THAT WAS THE MONEY BUG ══
    // The run below is a first-ever grant taken 17 days INTO the 2026-07-15
    // period. Keying it to 2026-07-15 pays this user for a period that opened
    // before credits existed for them — and then 2026-08-15 opens two weeks
    // later and pays them again. One Stripe charge, two allotments, permanent
    // (credits roll over; `expireCycleCredits` has no scheduled caller). At V2
    // cutover that is EVERY existing subscriber at once.
    //
    // The key is now the period about to open, which is the same rule
    // `activation.ts#activationCycleKey` already applies to the checkout path.
    // ⚠️ This does NOT weaken the property this test was written for. The key is
    // still derived from the BILLING PERIOD and never from the wall clock — a
    // `${y}-${m}` mutation yields "2026-08", which is neither string.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    const grant = (await eventsFor("u_pro")).find((e) => e.kind === "GRANT")!;
    expect(grant.cycleKey).toBe("2026-08-15");
    expect(grant.cycleKey).not.toBe("2026-07-15");
    // ...and it is exactly ONE grant, not the containing period plus the next.
    expect((await eventsFor("u_pro")).filter((e) => e.kind === "GRANT")).toHaveLength(1);
  });

  it("two users with DIFFERENT anchors roll over on different days", async () => {
    fp.seedUser({ id: "u_15th", plan: "PRO", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_1st", plan: "PRO", createdAt: new Date("2025-03-01T00:00:00Z") });

    // ⬅️ 2026-08-15: TWO opening ticks, one per anchor, instead of a single
    // mid-period tick. A first-ever grant taken mid-period is now keyed to the
    // period ABOUT TO OPEN (the V2-cutover rule, cycle-driver.ts), so a single
    // 07-20 tick would open 2026-08-01 and 2026-08-15 respectively and the
    // 08-01 assertion below would be measuring the deferral, not the anchors.
    // Landing each user's first grant ON their own anchor day puts both in the
    // ordinary steady state, which is what "different anchors roll over on
    // different days" is actually about.
    // 07-01 IS u_1st's anchor, so they open 2026-07-01 directly; u_15th is
    // mid-period there and is deferred to their own 2026-07-15. The 07-15 tick
    // is then a duplicate for both — it exists so the assertions below read
    // against a settled state rather than a half-opened one.
    await runCreditCycle({ now: new Date("2026-07-01T03:00:00Z") });
    await runCreditCycle({ now: FIRST_ANCHOR });
    expect(await balanceOf("u_15th")).toBe(PRO_CREDITS);
    expect(await balanceOf("u_1st")).toBe(PRO_CREDITS);

    // 2026-08-01 is the 1st-anchored user's new period, and still mid-period
    // for the 15th-anchored one. A single shared key cannot express this.
    const s = await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    expect(s.granted).toBe(1);
    expect(s.grantDuplicates).toBe(1);
    const keys = (await eventsFor("u_1st"))
      .filter((e) => e.kind === "GRANT")
      .map((e) => e.cycleKey)
      .sort();
    expect(keys).toEqual(["2026-07-01", "2026-08-01"]);
  });
});

describe("REDELIVERY IS SAFE — the driver run twice over the same state", () => {
  it("THE SECOND RUN GRANTS NOTHING AND THE BALANCE IS UNCHANGED", async () => {
    // The idempotency proof the brief asks for, stated end-to-end rather than
    // at the engine level: the whole DRIVER, run twice, at the same instant.
    fp.seedUser({ id: "u_a", plan: "PRO", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_b", plan: "MAX", createdAt: new Date("2025-03-02T00:00:00Z") });

    const first = await runCreditCycle({ now: MID_CYCLE });
    const balancesAfterFirst = [await balanceOf("u_a"), await balanceOf("u_b")];
    const ledgerAfterFirst = fp.ledgerEntries.size;
    const eventsAfterFirst = fp.cycleEvents.size;

    const second = await runCreditCycle({ now: MID_CYCLE });

    expect(first.granted).toBe(2);
    expect(second.granted).toBe(0);
    expect(second.grantedCredits).toBe(0);
    expect(second.grantDuplicates).toBe(2);
    expect([await balanceOf("u_a"), await balanceOf("u_b")]).toEqual(balancesAfterFirst);
    // Nothing was appended: no ledger entry, no cycle event.
    expect(fp.ledgerEntries.size).toBe(ledgerAfterFirst);
    expect(fp.cycleEvents.size).toBe(eventsAfterFirst);
  });

  it("re-running AFTER a roll-over neither re-grants nor disturbs the carried balance", async () => {
    // The rolled-over balance is the thing at risk from a replayed tick now: a
    // second grant for an already-granted period would be PERMANENT free money
    // (there is no sweep left to wash it away), and any re-added sweep would
    // destroy credits the user is entitled to keep.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR` — see the note on the reversal sentinel above.
    await runCreditCycle({ now: FIRST_ANCHOR });
    await runCreditCycle({ now: NEXT_ANCHOR });
    expect(await balanceOf("u_pro")).toBe(2 * PRO_CREDITS);

    await runCreditCycle({ now: NEXT_ANCHOR });
    await runCreditCycle({ now: new Date("2026-08-20T03:00:00Z") });

    expect(await balanceOf("u_pro")).toBe(2 * PRO_CREDITS);
    expect(entryTypes()).not.toContain("EXPIRY");
  });

  it("a run that redelivers on top of a HAND-MADE grant is still a no-op", async () => {
    // An operator ran `grantCycleCredits` manually for this cycle. The driver
    // must recognise it — idempotency is structural (the CreditCycleEvent
    // triple), not a matter of both callers choosing the same key.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCycleCredits({
      userId: "u_pro",
      plan: "PRO",
      cycleKey: "2026-07-15",
      credits: PRO_CREDITS,
      idempotencyKey: "a-completely-different-key",
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.granted).toBe(0);
    expect(s.grantDuplicates).toBe(1);
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);
  });
});

describe("BOUNDS — this iterates the user table", () => {
  it("pages with a cursor instead of loading every user at once", async () => {
    for (let i = 0; i < 25; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const spy = vi.spyOn(fp.client.user, "findMany");

    const s = await runCreditCycle({ now: MID_CYCLE, pageSize: 10 });

    expect(s.scanned).toBe(25);
    expect(s.granted).toBe(25);
    // 10 + 10 + 5 → the short page ends the walk; no unbounded findMany.
    expect(spy.mock.calls.length).toBe(3);
    for (const [args] of spy.mock.calls) {
      expect((args as { take: number }).take).toBeLessThanOrEqual(10);
    }
    // Every page after the first is cursor-anchored.
    expect((spy.mock.calls[0][0] as Record<string, unknown>).cursor).toBeUndefined();
    expect((spy.mock.calls[1][0] as Record<string, unknown>).cursor).toBeDefined();
  });

  it("stops at the user ceiling and says so, instead of walking the whole table", async () => {
    for (let i = 0; i < 12; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const s = await runCreditCycle({ now: MID_CYCLE, pageSize: 5, maxUsers: 7 });

    expect(s.truncated).toBe(true);
    expect(s.scanned).toBe(7);
    expect(s.granted).toBe(7);
  });

  it("never has more than `concurrency` roll-overs in flight", async () => {
    for (let i = 0; i < 20; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    let inFlight = 0;
    let peak = 0;
    const real = fp.client.$transaction.bind(fp.client);
    vi.spyOn(fp.client, "$transaction").mockImplementation((async (fn: never, o: never) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        // Yield so overlapping work can actually accumulate.
        await new Promise((r) => setTimeout(r, 0));
        return await real(fn, o);
      } finally {
        inFlight -= 1;
      }
    }) as never);

    await runCreditCycle({ now: MID_CYCLE, pageSize: 20, concurrency: 4 });

    expect(peak).toBeGreaterThan(1); // proves the pool really is concurrent
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("the shipped page size is a real bound, not a placeholder", () => {
    expect(CREDIT_CYCLE_PAGE_SIZE).toBeGreaterThan(0);
    expect(CREDIT_CYCLE_PAGE_SIZE).toBeLessThanOrEqual(1000);
  });
});

describe("PARTIAL FAILURE — one poisoned user must not cost everyone their month", () => {
  it("counts the failure and GRANTS EVERY OTHER USER", async () => {
    // Without isolation the walk is ordered by id, so the same suffix of users
    // would lose their allotment every night until a human noticed.
    for (const id of ["u1", "u2", "u3", "u4"]) {
      fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const real = fp.client.creditAccount.create.bind(fp.client.creditAccount);
    vi.spyOn(fp.client.creditAccount, "create").mockImplementation((async (args: never) => {
      if ((args as { data: { userId: string } }).data.userId === "u2") {
        throw new Error("simulated database failure for u2");
      }
      return real(args);
    }) as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.failed).toBe(1);
    expect(s.granted).toBe(3);
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
    expect(await balanceOf("u2")).toBe(null);
    expect(await balanceOf("u3")).toBe(PRO_CREDITS);
    expect(await balanceOf("u4")).toBe(PRO_CREDITS);
    // The failure is LOGGED with the user id — the driver swallows it, so this
    // and the cron's ERROR alert are the only signals it happened.
    expect(errors.mock.calls.some((c) => String(c[0]).includes("u2"))).toBe(true);
  });

  it("a failed user is retried, correctly, on the next tick", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    const real = fp.client.creditAccount.create.bind(fp.client.creditAccount);
    const spy = vi
      .spyOn(fp.client.creditAccount, "create")
      .mockImplementationOnce((async () => {
        throw new Error("transient");
      }) as never)
      .mockImplementation(real as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await runCreditCycle({ now: MID_CYCLE })).failed).toBe(1);
    expect(await balanceOf("u1")).toBe(null);

    const second = await runCreditCycle({ now: MID_CYCLE });

    expect(second.failed).toBe(0);
    expect(second.granted).toBe(1);
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
    spy.mockRestore();
  });

  it("A HALF-WRITTEN GRANT IS NEVER APPLIED TWICE BY THE RETRY", async () => {
    // The grant is two writes — the ledger entry, then the CreditCycleEvent —
    // and in production they share one transaction, so an event failure unwinds
    // the credits. ⚠️ THAT ROLLBACK IS NOT WHAT THIS TEST PROVES: the fake
    // Prisma's `$transaction` runs the callback and does NOT roll back on throw
    // (see __tests__/fake-prisma.ts), so no unit double here can demonstrate
    // atomicity. (The test this replaced claimed to; it passed for an arithmetic
    // coincidence — expire-then-grant landed on the same number either way.)
    //
    // What IS provable, and is the property that actually protects the money, is
    // the END STATE after the retry — identical whether the failed attempt was
    // rolled back or not, because `postCreditEntryInTx` dedupes on the
    // deterministic per-(account, cycle) idempotencyKey even when the missing
    // CreditCycleEvent lets the grant be re-attempted. Under rollover a second
    // allotment would be PERMANENT free money, so "exactly once" is the claim.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    // ⬅️ `FIRST_ANCHOR`, so the 2026-07-15 period is genuinely open before the
    // NEXT_ANCHOR tick below. Off a mid-period first tick the account would
    // already hold 2026-08-15, the NEXT_ANCHOR run would be a plain duplicate,
    // and the injected `creditCycleEvent.create` failure would never fire —
    // the test would pass while proving nothing.
    await runCreditCycle({ now: FIRST_ANCHOR });
    expect(await balanceOf("u_pro")).toBe(PRO_CREDITS);

    vi.spyOn(console, "error").mockImplementation(() => {});
    const realCreate = fp.client.creditCycleEvent.create.bind(fp.client.creditCycleEvent);
    const spy = vi
      .spyOn(fp.client.creditCycleEvent, "create")
      .mockImplementationOnce((async () => {
        throw new Error("grant leg failed after the ledger entry");
      }) as never)
      .mockImplementation(realCreate as never);

    const s = await runCreditCycle({ now: NEXT_ANCHOR });

    expect(s.failed).toBe(1);
    expect(s.granted).toBe(0);
    // The attempt left NO durable evidence of a completed grant, so the next
    // tick is obliged to retry it rather than treat it as done.
    expect(
      (await eventsFor("u_pro")).filter((e) => e.kind === "GRANT" && e.cycleKey === "2026-08-15"),
    ).toEqual([]);
    spy.mockRestore();

    // The retry completes the grant, and the allotment lands EXACTLY ONCE.
    const second = await runCreditCycle({ now: NEXT_ANCHOR });
    expect(second.failed).toBe(0);
    expect(await balanceOf("u_pro")).toBe(2 * PRO_CREDITS); // carried + new, never 3x
    expect(
      [...fp.ledgerEntries.values()].filter((e) => e.type === "GRANT" && e.cycleKey === "2026-08-15"),
    ).toHaveLength(1);

    // A third tick changes nothing — steady state.
    await runCreditCycle({ now: NEXT_ANCHOR });
    expect(await balanceOf("u_pro")).toBe(2 * PRO_CREDITS);
  });
});

describe("SCAN SCOPE — who the driver even looks at", () => {
  it("ignores users who are neither metered, trialing, nor holding an account", async () => {
    fp.seedUser({ id: "u_free", plan: "FREE", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_admin", plan: "ADMIN", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    // Only the PRO user is a candidate at all — FREE and ADMIN never enter the
    // scan, so they cost nothing per night.
    expect(s.scanned).toBe(1);
    expect(s.granted).toBe(1);
  });
});
