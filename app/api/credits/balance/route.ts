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
import { monthlyCreditAllotment } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";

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
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ═══ WHY A TRIALING CREATOR STILL GETS `{ metered: false }` ══════════════
  // Re-verified 2026-09-01, because the comment that used to sit here asserted
  // two things that had BOTH become false and that is how this survived two
  // fixes. It said a trialing creator "has no CreditAccount and is never
  // charged". The second half is still true. The first half is not:
  // `trial@ripple.local` holds 27.5 credits today.
  //
  // `creditMetered` is `isCreditMeteredUser` (lib/credits/plans.ts:226), NOT
  // `isCreditMeteredPlan(plan)` — a trialing creator resolves to MAX, a metered
  // TIER, and is nonetheless outside the credit system.
  //
  // ⚠️ THE RULING THIS IMPLEMENTS IS 2026-08-13 (*"honestly just dont even do
  // credits for the trial"*) AND THE 2026-08-31 REDESIGN DID NOT FINISH
  // REPLACING IT. Owner, 2026-08-31: *"they have enough credits for 5 boosted
  // posts"*. Three pieces of that landed — `TRIAL_CREDIT_GRANT` (27.5, derived
  // in lib/credits/trial-grant.ts), the sidebar credits bar
  // (`trial.creditsRemaining`, lib/plan.ts:1569), and the local seed data. Two
  // did not:
  //   · NOTHING GRANTS IT. app/api/auth/register/route.ts:189 explicitly
  //     refuses to, under the 2026-08-13 reasoning. A real signup gets no
  //     CreditAccount; only `scripts/seed-trial-account.mts` makes one.
  //   · NOTHING SPENDS IT. `debitCreditsInTx` check (0b),
  //     lib/credits/debit.ts:214, and `quoteCredits`, lib/credits/debit.ts:415,
  //     both return NOT_CREDIT_METERED for a trial-funded user before any
  //     balance is read.
  //
  // ⛔ SO DO NOT "FIX" THIS BRANCH ALONE. Serving a trial a balance card and a
  // per-post price here would put a real-looking number on a control that
  // debits nothing, and the sidebar bar would sit frozen at 27.5 forever. This
  // route is CONSISTENT with the charge path today; making it inconsistent is
  // the worse bug. Finishing the 2026-08-31 ruling means turning on the grant
  // AND the debit AND this display in one change — see the report on ticket for
  // the enumerated blast radius.
  //
  // See lib/editor/creator-session.ts for the same predicate on the editor
  // session, and lib/credits/__tests__/trial-credit-grant-is-unwired.test.ts
  // for the pin on every claim above.
  if (!creditMetered) {
    // ADMIN is unmetered because it is never charged, not because its tier is
    // outside the product. Say so, so the funnel is visible to an admin
    // walking it. Checked BEFORE the generic branch — ADMIN also fails
    // `creditMetered`, so the order is what distinguishes them.
    if (plan === "ADMIN") {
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
    // Non-null in practice: `creditMetered` above is only true for PRO | MAX,
    // the two keys in the allotment table. `?? 0` because `creditMetered` is a
    // boolean and no longer TYPE-narrows `plan` the way `isCreditMeteredPlan`
    // did — the runtime guarantee is unchanged, the compile-time one moved.
    monthlyAllotmentCredits: monthlyCreditAllotment(plan) ?? 0,
    postCostCredits,
    editCostCredits: priceCredits("EDIT", 1),
    accountStatus: balance.status,
    currentCycleKey: balance.currentCycleKey,
    // "Low" is relative to what a post costs, not to an arbitrary number: a
    // balance under one post's price is not low, it is spent.
    lowBalance: balance.balanceCredits <= LOW_BALANCE_THRESHOLD_CREDITS,
  } satisfies CreditBalanceResponse);
}
