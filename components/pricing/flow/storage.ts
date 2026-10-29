/**
 * The billing-interval preference for the landing pricing cards.
 *
 * ═══ WHAT THIS FILE WAS, AND WHY IT IS SMALL NOW ═══════════════════════════
 * It used to hold the earnings typeform's saved answers too. The typeform is
 * gone (owner, 2026-10-23: *"get rid of the typeform thing and just show the
 * pricing cards"*), so the answers, their scoped keys and their staleness rule
 * went with it. What is left is the one thing the cards still need: which way
 * the Monthly / Yearly toggle was pointing.
 *
 * ⚠️ NOTHING IS COMPUTED FROM IT. It selects which of two prices `PRICING`
 * already carries is printed. A bad or missing value falls back to MONTHLY,
 * which is the owner's default for the landing: the card's big number is the
 * monthly price.
 *
 * Every access is wrapped: `localStorage` throws in a private window and with
 * site data blocked, and the page must render without it.
 */
import type { BillingInterval } from "@/lib/pricing/interval";

/**
 * ⛳ RE-EXPORTED, NOT RESTATED. lib/pricing/interval.ts owns the union and the
 * parser that validates a URL param against it.
 */
export type { BillingInterval } from "@/lib/pricing/interval";

/** Precedent: `ripple.editor.locale`. */
export const INTERVAL_KEY = "ripple.pricing.interval";

/** The remembered interval, or MONTHLY. */
export function readInterval(): BillingInterval {
  try {
    return window.localStorage.getItem(INTERVAL_KEY) === "yearly"
      ? "yearly"
      : "monthly";
  } catch {
    // Blocked storage, a private window. Monthly, exactly as on a first visit.
    return "monthly";
  }
}

/** Remember it. Silent on failure. */
export function writeInterval(interval: BillingInterval): void {
  try {
    window.localStorage.setItem(INTERVAL_KEY, interval);
  } catch {
    /* storage unavailable: the toggle still works for this visit */
  }
}
