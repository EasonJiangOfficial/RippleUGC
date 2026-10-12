/**
 * `GET /api/credits/balance` — the creator's Hyper Credits balance surface.
 *
 * Owner spec Q6, verbatim consequence: *"the block must be visible BEFORE the
 * user composes a post, not only when they press Schedule."* A creator cannot
 * act on a balance they have never been shown, so this endpoint exists to put
 * the number somewhere ambient — and, when it is low, to say so before the
 * Schedule button refuses.
 *
 * ═══ Q8 IS ENFORCED BY THE RESPONSE *SHAPE*, NOT BY A FLAG ═════════════════
 * "LITE isn't credit-metered at all." A non-metered plan gets
 * `{ metered: false }` and NOTHING ELSE — no balance, no price, no allotment,
 * not even a zero. That is deliberate and it is stronger than returning
 * `{ metered: false, balanceCredits: 0 }`: a client cannot render a number it
 * was never given, so no future refactor, no optimistic `?? 0`, and no
 * copy-paste of the metered branch can leak a credit figure to a LITE creator.
 * It also means the balance is never READ for them — `getCreditBalance` is
 * inside the metered branch, so a LITE creator's request never touches
 * `CreditAccount` at all (the same discipline as
 * `resolveCreatorEditRequestGate`, lib/editor/creator-requests.ts:71).
 *
 * ═══ THE PLAN IS THE **EFFECTIVE** PLAN ════════════════════════════════════
 * `requireCreatorWithPlan` resolves `effectivePlan(user)`. 135 of 139
 * production MAX users are trial-created and a lapsed trial still STORES
 * `MAX`, so reading the raw column would show a credit balance to people the
 * product treats as FREE.
 *
 * Read-only. It never creates a `CreditAccount`: `getCreditBalance` returns a
 * zero-balance VIEW for a user with no account rather than provisioning one, so
 * loading a page can never materialise a billing row.
 */
import { NextResponse } from "next/server";
import { LOW_BALANCE_THRESHOLD_CREDITS } from "@/lib/credits/low-balance";
import { getCreditBalance } from "@/lib/credits/account";
import { isCreditExempt } from "@/lib/credits/debit";
import { monthlyCreditAllotment } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { resolveActingUserId } from "@/lib/community";

export type CreditBalanceResponse =
  /** Owner spec Q8 — outside the credit system. No numbers, on purpose. */
  | { metered: false; plan: string }
  /**
   * ADMIN — also outside the credit system, but for the opposite reason: not
   * "this tier does not buy credits" (LITE) but "this account is never
   * charged". `debitCreditsInTx` returns NOT_CREDIT_METERED for ADMIN before
   * any balance is read, so an admin already could not be blocked; what was
   * missing was any way to SEE that, which made the credit funnel untestable
   * from an admin login.
   *
   * ⚠️ Still carries NO numeric field, so the Q8 guarantee above is untouched:
   * a client cannot render a figure it was never sent. "Unlimited" is a word,
   * not a balance, and there is deliberately no `balanceCredits: Infinity`.
   */
  | { metered: false; unlimited: true; plan: string }
  | {
      metered: true;
      plan: string;
      balanceCredits: number;
      /** Owner 2026-08-08: PRO 90, MAX 190. */
      monthlyAllotmentCredits: number;
      /**
       * What ONE **premium** post PLATFORM TARGET costs — the partner rail's
       * coupled warmup+post, 0.5 credits PER PLATFORM (owner 2026-08-12; was
       * 2 credits flat regardless of platform count, rate table v2).
       *
       * ⚠️ THIS IS A PER-PLATFORM UNIT PRICE, NOT A POST'S TOTAL. A whole
       * post's cost is this number times the selected platform count (up to
       * 4) — a client that renders it alone is showing the 1-platform floor.
       *
       * ⚠️ THE FIELD NAME IS UNCHANGED ON PURPOSE. It is the wire contract that
       * `components/credits/use-credit-balance.ts`, both credit cards and the
       * visual-regression fixtures already read; renaming it would be a
       * client/server break in the same commit as a price change, and the two
       * would be indistinguishable in a bug report. What it MEANS is documented
       * here and in the copy that renders it: API posting is FREE on every plan
       * and is bounded by `PLAN_LIMITS[plan].postsPerDay`, not by this number.
       */
      postCostCredits: number;
      /** Owner spec Q1: 4 credits per edit. */
      editCostCredits: number;
      /** Operator freeze — a frozen account can schedule nothing. */
      accountStatus: "ACTIVE" | "FROZEN";
      /** The billing period the balance belongs to. Unused credits ROLL OVER
       *  past its end — this REVERSES owner spec Q2 (2026-07-31). The key is
       *  informational only; no balance is swept when it changes. */
      currentCycleKey: string | null;
      lowBalance: boolean;
    };

export async function GET(): Promise<NextResponse> {
  const { userId, plan, creditMetered, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ═══ A TRIALING CREATOR IS METERED, AND SEES REAL NUMBERS (2026-08-31) ═══
  // Owner, verbatim: *"trial is run out of time"* / *"but still issue
  // credits"*. The comment that stood here through 2026-09-01 argued the
  // opposite and told the next reader not to change this branch alone. It was
  // right at the time and it is now spent: the grant, the debit and this
  // display all landed together, which is exactly the condition it set.
  //
  //   · GRANTED — `grantTrialCredits` (lib/credits/activation.ts) posts 27.5
  //     credits from every path that stamps a fresh `User.trialEndsAt`.
  //   · SPENT — `debitCreditsInTx` charges EDIT and PREMIUM_POST for real; its
  //     check (0b) is a tombstone comment now, not a branch.
  //   · SHOWN — this route, and `PremiumPostCostSuffix` downstream of it.
  //
  // `creditMetered` is `isCreditMeteredUser` (lib/credits/plans.ts), which
  // since that ruling agrees with `isCreditMeteredPlan` again — so a trialing
  // creator resolves to MAX and IS metered.
  //
  // ⛔ A ZERO BALANCE HERE DOES NOT END A TRIAL. Only the seven-day clock does
  // (`isTrialOver`, lib/trial-gate.ts). This route reports money; it is not a
  // gate and must never become one.
  //
  // ⚠️ LITE / FREE STILL GET `{ metered: false }` WITH NO NUMBERS, and ADMIN
  // still gets `unlimited`. Both fall into the branch below, unchanged — the
  // point of returning a payload with NO numeric fields is that no `?? 0`
  // downstream can invent a figure for a plan that has none.
  if (!creditMetered) {
    // ADMIN is unmetered because it is never charged, not because its tier is
    // outside the product. Say so, so the funnel is visible to an admin
    // walking it. Checked BEFORE the generic branch — ADMIN also fails
    // `creditMetered`, so the order is what distinguishes them.
    //
    // ⚠️ A FULL ADMIN RESOLVES TO MAX, NOT ADMIN (2026-10-12), so the plan
    // alone no longer finds them: ask the same predicate the debit refuses on.
    //
    // ⛔ NEVER DURING A "VIEW AS" (2026-10-12). A full-admin leader viewing a
    // creator would otherwise see THEIR OWN "Unlimited" on the creator's
    // render. Same rule as `impersonationViewPlanStatus` (creditUnlimited:
    // false). The cookie is only consulted on this branch, and this route still
    // serves the session user's own data — it never widens to the creator.
    if (
      (plan === "ADMIN" || (await isCreditExempt(userId))) &&
      !(await resolveActingUserId(userId)).impersonating
    ) {
      return NextResponse.json({
        metered: false,
        unlimited: true,
        plan,
      } satisfies CreditBalanceResponse);
    }
    return NextResponse.json({ metered: false, plan } satisfies CreditBalanceResponse);
  }

  const balance = await getCreditBalance(userId);
  const postCostCredits = priceCredits("PREMIUM_POST", 1);

  return NextResponse.json({
    metered: true,
    plan,
    balanceCredits: balance.balanceCredits,
    // ⚠️ A TRIAL'S ALLOTMENT IS ITS ONE-OFF GRANT, NOT MAX'S MONTHLY 190.
    // A trialing creator resolves to MAX, so `monthlyCreditAllotment(plan)`
    // would answer 190 — and that is a promise nothing keeps: the nightly cron
    // grants a trial NOTHING (`rollUserCycle`'s `isTrialFunded` early return,
    // lib/credits/cycle-driver.ts), because MAX's monthly allowance belongs to
    // a paying subscriber. The trial is funded ONCE, with `TRIAL_CREDIT_GRANT`.
    // Reporting 190 would render "27.5 of 190" on the balance card and imply a
    // refill that never arrives.
    //
    // Non-null otherwise: `creditMetered` is only true for PRO | MAX, the two
    // keys in the allotment table. `?? 0` because `creditMetered` is a boolean
    // and no longer TYPE-narrows `plan` the way `isCreditMeteredPlan` did — the
    // runtime guarantee is unchanged, the compile-time one moved.
    monthlyAllotmentCredits: trialFunded
      ? TRIAL_CREDIT_GRANT
      : (monthlyCreditAllotment(plan) ?? 0),
    postCostCredits,
    editCostCredits: priceCredits("EDIT", 1),
    accountStatus: balance.status,
    currentCycleKey: balance.currentCycleKey,
    // "Low" is relative to what a post costs, not to an arbitrary number: a
    // balance under one post's price is not low, it is spent.
    lowBalance: balance.balanceCredits <= LOW_BALANCE_THRESHOLD_CREDITS,
  } satisfies CreditBalanceResponse);
}
