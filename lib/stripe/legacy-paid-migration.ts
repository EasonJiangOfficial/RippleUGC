import type Stripe from "stripe";
export const LEGACY_PAID_MIGRATION = "legacy-paid-2026-10-v1";
export const LEGACY_MIGRATION_KEY = "ripple_legacy_paid_migration";
export const LEGACY_MIGRATION_END_KEY = "ripple_legacy_paid_end";
export interface LegacyPaidAudit {
  livemode: boolean; paidInvoiceId: string;
  subscriptionId: string; customerId: string; itemId: string; fromPriceId: string;
  paidThrough: number; targetPriceId: string; targetTier: "PRO" | "MAX";
  interval: "month" | "year";
  /** Explicit owner approval, never inferred from the current date. */
  approvedTiming: "paid-period-end";
}
type Verdict = { kind: "skip"; reason: string } | { kind: "already-applied" } | { kind: "update"; params: Stripe.SubscriptionUpdateParams };
/** Conservative plan: audited payers only; this helper never discovers a cohort. */
export function planLegacyPaidMigration(sub: Stripe.Subscription, target: Stripe.Price, audit: LegacyPaidAudit, invoices: Stripe.Invoice[], now: number, configuredTargetPriceId: string): Verdict {
  const skip = (reason: string): Verdict => ({ kind: "skip", reason });
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const item = sub.items.data[0];
  if (!configuredTargetPriceId || audit.targetPriceId !== configuredTargetPriceId) return skip("unmapped-target-price");
  if (audit.approvedTiming !== "paid-period-end") return skip("timing-not-approved");
  if (!Number.isSafeInteger(audit.paidThrough) || audit.paidThrough <= now) return skip("paid-period-ended");
  if (sub.id !== audit.subscriptionId || customerId !== audit.customerId) return skip("identity-changed");
  if (sub.status !== "active" || sub.schedule || sub.pause_collection || sub.items.has_more || sub.items.data.length !== 1) return skip("unsupported-subscription");
  if (!item || item.id !== audit.itemId || item.current_period_end !== audit.paidThrough || item.quantity !== 1) return skip("audited-item-changed");
  if (sub.livemode !== audit.livemode || target.livemode !== audit.livemode) return skip("mode-changed");
  if (sub.pending_update) return skip("pending-update");
  const invoice = sub.latest_invoice;
  if (!invoice || typeof invoice === "string" || invoice.status !== "paid" || invoice.amount_paid <= 0) return skip("latest-invoice-not-paid");
  // A paid invoice for another period (or a paid proration) is not prepaid coverage.
  if (invoice.id !== audit.paidInvoiceId || invoice.lines?.has_more || !invoice.lines?.data.some(line => {
    const details = line.parent?.subscription_item_details;
    return line.amount > 0 && details?.subscription === sub.id && details.subscription_item === item.id &&
      details.proration === false && line.period.start <= now && line.period.end >= audit.paidThrough;
  })) return skip("paid-invoice-coverage-mismatch");
  if (invoices.some(i => i.status === "open" || i.status === "draft" || i.status === "uncollectible")) return skip("outstanding-invoice");
  const amount = { PRO: { month: 6900, year: 58800 }, MAX: { month: 9900, year: 94800 } }[audit.targetTier]?.[audit.interval];
  if (!amount || target.id !== audit.targetPriceId || !target.active || target.unit_amount !== amount || target.currency !== "usd" || item.price.currency !== target.currency ||
      target.recurring?.interval !== audit.interval || target.recurring.interval_count !== 1 || target.recurring.usage_type !== "licensed" ||
      item.price.recurring?.interval !== audit.interval || item.price.recurring.interval_count !== 1 || item.price.recurring.usage_type !== "licensed") return skip("price-not-verified");
  // Never extend or overwrite an earlier manual cancellation. A same-end one is preserved.
  if (sub.cancel_at && sub.cancel_at !== audit.paidThrough) return skip("manual-cancellation");
  const marked = sub.metadata[LEGACY_MIGRATION_KEY] === LEGACY_PAID_MIGRATION && sub.metadata[LEGACY_MIGRATION_END_KEY] === String(audit.paidThrough);
  if (marked) {
    if (item.price.id === target.id && (sub.cancel_at_period_end || sub.cancel_at === audit.paidThrough)) return { kind: "already-applied" };
    // The user may have resubscribed/changed their mind. Never rearm a consumed marker.
    return skip("migration-state-changed");
  }
  if (item.price.id !== audit.fromPriceId) return skip("audited-price-changed");
  return { kind: "update", params: {
    items: [{ id: item.id, price: target.id, quantity: item.quantity }],
    proration_behavior: "none",
    ...(sub.cancel_at === audit.paidThrough ? {} : { cancel_at_period_end: true }),
    metadata: { [LEGACY_MIGRATION_KEY]: LEGACY_PAID_MIGRATION, [LEGACY_MIGRATION_END_KEY]: String(audit.paidThrough),
      ripple_legacy_paid_from_price: audit.fromPriceId,
      ripple_legacy_paid_invoice: audit.paidInvoiceId,
      ripple_legacy_paid_anchor: String(sub.billing_cycle_anchor),
      ripple_legacy_paid_cancel_at: String(sub.cancel_at ?? ""),
      ripple_legacy_paid_cancel_period_end: String(sub.cancel_at_period_end),
    },
  } };
}
export interface LegacyMigrationClient {
  subscriptions: {
    retrieve(id: string, params?: Stripe.SubscriptionRetrieveParams): Promise<Stripe.Subscription>;
    update(id: string, params: Stripe.SubscriptionUpdateParams, options?: Stripe.RequestOptions): Promise<Stripe.Subscription>;
  };
  prices: { retrieve(id: string): Promise<Stripe.Price> };
  invoices: { list(params: Stripe.InvoiceListParams): Promise<{ data: Stripe.Invoice[]; has_more: boolean }> };
}
/** No default live client: callers supply audited cohort and approved timing. */
export async function applyLegacyPaidMigration(client: LegacyMigrationClient, audit: LegacyPaidAudit, now: number, configuredTargetPriceId: string): Promise<Verdict> {
  const target = await client.prices.retrieve(audit.targetPriceId);
  const first = await client.subscriptions.retrieve(audit.subscriptionId, { expand: ["latest_invoice"] });
  const invoices = await client.invoices.list({ subscription: audit.subscriptionId, limit: 100 });
  if (invoices.has_more) return { kind: "skip", reason: "invoice-audit-incomplete" };
  const initial = planLegacyPaidMigration(first, target, audit, invoices.data, now, configuredTargetPriceId);
  if (initial.kind !== "update") return initial;
  // Bound the read/write window. Stripe has no CAS: an external writer in the final
  // network gap remains an operational stop/reconciliation risk, never a lock claim.
  const fresh = await client.subscriptions.retrieve(audit.subscriptionId, { expand: ["latest_invoice"] });
  const decision = planLegacyPaidMigration(fresh, target, audit, invoices.data, now, configuredTargetPriceId);
  if (decision.kind !== "update") return decision;
  await client.subscriptions.update(audit.subscriptionId, decision.params, {
    idempotencyKey: `${LEGACY_PAID_MIGRATION}:${audit.subscriptionId}:${audit.targetPriceId}:${audit.paidThrough}`,
  });
  const persisted = await client.subscriptions.retrieve(audit.subscriptionId, { expand: ["latest_invoice"] });
  const proof = planLegacyPaidMigration(persisted, target, audit, invoices.data, now, configuredTargetPriceId);
  if (proof.kind !== "already-applied" || persisted.billing_cycle_anchor !== fresh.billing_cycle_anchor) throw new Error("Legacy migration reconciliation failed");
  return proof;
}
