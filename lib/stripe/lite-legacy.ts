/**
 * THE OLD LITE PRICES ($49 / month, $528 / year) and the one rule that ties
 * `User.liteLegacyLimits` to them (owner, 2026-10-23, asked about the existing
 * Lite subscribers: "1. A", keep their price and old limits).
 *
 * A leaf module with NO import of `@/lib/stripe`, on purpose: dozens of tests
 * replace `@/lib/stripe` with a `vi.mock` factory, and a helper living there
 * would be missing from every one of them.
 */

/**
 * Every old Lite price id: `STRIPE_PRICE_LEGACY_LITE` (CSV, the older name,
 * also read by the code before 2026-10-23) plus
 * `STRIPE_PRICE_LEGACY_LITE_MONTHLY` / `_YEARLY`. Read at call time.
 */
export function legacyLitePriceIds(): string[] {
  return [
    process.env.STRIPE_PRICE_LEGACY_LITE,
    process.env.STRIPE_PRICE_LEGACY_LITE_MONTHLY,
    process.env.STRIPE_PRICE_LEGACY_LITE_YEARLY,
  ].flatMap((raw) =>
    (raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * THE `User.liteLegacyLimits` WRITE for a subscription now billed on
 * `nextPriceId` (which `planForPriceId` resolved to `nextPlan`), given the
 * price the row was on before. The old Lite limits go WITH the old Lite price:
 *   - LITE on an old Lite id                     → `true`;
 *   - the price CHANGED to anything else         → `false` (a switch to the new
 *     $29 / $288 Lite, or to Pro or Max: the old limits do not follow them);
 *   - the previous price unknown (null)          → `false` too, unless the
 *     legacy list is empty and the next plan is LITE (`{}`);
 *   - same price                                 → `{}`, the flag is left as is.
 * "Same price" keeps the flag on purpose: a renewal on an old id that the env
 * does not list yet must never clear it.
 */
export function liteLegacyLimitsWrite(
  prevPriceId: string | null | undefined,
  nextPriceId: string,
  nextPlan: string,
): { liteLegacyLimits?: boolean } {
  if (nextPlan === "LITE" && legacyLitePriceIds().includes(nextPriceId)) {
    return { liteLegacyLimits: true };
  }
  if (prevPriceId && prevPriceId === nextPriceId) return {};
  // The previous price is unknown: an admin Set FREE or the free decision
  // nulled it, or the row predates the column (most paying rows did). A price
  // that is not an old Lite id still clears the flag, so a flagged user who
  // buys the new $29 / $288 Lite cannot keep 3 / 40. The one exception is an
  // empty legacy list: then an old id cannot be told from a new one.
  if (!prevPriceId && nextPlan === "LITE" && legacyLitePriceIds().length === 0) {
    return {};
  }
  return { liteLegacyLimits: false };
}
