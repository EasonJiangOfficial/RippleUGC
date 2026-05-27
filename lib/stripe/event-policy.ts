/**
 * Per-event-type policy:
 *   "ack-on-failure"   — 200 even on handler exception. Used for
 *                        informational events (no local state change).
 *   "retry-on-failure" — 5xx on handler exception. Stripe will retry
 *                        via exponential backoff (up to ~3 days).
 * Unknown events default to "ack-on-failure" (safer default — don't
 * accidentally retry events whose handler isn't critical).
 *
 * Why split: returning 500 on every handler exception (the safe-looking
 * default) creates a retry storm — Stripe redelivers the same event with
 * exponential backoff for up to 3 days, which compounds risk on any
 * non-idempotent branch. Returning 200 on every exception (the previous
 * behaviour) silently drops events that DO need to be retried, like a
 * transient DB outage during `invoice.paid` that leaves a paying customer
 * stuck on FREE until the daily reconciliation cron notices.
 *
 * The split is conservative: only events that mutate billing-critical
 * local state (User.plan, payouts) get retry-on-failure. Informational
 * events that we log but don't act on stay ack-on-failure so we don't
 * accidentally retry a no-op.
 */
export type StripeEventPolicy = "ack-on-failure" | "retry-on-failure";

export const STRIPE_EVENT_POLICY: Record<string, StripeEventPolicy> = {
  // billing state — must persist locally
  "invoice.paid": "retry-on-failure",
  "invoice.payment_failed": "retry-on-failure",
  "checkout.session.completed": "retry-on-failure",
  "customer.subscription.created": "retry-on-failure",
  "customer.subscription.updated": "retry-on-failure",
  "customer.subscription.deleted": "retry-on-failure",
  "customer.subscription.trial_will_end": "retry-on-failure",
  // payouts / Connect
  "payout.paid": "retry-on-failure",
  "payout.failed": "retry-on-failure",
  // informational — no local state to keep in sync
  "charge.refunded": "ack-on-failure",
  "customer.created": "ack-on-failure",
  "customer.updated": "ack-on-failure",
};

/**
 * Lookup the policy for `type`. Falls back to `"ack-on-failure"` for
 * events not in the registry — the safer default (never trigger a
 * 3-day retry storm for an event we haven't deliberately opted in).
 */
export function getStripeEventPolicy(type: string): StripeEventPolicy {
  return STRIPE_EVENT_POLICY[type] ?? "ack-on-failure";
}
