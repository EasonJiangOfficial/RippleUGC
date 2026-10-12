import { z } from "zod";
import { priceCredits } from "@/lib/credits/rates";

type BillingTarget = { accountMappingId: string; platform: string; facebookCrosspost?: boolean };
export const swelloBillingSchema = z.object({
  version: z.literal(1), rateVersion: z.literal(3),
  targetCredits: z.record(z.number().positive().finite()),
}).strict();
export type SwelloBillingAllocation = z.infer<typeof swelloBillingSchema>;

/** Only call with the locked, server-validated schedule snapshot. Facebook
 * shares Instagram's remote operation, but is a separate billable platform. */
export function buildSwelloBillingAllocation(targets: readonly BillingTarget[]): SwelloBillingAllocation {
  return { version: 1, rateVersion: 3, targetCredits: Object.fromEntries(targets.map(target => [
    target.accountMappingId, priceCredits("PREMIUM_POST", target.platform === "INSTAGRAM" && target.facebookCrosspost === true ? 2 : 1, 3),
  ])) };
}

/** Legacy stamps charged equally per remote target. Never reprice their
 * historical Facebook consent using today's extra-platform policy. */
export function readSwelloBillingAllocation(credit: { exempt?: boolean; required: number; billing?: unknown }, targets: readonly BillingTarget[]): Record<string, number> | null {
  if (!Array.isArray(targets) || !targets.length || targets.some(t => !t || typeof t.accountMappingId !== "string" || !t.accountMappingId) || new Set(targets.map(t => t.accountMappingId)).size !== targets.length) return null;
  // An unfunded stamp allocates 0 credits to every target. Only the exempt
  // marker admits required 0 (the authorization schema is that one gate).
  if (credit.required === 0) return credit.billing === undefined ? Object.fromEntries(targets.map(t => [t.accountMappingId, 0])) : null;
  // An exempt stamp that holds pre-exemption funding: hand it back target by
  // target in whole per-platform units (mapping id order), any remainder on the
  // last target, so the per-target refunds sum to exactly what was taken.
  if (credit.exempt === true) {
    if (credit.billing !== undefined) return null;
    const unit = priceCredits("PREMIUM_POST", 1, 3);
    let left = credit.required;
    const ordered = [...targets].sort((a, b) => (a.accountMappingId < b.accountMappingId ? -1 : 1));
    const allocation = Object.fromEntries(ordered.map(t => { const share = Math.min(unit, left); left -= share; return [t.accountMappingId, share]; }));
    allocation[ordered[ordered.length - 1].accountMappingId] += left;
    return allocation;
  }
  if (credit.billing === undefined) {
    const unit = credit.required / targets.length;
    return unit === priceCredits("PREMIUM_POST", 1, 3) ? Object.fromEntries(targets.map(t => [t.accountMappingId, unit])) : null;
  }
  const parsed = swelloBillingSchema.safeParse(credit.billing);
  if (!parsed.success) return null;
  const allocation = parsed.data.targetCredits;
  const expected = buildSwelloBillingAllocation(targets).targetCredits;
  if (Object.keys(allocation).length !== targets.length || targets.some(t => allocation[t.accountMappingId] !== expected[t.accountMappingId]) || Object.values(allocation).reduce((a, b) => a + b, 0) !== credit.required) return null;
  return allocation;
}
