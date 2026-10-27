import { describe, expect, it, vi } from "vitest";
import { planLegacyPaidMigration, applyLegacyPaidMigration } from "../legacy-paid-migration";
import type Stripe from "stripe";
const now = 1000;
const price = { id: "price_max", active: true, livemode: false, currency: "usd", unit_amount: 9900, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } as Stripe.Price;
const audit = { livemode: false, paidInvoiceId: "in_paid", subscriptionId: "sub_old", customerId: "cus_old", itemId: "si_old", fromPriceId: "price_pro", paidThrough: 2000, targetPriceId: "price_max", targetTier: "MAX" as const, interval: "month" as const, approvedTiming: "paid-period-end" as const };
function subscription() { return { id: "sub_old", customer: "cus_old", livemode: false, status: "active", schedule: null, cancel_at: null, cancel_at_period_end: false, billing_cycle_anchor: 500, metadata: {}, latest_invoice: { id: "in_paid", status: "paid", amount_paid: 10430, lines: { has_more: false, data: [{ amount: 14900, period: { start: 500, end: 2000 }, parent: { type: "subscription_item_details", subscription_item_details: { subscription: "sub_old", subscription_item: "si_old", proration: false } } }] } }, items: { has_more: false, data: [{ id: "si_old", quantity: 1, current_period_end: 2000, price: { id: "price_pro", currency: "usd", recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] } } as unknown as Stripe.Subscription; }
describe("legacy paid migration", () => {
  it("maps access without proration, anchor reset, discounts or quantity changes", () => {
    const result = planLegacyPaidMigration(subscription(), price, audit, [], now, "price_max");
    expect(result.kind).toBe("update");
    if (result.kind !== "update") return;
    expect(result.params).toMatchObject({ items: [{ id: "si_old", price: "price_max", quantity: 1 }], proration_behavior: "none", cancel_at_period_end: true });
    expect(result.params).not.toHaveProperty("billing_cycle_anchor");
    expect(result.params).not.toHaveProperty("discounts");
  });
  it.each(["schedule", "multi-item", "unpaid", "stale-price", "stale-period", "canceled", "earlier-cancel", "open-invoice", "unapproved", "expired-invoice-coverage", "wrong-invoice", "paused-collection", "items-truncated", "wrong-mode"]) ("refuses %s", reason => {
    const sub = subscription(); const paid = { ...audit }; const invoices: Stripe.Invoice[] = [];
    if (reason === "schedule") sub.schedule = "sub_sched";
    if (reason === "multi-item") sub.items.data.push(sub.items.data[0]);
    if (reason === "unpaid") (sub.latest_invoice as Stripe.Invoice).status = "open";
    if (reason === "stale-price") sub.items.data[0].price.id = "price_new";
    if (reason === "stale-period") sub.items.data[0].current_period_end = 3000;
    if (reason === "canceled") sub.status = "canceled";
    if (reason === "earlier-cancel") sub.cancel_at = 1500;
    if (reason === "open-invoice") invoices.push({ status: "open" } as Stripe.Invoice);
    if (reason === "unapproved") paid.approvedTiming = undefined as never;
    if (reason === "expired-invoice-coverage") (sub.latest_invoice as Stripe.Invoice).lines.data[0].period.end = 1500;
    if (reason === "wrong-invoice") (sub.latest_invoice as Stripe.Invoice).id = "in_other";
    if (reason === "paused-collection") sub.pause_collection = { behavior: "void", resumes_at: null };
    if (reason === "items-truncated") sub.items.has_more = true;
    if (reason === "wrong-mode") sub.livemode = true;
    expect(planLegacyPaidMigration(sub, price, paid, invoices, now, "price_max").kind).toBe("skip");
  });
  it("rejects same-amount targets outside the configured sold catalog", () => {
    expect(planLegacyPaidMigration(subscription(), price, audit, [], now, "price_other")).toEqual({ kind: "skip", reason: "unmapped-target-price" });
  });
  it("preserves a timestamp cancellation already at the prepaid end", () => {
    const sub = subscription(); sub.cancel_at = audit.paidThrough;
    const result = planLegacyPaidMigration(sub, price, audit, [], now, "price_max");
    expect(result.kind).toBe("update");
    if (result.kind === "update") {
      expect(result.params).not.toHaveProperty("cancel_at_period_end");
      expect(result.params).not.toHaveProperty("cancel_at");
    }
  });
  it("reconciles successful writes and resumes after an ambiguous response without another write", async () => {
    const sub = subscription();
    const update = vi.fn(async (_id, params) => { Object.assign(sub, params); sub.items = { ...sub.items, data: [{ ...subscription().items.data[0], price }] }; throw new Error("response lost"); });
    const client = { subscriptions: { retrieve: vi.fn(async () => sub), update }, prices: { retrieve: vi.fn(async () => price) }, invoices: { list: vi.fn(async () => ({ data: [], has_more: false })) } };
    await expect(applyLegacyPaidMigration(client as never, audit, now, "price_max")).rejects.toThrow("response lost");
    expect((await applyLegacyPaidMigration(client as never, audit, now, "price_max")).kind).toBe("already-applied");
    expect(update).toHaveBeenCalledTimes(1);
  });
  it("rechecks state after invoice read and never overwrites a fresh customer choice", async () => {
    const sub = subscription(); let reads = 0;
    const update = vi.fn();
    const client = { subscriptions: { retrieve: vi.fn(async () => { reads++; if (reads === 2) sub.items.data[0].price.id = "price_customer_choice"; return sub; }), update }, prices: { retrieve: vi.fn(async () => price) }, invoices: { list: vi.fn(async () => ({ data: [], has_more: false })) } };
    expect((await applyLegacyPaidMigration(client as never, audit, now, "price_max")).kind).toBe("skip");
    expect(update).not.toHaveBeenCalled();
  });
});
