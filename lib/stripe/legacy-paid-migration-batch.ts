import { z } from "zod";
import { applyLegacyPaidMigration, planLegacyPaidMigration, type LegacyMigrationClient } from "./legacy-paid-migration";
const entry = z.object({
  livemode: z.boolean(), paidInvoiceId: z.string().regex(/^in_[A-Za-z0-9_]+$/),
  subscriptionId: z.string().regex(/^sub_[A-Za-z0-9_]+$/), customerId: z.string().regex(/^cus_[A-Za-z0-9_]+$/),
  itemId: z.string().regex(/^si_[A-Za-z0-9_]+$/), fromPriceId: z.string().regex(/^price_[A-Za-z0-9_]+$/),
  paidThrough: z.number().int().positive(), targetPriceId: z.string().regex(/^price_[A-Za-z0-9_]+$/),
  targetTier: z.enum(["PRO", "MAX"]), interval: z.literal("month"), approvedTiming: z.literal("paid-period-end"),
}).strict();
/** Finite, primary-audited October cohort. Private input contains no emails/names. */
export const legacyMigrationBatchSchema = z.object({
  version: z.literal("legacy-paid-2026-10-v1"),
  // A human must audit positive payments, grant exclusions and explicit plan choices.
  cohortVerified: z.literal(true),
  entries: z.array(entry).length(8),
}).strict().superRefine((batch, ctx) => {
  if (new Set(batch.entries.map(e => e.subscriptionId)).size !== 8 || new Set(batch.entries.map(e => e.customerId)).size !== 8) ctx.addIssue({ code: "custom", message: "Duplicate cohort identity" });
  if (batch.entries.filter(e => e.targetTier === "PRO").length !== 4) ctx.addIssue({ code: "custom", message: "Expected four Pro and four Max targets" });
  if (new Set(batch.entries.map(e => e.livemode)).size !== 1) ctx.addIssue({ code: "custom", message: "Mixed Stripe modes" });
});
export async function runLegacyMigrationBatch(client: LegacyMigrationClient, input: unknown, options: {
  apply?: boolean; now?: () => number;
  currentTargetIds: Record<"PRO" | "MAX", string>;
  /** Caller persists private receipts before/after every write; failure stops the batch. */
  receipt: (entryIndex: number, stage: string, data: unknown) => Promise<void>;
}) {
  const batch = legacyMigrationBatchSchema.parse(input);
  const results: string[] = [];
  for (const [index, audit] of batch.entries.entries()) {
    const now = options.now?.() ?? Math.floor(Date.now() / 1000);
    const target = await client.prices.retrieve(audit.targetPriceId);
    const sub = await client.subscriptions.retrieve(audit.subscriptionId, { expand: ["latest_invoice"] });
    const invoices = await client.invoices.list({ subscription: audit.subscriptionId, limit: 100 });
    const planned = invoices.has_more ? { kind: "skip", reason: "invoice-audit-incomplete" } : planLegacyPaidMigration(sub, target, audit, invoices.data, now, options.currentTargetIds[audit.targetTier]);
    await options.receipt(index, "plan", { audit, verdict: planned, before: { priceId: sub.items.data[0]?.price.id, billingCycleAnchor: sub.billing_cycle_anchor, cancelAt: sub.cancel_at, cancelAtPeriodEnd: sub.cancel_at_period_end, metadata: {
      // Store only migration-owned prior keys. Arbitrary metadata may contain personal data.
      ripple_legacy_paid_migration: sub.metadata.ripple_legacy_paid_migration ?? null,
      ripple_legacy_paid_end: sub.metadata.ripple_legacy_paid_end ?? null,
    } } });
    if (planned.kind === "skip") { results.push("skip"); continue; }
    if (!options.apply || planned.kind === "already-applied") { results.push(planned.kind); continue; }
    try {
      const result = await applyLegacyPaidMigration(client, audit, options.now?.() ?? Math.floor(Date.now() / 1000), options.currentTargetIds[audit.targetTier]);
      await options.receipt(index, "result", result);
      results.push(result.kind);
    } catch (error) {
      // No error text in receipts: provider errors can include sensitive response data.
      await options.receipt(index, "error", { kind: "failed-or-ambiguous", retry: "Rerun same input; marked live state is reconciled before another update." });
      throw error;
    }
  }
  return { dryRun: !options.apply, scanned: results.length, skipped: results.filter(r => r === "skip").length, reconciled: results.filter(r => r === "already-applied").length, planned: results.filter(r => r === "update").length };
}
