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
import type Stripe from "stripe";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { getStripe, isLegacyPlanPriceId } from "@/lib/stripe";

/**
 * status:"all" Stripe list semantics (SDK v20 SubscriptionListParams.status)
 * return every status; only these can still bill. Terminal states (canceled,
 * incomplete_expired) and never-started ones (incomplete, paused) are excluded
 * — calling `cancel` on any of them THROWS in Stripe. Module-scoped so BOTH the
 * direct (retrieve) path and the customer-list fallback share one allowlist.
 */
const CANCELABLE_STATUSES: readonly string[] = [
  "active",
  "past_due",
  "trialing",
  "unpaid",
];

/**
 * A Stripe cancel that fails because the subscription is ALREADY canceled (a
 * webhook / dashboard / concurrent approve beat us between retrieve/list and
 * cancel) or no longer exists is a benign no-op, not a failure: the sub is
 * already dead, so surfacing a "cancel it manually" ERROR alert would be a
 * false positive. Duck-typed on Stripe's `code`/message (repo convention — see
 * lib/stripe-customer.ts `resource_missing`) so it holds across SDK instances
 * and unit-test mocks. Any OTHER error (outage, auth, rate-limit) is a genuine
 * failure and must NOT be swallowed.
 */
function isAlreadyCanceledStripeError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  if (code === "resource_missing") return true;
  const message = (err as { message?: unknown }).message;
  return (
    typeof message === "string" &&
    /already[\s-]+(been[\s-]+)?canceled|no such subscription|canceled subscription/i.test(
      message,
    )
  );
}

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

      // Terminal / never-started stored sub (canceled, incomplete_expired,
      // incomplete, paused): calling `cancel` again THROWS, which would surface
      // a false "cancel it manually" ERROR alert for a sub that is already dead
      // / not billing. Treat ANY non-cancelable status as success and return the
      // id so the caller's guarded cleanup clears the stale billing pointer.
      // Mirrors the fallback path's CANCELABLE_STATUSES allowlist (an
      // async/SCA PRO checkout can persist an 'incomplete' sub id that later
      // expires to incomplete_expired, and the webhook activatePro path does
      // not guard on payment status).
      if (!CANCELABLE_STATUSES.includes(subscription.status)) {
        return { ok: true, canceled: [stripeSubscriptionId] };
      }

      // `subscriptions.del` does not exist in stripe v20 — `cancel` with
      // prorate:false is the proven in-repo call (lib/plan.ts:545). TOCTOU
      // race: retrieve showed a billable status but a concurrent
      // webhook/dashboard cancel landed first, so `cancel` throws an
      // already-canceled error — treat that as success, not a false failure
      // alert. Any other error propagates to the outer catch (ok:false).
      try {
        await stripe.subscriptions.cancel(stripeSubscriptionId, {
          prorate: false,
        });
      } catch (err) {
        if (!isAlreadyCanceledStripeError(err)) throw err;
      }
      return { ok: true, canceled: [stripeSubscriptionId] };
    }

    // Stored id is null or the ADMIN_OVERRIDE sentinel ("admin-override",
    // lib/plan.ts) — not a real `sub_` id. The customer record may still hold
    // a live legacy plan subscription (e.g. an operator-granted user who
    // previously paid), so fall back to listing the customer's subs and
    // cancel ONLY the ones on a known legacy PRO/MAX price — never the new
    // Ultra sub and never the VA-warmup add-on.
    if (!stripeCustomerId) return { ok: true, canceled: [] };

    // status:"all" + explicit still-billable filter (CANCELABLE_STATUSES), NOT
    // status:"active": a past_due / unpaid / trialing legacy sub still invoices
    // (or will) and would survive an active-only sweep, leaving the creator
    // double-billed.
    //
    // Paginate through ALL pages (explicit starting_after loop, Stripe list
    // semantics): a single-page sweep (limit:10) silently leaves a billable
    // legacy PRO/MAX sub on a LATER page invoicing forever. The FIRST call
    // carries no `starting_after` (byte-identical to the prior single-page
    // call); each subsequent page pins the last id of the previous one.
    const legacyPlanSubs: Stripe.Subscription[] = [];
    let startingAfter: string | undefined;
    for (;;) {
      const page = await stripe.subscriptions.list({
        customer: stripeCustomerId,
        status: "all",
        limit: 10,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const sub of page.data) {
        if (
          CANCELABLE_STATUSES.includes(sub.status) &&
          isLegacyPlanPriceId(sub.items?.data?.[0]?.price?.id ?? null)
        ) {
          legacyPlanSubs.push(sub);
        }
      }
      if (!page.has_more || page.data.length === 0) break;
      startingAfter = page.data[page.data.length - 1].id;
    }
    // Promise.allSettled (NOT Promise.all): one cancel rejecting — e.g. a
    // concurrent webhook already canceled that sub between list and cancel —
    // must NOT discard the successful cancels of the sibling legacy subs (an
    // all-or-nothing Promise.all would reject the whole batch and report a
    // false total failure while OTHER subs were in fact canceled). An
    // already-canceled rejection counts as canceled; only a GENUINE cancel
    // failure flips ok:false (and even then the siblings were still canceled in
    // Stripe — their requests were dispatched).
    const results = await Promise.allSettled(
      legacyPlanSubs.map((sub) =>
        stripe.subscriptions.cancel(sub.id, { prorate: false }),
      ),
    );
    const canceled: string[] = [];
    let genuineError: unknown = null;
    results.forEach((result, i) => {
      const subId = legacyPlanSubs[i].id;
      if (
        result.status === "fulfilled" ||
        isAlreadyCanceledStripeError(result.reason)
      ) {
        canceled.push(subId);
      } else if (!genuineError) {
        genuineError = result.reason;
      }
    });
    if (genuineError) {
      throw genuineError instanceof Error
        ? genuineError
        : new Error(String(genuineError));
    }
    return { ok: true, canceled };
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
