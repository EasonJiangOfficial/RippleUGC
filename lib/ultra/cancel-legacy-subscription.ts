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
 * its customer-level fallback blanket-cancels EVERY active subscription —
 * including the org's VA-warmup ADD-ON (a separate Stripe subscription, see
 * lib/stripe.ts WARMUP_ADDON). Killing the warmup add-on is fine on user
 * delete but wrong on Ultra approve, so the fallback here excludes warmup
 * prices via `isWarmupPriceId`.
 */
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { getStripe, isWarmupPriceId } from "@/lib/stripe";

export interface CancelLegacySubscriptionInput {
  userId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

export type CancelLegacySubscriptionResult =
  | { ok: true; canceled: string[] }
  | { ok: false; error: string };

export async function cancelLegacyStripeSubscription(
  input: CancelLegacySubscriptionInput,
): Promise<CancelLegacySubscriptionResult> {
  const { userId, stripeCustomerId, stripeSubscriptionId } = input;

  try {
    const stripe = getStripe();

    if (isRealStripeSubscriptionId(stripeSubscriptionId)) {
      // `subscriptions.del` does not exist in stripe v20 — `cancel` with
      // prorate:false is the proven in-repo call (lib/plan.ts:545).
      await stripe.subscriptions.cancel(stripeSubscriptionId, {
        prorate: false,
      });
      return { ok: true, canceled: [stripeSubscriptionId] };
    }

    // Stored id is null or the ADMIN_OVERRIDE sentinel ("admin-override",
    // lib/plan.ts) — not a real `sub_` id. The customer record may still hold
    // an active legacy plan subscription (e.g. an operator-granted user who
    // previously paid), so fall back to listing active subs and cancel every
    // PLAN subscription — never the VA-warmup add-on.
    if (!stripeCustomerId) return { ok: true, canceled: [] };

    const subs = await stripe.subscriptions.list({
      customer: stripeCustomerId,
      status: "active",
      limit: 10,
    });
    const planSubs = subs.data.filter(
      (sub) => !isWarmupPriceId(sub.items.data[0]?.price.id ?? null),
    );
    await Promise.all(
      planSubs.map((sub) =>
        stripe.subscriptions.cancel(sub.id, { prorate: false }),
      ),
    );
    return { ok: true, canceled: planSubs.map((sub) => sub.id) };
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
