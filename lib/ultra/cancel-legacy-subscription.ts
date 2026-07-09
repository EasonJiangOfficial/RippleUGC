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
 * Two phases run on EVERY call (S4 — a coexisting billable legacy sub must
 * never be missed just because the stored pointer is foreign / non-legacy):
 *   - Phase 1 (direct pointer): a stored `sub_` id is RETRIEVED from Stripe and
 *     canceled ONLY when it belongs to THIS creator's customer AND sits on a
 *     known legacy PRO/MAX price (`isLegacyPlanPriceId`). A foreign customer,
 *     the new Ultra sub, the warmup add-on, or an unmapped price is left
 *     UNTOUCHED — but does NOT short-circuit the function. A retrieve FAILURE
 *     (outage) still aborts to `ok:false` so the caller alerts.
 *   - Phase 2 (customer-wide scan): ALWAYS runs when a customer id is known,
 *     regardless of phase 1's outcome, skipping the already-inspected pointer.
 *     The same allowlist filters the customer's subs (paginated, status:"all")
 *     so only known legacy PRO/MAX plan subscriptions are canceled — the new
 *     Ultra subscription and the org's VA-warmup ADD-ON (a separate Stripe
 *     subscription, see lib/stripe.ts WARMUP_ADDON) both survive.
 *
 * Canceled ids from both phases are merged + deduped. `ok:false` is returned
 * ONLY on a GENUINE cancel/list error from either phase (an already-canceled
 * race is tolerated as success). A refused (non-legacy / foreign) pointer with
 * no other legacy sub is `ok:true` with an empty list — the caller's
 * found-nothing WARN (approve route) provides the residual visibility.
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
    // Merged, deduped canceled ids from BOTH phases.
    const canceled = new Set<string>();
    // The first GENUINE cancel/list error from either phase — surfaced as
    // ok:false so the caller alerts. An already-canceled race is NOT genuine.
    let genuineError: unknown = null;
    // The stored pointer id inspected directly in phase 1 — skipped by the
    // phase-2 scan so we never double-cancel or double-count it.
    let inspectedPointerId: string | null = null;

    // ── Phase 1: direct pointer inspection ──────────────────────────────────
    // NEVER trust the stored id blindly. Retrieve it and cancel ONLY when it
    // still belongs to THIS creator's customer AND sits on a known legacy
    // PRO/MAX price. A foreign customer, the new Ultra sub, the warmup add-on,
    // or an unmapped price is left UNTOUCHED — but does NOT return early: the
    // customer-wide scan below still runs (S4). A retrieve FAILURE (outage)
    // aborts to the outer catch (ok:false) rather than sweeping blind.
    if (isRealStripeSubscriptionId(stripeSubscriptionId)) {
      inspectedPointerId = stripeSubscriptionId;
      const subscription =
        await stripe.subscriptions.retrieve(stripeSubscriptionId);
      const subCustomerId = stripeCustomerFromSub(subscription);
      const subPriceId = subscription.items?.data?.[0]?.price?.id ?? null;

      const ownedLegacy =
        !!stripeCustomerId &&
        subCustomerId === stripeCustomerId &&
        isLegacyPlanPriceId(subPriceId);
      if (ownedLegacy) {
        if (!CANCELABLE_STATUSES.includes(subscription.status)) {
          // Terminal / never-started stored sub (canceled, incomplete_expired,
          // incomplete, paused): calling `cancel` again THROWS. Treat as
          // canceled and record the id so the caller clears the stale pointer.
          canceled.add(stripeSubscriptionId);
        } else {
          // `subscriptions.del` does not exist in stripe v20 — `cancel` with
          // prorate:false is the proven in-repo call. TOCTOU race: a concurrent
          // webhook/dashboard cancel landed first → already-canceled error is
          // success, not a false failure. Any other error is genuine.
          try {
            await stripe.subscriptions.cancel(stripeSubscriptionId, {
              prorate: false,
            });
            canceled.add(stripeSubscriptionId);
          } catch (err) {
            if (isAlreadyCanceledStripeError(err)) {
              canceled.add(stripeSubscriptionId);
            } else if (!genuineError) {
              genuineError = err;
            }
          }
        }
      }
    }

    // ── Phase 2: customer-wide legacy scan (ALWAYS runs when a customer is
    // known — whatever phase 1's outcome, S4) ───────────────────────────────
    // The customer record may still hold a billable legacy plan subscription
    // the direct pointer missed (a foreign/non-legacy/stale pointer, or a
    // SECOND legacy sub). Cancel ONLY known legacy PRO/MAX prices — never the
    // new Ultra sub, never the VA-warmup add-on.
    if (stripeCustomerId) {
      // status:"all" + explicit still-billable filter (CANCELABLE_STATUSES),
      // NOT status:"active": a past_due / unpaid / trialing legacy sub still
      // invoices and would survive an active-only sweep.
      //
      // Paginate through ALL pages: a single-page sweep (limit:10) silently
      // leaves a billable legacy PRO/MAX sub on a LATER page invoicing forever.
      // The FIRST call carries no `starting_after`; each subsequent page pins
      // the last id of the previous one.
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
          // Skip the pointer phase 1 already inspected (dedup + no re-cancel).
          if (sub.id === inspectedPointerId) continue;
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
      // must NOT discard the successful cancels of the sibling legacy subs. An
      // already-canceled rejection counts as canceled; only a GENUINE cancel
      // failure flips ok:false (the siblings were still dispatched to Stripe).
      const results = await Promise.allSettled(
        legacyPlanSubs.map((sub) =>
          stripe.subscriptions.cancel(sub.id, { prorate: false }),
        ),
      );
      results.forEach((result, i) => {
        const subId = legacyPlanSubs[i].id;
        if (
          result.status === "fulfilled" ||
          isAlreadyCanceledStripeError(result.reason)
        ) {
          canceled.add(subId);
        } else if (!genuineError) {
          genuineError = result.reason;
        }
      });
    }

    if (genuineError) {
      throw genuineError instanceof Error
        ? genuineError
        : new Error(String(genuineError));
    }
    return { ok: true, canceled: [...canceled] };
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
