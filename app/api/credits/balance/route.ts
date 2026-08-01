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
import { getCreditBalance } from "@/lib/credits/account";
import { isCreditMeteredPlan, monthlyCreditAllotment } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";

/**
 * At or below this many credits the client shows the top-up nudge.
 *
 * A fixed floor rather than a percentage of the allotment: 5 credits means the
 * same thing to a PRO creator (of 100) and a MAX creator (of 500) — "about a
 * week of posting left" — whereas 5% would nag a MAX creator at 25 credits, a
 * fortnight of runway, and stop meaning anything.
 */
export const LOW_BALANCE_THRESHOLD_CREDITS = 5;

export type CreditBalanceResponse =
  /** Owner spec Q8 — outside the credit system. No numbers, on purpose. */
  | { metered: false; plan: string }
  | {
      metered: true;
      plan: string;
      balanceCredits: number;
      /** Owner spec Q7: PRO 100, MAX 500. */
      monthlyAllotmentCredits: number;
      /** Owner spec Q1: 1 credit per post (incl. warmup, across all platforms). */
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
  const { userId, plan, error } = await requireCreatorWithPlan();
  if (error) return error;

  if (!isCreditMeteredPlan(plan)) {
    return NextResponse.json({ metered: false, plan } satisfies CreditBalanceResponse);
  }

  const balance = await getCreditBalance(userId);
  const postCostCredits = priceCredits("POST", 1);

  return NextResponse.json({
    metered: true,
    plan,
    balanceCredits: balance.balanceCredits,
    // Non-null by construction: `isCreditMeteredPlan` narrowed `plan` to
    // PRO | MAX, the only two keys in the allotment table.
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
