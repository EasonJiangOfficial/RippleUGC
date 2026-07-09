/**
 * lib/ultra/cancel-legacy-subscription.ts — cancel an Ultra approvee's legacy
 * PRO/MAX Stripe subscription (Inc 9, owner decision table row 5: CANCEL).
 *
 * Called by the admin Ultra-approve route AFTER (and outside) the DB
 * transaction that flips the user to ULTRA — an already-approved creator must
 * never keep paying a legacy PRO/MAX subscription on top of Ultra.
 *
 * Contract:
 *   - NEVER throws. Stripe failures are returned as `{ ok: false, error }` so
 *     the caller can alert; the approval itself must never be blocked or
 *     rolled back by Stripe (billing cleanup is manual on failure).
 *   - Returns the list of subscription ids actually canceled so the caller
 *     can run a guarded cleanup of the user's billing pointer fields.
 *
 * Why not reuse `cancelStripeSubscription` (lib/plan.ts, the delete-user
 * path): it swallows errors (no failure signal for the caller's alert) and
 * its customer-level fallback blanket-cancels EVERY active subscription.
 *
 * Ownership + allowlist guard (do NOT define "legacy" as "not warmup"):
 *   - Direct path: the stored `sub_` id is RETRIEVED from Stripe first and
 *     canceled ONLY when it belongs to THIS creator's customer AND its price
 *     is a known legacy PRO/MAX plan price (`isLegacyPlanPriceId`). Any
 *     mismatch (wrong customer, the new Ultra sub, the warmup add-on, an
 *     unmapped price) → NO cancel, `ok:false` with a distinct reason so the
 *     caller alerts. A stored id must never be trusted blindly.
 *   - Fallback path: the same allowlist filters the customer's active subs —
 *     only known legacy PRO/MAX plan subscriptions are canceled. The new
 *     Ultra subscription and the org's VA-warmup ADD-ON (a separate Stripe
 *     subscription, see lib/stripe.ts WARMUP_ADDON) both survive.
 */
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { getStripe, isLegacyPlanPriceId } from "@/lib/stripe";

export interface CancelLegacySubscriptionInput {
  userId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

export type CancelLegacySubscriptionResult =
  | { ok: true; canceled: string[] }
  | { ok: false; error: string };

/**
 * Extract the customer id from a retrieved subscription. `customer` is a bare
 * id string when unexpanded, or an expanded (possibly deleted) customer object
 * with an `id`. Returns null for anything else so an ownership check can never
 * pass on a missing/foreign customer.
 */
function stripeCustomerFromSub(sub: {
  customer?: string | { id?: string } | null;
}): string | null {
  const { customer } = sub;
  if (typeof customer === "string") return customer;
  if (customer && typeof customer === "object") return customer.id ?? null;
  return null;
}

export async function cancelLegacyStripeSubscription(
  input: CancelLegacySubscriptionInput,
): Promise<CancelLegacySubscriptionResult> {
  const { userId, stripeCustomerId, stripeSubscriptionId } = input;

  try {
    const stripe = getStripe();

    if (isRealStripeSubscriptionId(stripeSubscriptionId)) {
      // NEVER trust the stored id blindly. Retrieve it and cancel ONLY when it
      // still belongs to THIS creator's customer AND sits on a known legacy
      // PRO/MAX price. This refuses to touch the new Ultra sub, the warmup
      // add-on, a re-pointed/foreign subscription, or an unmapped price.
      const subscription =
        await stripe.subscriptions.retrieve(stripeSubscriptionId);
      const subCustomerId = stripeCustomerFromSub(subscription);
      const subPriceId = subscription.items?.data?.[0]?.price?.id ?? null;

      if (!stripeCustomerId || subCustomerId !== stripeCustomerId) {
        return {
          ok: false,
          error: `stored subscription ${stripeSubscriptionId} does not belong to the creator's Stripe customer (sub customer=${
            subCustomerId ?? "<none>"
          }, expected=${stripeCustomerId ?? "<none>"}) — refusing to cancel`,
        };
      }
      if (!isLegacyPlanPriceId(subPriceId)) {
        return {
          ok: false,
          error: `stored subscription ${stripeSubscriptionId} is not on a known legacy PRO/MAX price (price=${
            subPriceId ?? "<none>"
          }) — refusing to cancel`,
        };
      }

      // Already canceled in Stripe (e.g. the webhook or a manual dashboard
      // cancel beat us): calling `cancel` again THROWS, which would surface a
      // false "cancel it manually" ERROR alert for a sub that is already
      // dead. Treat it as success and return the id so the caller's guarded
      // cleanup clears the stale billing pointer.
      if (subscription.status === "canceled") {
        return { ok: true, canceled: [stripeSubscriptionId] };
      }

      // `subscriptions.del` does not exist in stripe v20 — `cancel` with
      // prorate:false is the proven in-repo call (lib/plan.ts:545).
      await stripe.subscriptions.cancel(stripeSubscriptionId, {
        prorate: false,
      });
      return { ok: true, canceled: [stripeSubscriptionId] };
    }

    // Stored id is null or the ADMIN_OVERRIDE sentinel ("admin-override",
    // lib/plan.ts) — not a real `sub_` id. The customer record may still hold
    // a live legacy plan subscription (e.g. an operator-granted user who
    // previously paid), so fall back to listing the customer's subs and
    // cancel ONLY the ones on a known legacy PRO/MAX price — never the new
    // Ultra sub and never the VA-warmup add-on.
    if (!stripeCustomerId) return { ok: true, canceled: [] };

    // status:"all" + explicit still-billable filter, NOT status:"active": a
    // past_due / unpaid / trialing legacy sub still invoices (or will) and
    // would survive an active-only sweep, leaving the creator double-billed.
    // Stripe list semantics (SDK v20 SubscriptionListParams.status): "all"
    // returns every status; we then keep exactly the states that can still
    // bill. Terminal states (canceled, incomplete_expired) and never-started
    // ones (incomplete, paused) are excluded — canceling a canceled sub
    // throws.
    const CANCELABLE_STATUSES = [
      "active",
      "past_due",
      "trialing",
      "unpaid",
    ] as const;
    const subs = await stripe.subscriptions.list({
      customer: stripeCustomerId,
      status: "all",
      limit: 10,
    });
    const legacyPlanSubs = subs.data.filter(
      (sub) =>
        (CANCELABLE_STATUSES as readonly string[]).includes(sub.status) &&
        isLegacyPlanPriceId(sub.items?.data?.[0]?.price?.id ?? null),
    );
    await Promise.all(
      legacyPlanSubs.map((sub) =>
        stripe.subscriptions.cancel(sub.id, { prorate: false }),
      ),
    );
    return { ok: true, canceled: legacyPlanSubs.map((sub) => sub.id) };
  } catch (err) {
    console.error(
      `[cancelLegacyStripeSubscription] Failed for user ${userId}:`,
      err,
    );
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
