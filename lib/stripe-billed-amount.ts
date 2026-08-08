/**
 * The amount Stripe ACTUALLY bills a subscription — read off the price object
 * that is already attached to every subscription payload.
 *
 * WHY THIS IS NOT OPTIONAL DETAIL: `planForPriceId` answers WHICH TIER a
 * subscription belongs to; nothing answered HOW MUCH it charges. Spec P4 ("No
 * migration of existing users") keeps grandfathered subscribers renewing on
 * RETIRED prices, so tier alone cannot price a customer — an early-bird MAX
 * subscriber on $49/mo and a new MAX subscriber on $349/mo are the same tier.
 * Persisting this pair (see `User.stripePriceAmountCents` / `stripePriceInterval`)
 * is what makes "what does this customer pay" answerable without calling Stripe.
 *
 * ⚠️ DELIBERATELY ITS OWN MODULE, NOT PART OF lib/stripe.ts.
 * Twelve test files `vi.mock("@/lib/stripe", ...)` with EXPLICIT factories that
 * enumerate the exports they need. Adding a new export to that barrel breaks
 * every one of them with "No <name> export is defined on the mock" — which is
 * the same hazard the repo already documents for the `@/lib/storage` barrel.
 * This function is PURE (it takes a Stripe object and returns two scalars; it
 * touches no client, no env, no network), so it has no reason to live behind
 * that mock boundary. Keep it here: adding to lib/stripe.ts would re-break
 * those suites and force every future mock to grow a field it does not use.
 *
 * `import type` is erased at compile time, so this module pulls in NO Stripe SDK.
 */
import type Stripe from "stripe";

/**
 * Costs NO extra API call — `subscription.items.data[0].price` is expanded on
 * webhook events and on `subscriptions.list`/`retrieve` responses alike.
 *
 * Returns nulls when the subscription carries no usable price (no items, a
 * metered price with `unit_amount: null`, or a non-recurring price). Null means
 * UNKNOWN and callers must leave the stored value untouched rather than writing
 * a zero — see the column docs on `User.stripePriceAmountCents`.
 */
export function subscriptionBilledAmount(subscription: Stripe.Subscription): {
  amountCents: number | null;
  interval: string | null;
} {
  const price = subscription.items?.data?.[0]?.price;
  // `?? null` NOT `|| null`: a genuine 0 (a 100%-off comped subscription) is
  // real information and must survive. Falsy-checking it here would silently
  // re-price a comped subscriber at full list.
  const amountCents = price?.unit_amount ?? null;
  const interval = price?.recurring?.interval ?? null;
  // Both or neither. An amount without an interval is ambiguous (34900 is
  // $349/mo or $29.08/mo depending on it) and an interval without an amount
  // prices nothing, so a half-known pair is discarded rather than half-stored.
  if (amountCents === null || interval === null) {
    return { amountCents: null, interval: null };
  }
  return { amountCents, interval };
}
