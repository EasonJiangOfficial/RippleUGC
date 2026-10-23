/**
 * THE BILLING INTERVAL, AND THE ONE PARSER THAT READS IT OFF A URL.
 *
 * ═══ THE BUG THIS FILE EXISTS FOR ═════════════════════════════════════════
 * The landing page's result chapter carries a Monthly/Yearly toggle over the
 * three plan cards. The choice DIED at the first click: every card linked to
 * `/register?plan=<tier>`, `app/register/page.tsx` forwarded only the tier on
 * to `/pricing?plan=<tier>`, and `app/pricing/page.tsx` opened on a hard
 * `useState<Interval>("yearly")` and never read a param. A visitor who
 * deliberately switched to Monthly, picked a plan and signed up landed on a
 * yearly checkout card. Three hops, and the answer was dropped at each one.
 *
 * ⚠️ THE DEFAULT IS THE CALLER'S, NOT THIS MODULE'S, and that is deliberate.
 * The landing cards open on MONTHLY (they sit under a monthly earnings figure,
 * and two monthly numbers compare) while `/pricing` opens on YEARLY. Both
 * defaults are owner decisions recorded where they are made; a default baked
 * in here would silently overrule one of them. This module only answers "is
 * this string a real interval?", which is the part that must not be written
 * twice.
 *
 * ⛔ NOT A SECOND `BillingInterval`. components/pricing/flow/storage.ts, which
 * remembers the toggle in `localStorage`, imports the type from here.
 */

/** The two ways this product bills. */
export const BILLING_INTERVALS = ["monthly", "yearly"] as const;

export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/**
 * A URL param, or anything else untrusted, read as an interval.
 *
 * ⚠️ JUNK FALLS BACK, IT NEVER THROWS AND IT NEVER GUESSES. `?interval=annual`
 * is not "probably yearly" — it is a value this product does not sell, so the
 * surface opens on its own default exactly as if nothing had been passed.
 * Trimmed and lower-cased first, because a hand-typed link is the whole reason
 * a validator is here rather than a cast.
 */
export function parseBillingInterval(
  raw: string | null | undefined,
  fallback: BillingInterval,
): BillingInterval {
  const value = (raw ?? "").trim().toLowerCase();
  return (BILLING_INTERVALS as readonly string[]).includes(value)
    ? (value as BillingInterval)
    : fallback;
}
