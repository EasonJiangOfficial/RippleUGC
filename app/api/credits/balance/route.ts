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
import { priceCredits } from "@/lib/credits/rates";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { includedEditsLeft, nextEditNeedsCredits } from "@/lib/editor/creator-requests";

export type CreditBalanceResponse =
  /** Owner spec Q8 — outside the credit system. No numbers, on purpose. */
  | { metered: false; plan: string }
  /**
   * ⛔ NO LONGER PRODUCED (2026-10-23): ADMIN and a full admin now get the
   * plain `{ metered: false, plan }` above. Kept in the union so the response
   * shape does not move for clients that still check `unlimited`.
   *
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
      /**
       * @deprecated ALWAYS 0 since 2026-10-23 (owner: *"Don't offer any
       * credits."*). No plan grants a monthly allotment; the balance is
       * purchased credits only. Kept on the wire until no client reads it.
       */
      monthlyAllotmentCredits: number;
      /**
       * ⛔ RETIRED 2026-10-21, ALWAYS 0. Posting costs no credits (owner:
       * *"disable the credits system except for editing"*). Kept on the wire
       * for ONE release only because the batch panel still reads it; drop it
       * once no client does. Never render it.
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
      /**
       * Does the next edit spend purchased credits? False while the trial or
       * the month's included Pro / Max edits cover it (and when editing is
       * unlimited or paused), so no surface sells a pack the creator does not
       * need. A boolean on purpose: the monthly limit is never sent.
       */
      nextEditNeedsCredits: boolean;
      /** An admin set this plan's monthly edit limit to 0: no edit is sent or sold. */
      editingPaused: boolean;
      /** Low only when the next edit needs credits and the balance is at the threshold. */
      lowBalance: boolean;
    };

export async function GET(): Promise<NextResponse> {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // PRO / MAX (a Max trial included) are metered: over-limit edits spend
  // purchased credits. Everyone else — LITE, FREE, the ADMIN plan, a full
  // admin — gets `{ metered: false }` with NO numbers, so no `?? 0`
  // downstream can invent a figure for a plan that has none.
  if (!creditMetered) {
    return NextResponse.json({ metered: false, plan } satisfies CreditBalanceResponse);
  }

  const [balance, included] = await Promise.all([
    getCreditBalance(userId),
    includedEditsLeft(userId, plan),
  ]);
  const needsCredits = nextEditNeedsCredits(included);

  return NextResponse.json({
    metered: true,
    plan,
    balanceCredits: balance.balanceCredits,
    // ⛔ ALWAYS 0 (2026-10-23): no plan grants credits. See the type.
    monthlyAllotmentCredits: 0,
    postCostCredits: 0,
    editCostCredits: priceCredits("EDIT", 1),
    accountStatus: balance.status,
    currentCycleKey: balance.currentCycleKey,
    nextEditNeedsCredits: needsCredits,
    editingPaused: included.editingPaused,
    // "Low" is the shared threshold (lib/credits/low-balance.ts), and only
    // once the plan no longer covers the next edit.
    lowBalance: needsCredits && balance.balanceCredits <= LOW_BALANCE_THRESHOLD_CREDITS,
  } satisfies CreditBalanceResponse);
}
