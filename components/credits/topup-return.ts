"use client";

/**
 * What the browser remembers across the Stripe round trip, so the return can
 * say something TRUE.
 *
 * ⛔ THIS GRANTS NOTHING. Nothing written here reaches a server, and no number
 * in it is ever displayed as a balance. The webhook
 * (`app/api/stripe/webhook/route.ts`, `CREDIT_TOPUP_KIND`) is the only grantor
 * of credits — see the docblock at app/api/credits/topup/route.ts. This is a
 * BASELINE for a comparison, and the comparison reads the real balance from
 * `/api/credits/balance` on the way back.
 *
 * ═══ WHY A BASELINE AT ALL ════════════════════════════════════════════════
 * Stripe redirects the BROWSER to `success_url`; the credits are posted by a
 * separate server-to-server webhook. The two are not ordered, so the creator
 * can land back before the credits exist. Without a pre-purchase number, a
 * balance that is already correct on the first read and a balance that has not
 * moved yet look identical — one is a celebration and the other is "still
 * processing", and guessing between them is how somebody who just paid gets
 * told nothing, or gets told "done" against a stale number.
 *
 * `sessionStorage`, not `localStorage`: this belongs to ONE tab's checkout and
 * must not leak into another tab or outlive the browser session. Every access
 * is wrapped — a private window or a browser with site data blocked throws
 * here, and that must degrade to "we don't know the baseline", never to a
 * thrown render.
 */

const KEY = "ripple.topup.pending";

export interface PendingTopup {
  /**
   * What the SERVER said the pack contains — `credits` off the
   * `POST /api/credits/topup` response, which is resolved from
   * `CREDIT_PACKS` server-side. Never a number the page chose.
   */
  readonly credits: number;
  /** The metered balance immediately before leaving for Stripe. */
  readonly balanceBefore: number;
}

export function rememberTopup(pending: PendingTopup): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(pending));
  } catch {
    // No baseline. The return still polls and still celebrates a rise; it just
    // cannot name the pack size. Never a thrown render.
  }
}

/** Reads and CLEARS the record — a return is handled exactly once. */
export function takeTopup(): PendingTopup | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingTopup>;
    if (
      typeof parsed?.credits !== "number" ||
      typeof parsed?.balanceBefore !== "number" ||
      !Number.isFinite(parsed.credits) ||
      !Number.isFinite(parsed.balanceBefore)
    ) {
      return null;
    }
    return { credits: parsed.credits, balanceBefore: parsed.balanceBefore };
  } catch {
    return null;
  }
}

/**
 * ⬅️ MOVED to `components/credits/credits-changed.ts` on 2026-09-06, and NOT
 * re-exported from here.
 *
 * `CREDITS_CHANGED_EVENT` and `announceCreditsChanged` lived in this file, and
 * that address was the bug: a purchase-shaped module was the only home for
 * "the balance moved", so the only thing that ever fired it was the return leg
 * of BUYING credits. Nothing fired it when a post SPENT them and every readout
 * held a stale number until a hard reload (owner, 2026-09-06). It is now
 * `notifyCreditsChanged()`, named for the fact rather than for one of its
 * causes, and every spender calls it. A re-export left here would have been a
 * second name for one door, which is the drift the move exists to end.
 */
