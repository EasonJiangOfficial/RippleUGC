"use client";

/**
 * "THE BALANCE MOVED" — one event, one dispatcher.
 *
 * `useCreditBalance` (components/credits/use-credit-balance.ts — the ONLY
 * client-side reader of `/api/credits/balance`) listens for this on every
 * mounted surface. Anything on the client that makes the server move the
 * balance calls {@link notifyCreditsChanged} once the response says it
 * succeeded, and every readout catches up.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * The event used to live in `topup-return.ts`, and it was fired from exactly
 * ONE place: the return leg of BUYING credits. Nothing fired it when a post
 * SPENT them, so every self-fetching readout held its first render until a hard
 * reload. Owner, 2026-09-06, after scheduling a boosted post: *"when I
 * scheduled a boosted post why didnt it charge me the credits, it didnt take it
 * away"*. It HAD charged them — `CreditLedgerEntry` DEBIT `PREMIUM_POST` −2.00,
 * `balanceAfter` 498.00 — and the rail still read 500. The money was right and
 * the DISPLAY was stale.
 *
 * A spend is exactly as much a change as a purchase, so the event now lives in
 * a file named for the FACT rather than for one of its causes. Putting it back
 * behind a purchase-shaped name is how the next spender forgets to fire it.
 *
 * ═══ THE TWO RULES ═════════════════════════════════════════════════════════
 * ⛔ ONLY ON A SUCCESSFUL RESPONSE. A 402 refusal spent nothing and a 403 never
 *    reached the ledger; firing on either costs a round trip to re-learn the
 *    number already on screen, and on a slow link it repaints a figure that
 *    never changed.
 * ⛔ NEVER COPY `window.dispatchEvent(new Event(...))` INTO A COMPONENT. Five
 *    copies of a string constant is how one surface drifts and starts lying
 *    again — which is the bug above, written in advance.
 */

/** Every mounted `useCreditBalance` re-reads when this fires. */
export const CREDITS_CHANGED_EVENT = "ripple:credits-changed";

export function notifyCreditsChanged(): void {
  try {
    window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT));
  } catch {
    // SSR, a worker, or a node-environment unit test of a client lib. The
    // surface that made the change has already told the creator what happened;
    // the readouts catch up on their next mount. Never a thrown submit — a
    // scheduled post must not be reported as failed because a nav readout
    // could not be nudged.
  }
}
