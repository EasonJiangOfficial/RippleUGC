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
  "checkout.session.async_payment_succeeded": "retry-on-failure",
  "customer.subscription.created": "retry-on-failure",
  "customer.subscription.updated": "retry-on-failure",
  "customer.subscription.deleted": "retry-on-failure",
  // payouts / Connect
  "account.updated": "retry-on-failure",
  "payment_intent.succeeded": "retry-on-failure",
  "payment_intent.payment_failed": "retry-on-failure",
  // Escrow epic U2 (deposit lifecycle): ACH debits report "processing" while
  // in flight — this is when EscrowAccount.pendingCents is credited (spec
  // D7). Local money state, so retry-on-failure like its succeeded/failed
  // siblings (a transient DB blip here must not silently leave a brand's
  // pending balance permanently understated).
  "payment_intent.processing": "retry-on-failure",
  "charge.dispute.created": "retry-on-failure",
  // F4: a dispute RESOLUTION on our funding charge. Previously unregistered, so it hit
  // the default 200-ack and was dropped — an operator never learned a funding dispute
  // was won/lost. Now handled (alert on resolution); a transient failure must retry so
  // the resolution alert is not silently lost.
  "charge.dispute.closed": "retry-on-failure",
  "transfer.created": "retry-on-failure",
  "transfer.reversed": "retry-on-failure",
  "transfer.updated": "retry-on-failure",
  "payout.paid": "retry-on-failure",
  "payout.failed": "retry-on-failure",
  // B2: charge.refunded now has a REAL handler (platform plan/portfolio refund
  // visibility → entity-scoped alert). A transient failure (DB blip while
  // resolving the entity, recordAlert failure) must be retried so the reversal
  // alert is not silently dropped — otherwise a refunded/charged-back plan
  // leaves paid access live with no operator signal.
  "charge.refunded": "retry-on-failure",
  // informational — no local state to keep in sync
  "customer.created": "ack-on-failure",
  "customer.updated": "ack-on-failure",
  // `trial_will_end` fires 3 days before a Stripe trial lapses. RippleUGC's only
  // trial (MAX) is granted WITHOUT a Stripe subscription — its expiry is driven
  // by the daily trial-end cron (worker/index.ts), so this event mutates NO
  // local state and is a deliberate documented no-op (see the dispatch switch).
  // It is therefore INFORMATIONAL → ack-on-failure: acking prevents a 3-day
  // retry storm, and if a throwing handler is ever added it must be reclassified
  // to retry-on-failure at that point (it is not billing-critical today).
  "customer.subscription.trial_will_end": "ack-on-failure",
};

export const STRIPE_CONNECT_EVENT_TYPES = [
  "account.updated",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  // Escrow epic U2 — same platform-account lane as succeeded/payment_failed
  // above (an escrow deposit PI, like a funding PI, is created with no
  // `stripeAccount` option), so it gets the same StripeEventLedger
  // idempotency + out-of-order-recovery lane rather than only the plainer
  // StripeEvent dedup every event gets.
  "payment_intent.processing",
  "charge.dispute.created",
  "charge.dispute.closed",
  "transfer.created",
  "transfer.reversed",
  "transfer.updated",
  "payout.paid",
  "payout.failed",
] as const;

const CONNECT_EVENT_TYPE_SET = new Set<string>(STRIPE_CONNECT_EVENT_TYPES);

export function isStripeConnectEventType(type: string): boolean {
  return CONNECT_EVENT_TYPE_SET.has(type);
}

export function isAllowedStripeEventType(type: string): boolean {
  return Object.hasOwn(STRIPE_EVENT_POLICY, type);
}

/**
 * Lookup the policy for `type`. Falls back to `"ack-on-failure"` for
 * events not in the registry — the safer default (never trigger a
 * 3-day retry storm for an event we haven't deliberately opted in).
 */
export function getStripeEventPolicy(type: string): StripeEventPolicy {
  return STRIPE_EVENT_POLICY[type] ?? "ack-on-failure";
}
