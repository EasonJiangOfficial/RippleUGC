import { describe, expect, it, vi } from "vitest";
import { legacyMigrationBatchSchema, runLegacyMigrationBatch } from "../legacy-paid-migration-batch";
function input() {
 return { version: "legacy-paid-2026-10-v1", cohortVerified: true, entries: Array.from({ length: 8 }, (_, i) => ({ livemode: false, paidInvoiceId: `in_${i}`, subscriptionId: `sub_${i}`, customerId: `cus_${i}`, itemId: `si_${i}`, fromPriceId: "price_old", paidThrough: 2000, targetPriceId: i < 4 ? "price_pro" : "price_max", targetTier: i < 4 ? "PRO" : "MAX", interval: "month", approvedTiming: "paid-period-end" })) };
}
function fake() {
 const retrieve = vi.fn(async (id: string) => { const i = Number(id.slice(4)); return { id, customer: `cus_${i}`, livemode: false, status: "active", billing_cycle_anchor: 500, metadata: {}, items: { has_more: false, data: [{ id: `si_${i}`, quantity: 1, current_period_end: 2000, price: { id: "price_old", currency: "usd", recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] }, latest_invoice: { id: `in_${i}`, status: "paid", amount_paid: 4900, lines: { has_more: false, data: [{ amount: 4900, period: { start: 500, end: 2000 }, parent: { subscription_item_details: { subscription: id, subscription_item: `si_${i}`, proration: false } } }] } } }; });
 const update = vi.fn();
 return { subscriptions: { retrieve, update }, prices: { retrieve: vi.fn(async (id: string) => ({ id, active: true, livemode: false, unit_amount: id === "price_pro" ? 6900 : 9900, currency: "usd", recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } })) }, invoices: { list: vi.fn(async () => ({ data: [], has_more: false })) } };
}
describe("finite migration batch", () => {
 it("defaults read-only and records private plans without Stripe writes", async () => {
  const client = fake(); const receipt = vi.fn();
  const result = await runLegacyMigrationBatch(client as never, input(), { currentTargetIds: { PRO: "price_pro", MAX: "price_max" }, now: () => 1000, receipt });
  expect(result).toMatchObject({ dryRun: true, scanned: 8, planned: 8, skipped: 0 });
  expect(client.subscriptions.update).not.toHaveBeenCalled(); expect(receipt).toHaveBeenCalledTimes(8);
 });
 it("fails closed before write when private receipt cannot persist", async () => {
  const client = fake();
  await expect(runLegacyMigrationBatch(client as never, input(), { apply: true, currentTargetIds: { PRO: "price_pro", MAX: "price_max" }, now: () => 1000, receipt: async () => { throw new Error("disk failure"); } })).rejects.toThrow("disk failure");
  expect(client.subscriptions.update).not.toHaveBeenCalled();
 });
 it("rejects unverified/duplicate/unknown cohorts before network reads", () => {
  const batch = input(); batch.entries[1].subscriptionId = batch.entries[0].subscriptionId;
  expect(legacyMigrationBatchSchema.safeParse(batch).success).toBe(false);
  expect(legacyMigrationBatchSchema.safeParse({ ...input(), cohortVerified: false }).success).toBe(false);
  expect(legacyMigrationBatchSchema.safeParse({ ...input(), emails: [] }).success).toBe(false);
 });
});
