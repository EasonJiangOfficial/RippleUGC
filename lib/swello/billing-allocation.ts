import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { priceCredits } from "@/lib/credits/rates";
import { isFreeBoostedPlatform } from "./free-platforms";

type BillingTarget = { accountMappingId: string; platform: string; facebookCrosspost?: boolean; trialReelRefused?: boolean };
export const swelloBillingSchema = z.object({
  version: z.literal(1), rateVersion: z.literal(3),
  targetCredits: z.record(z.number().nonnegative().finite()),
}).strict();
export type SwelloBillingAllocation = z.infer<typeof swelloBillingSchema>;

/** A target that costs nothing: a free platform (none today), or a trial
 * reel Ripple refused before any debit (D5). An explicit branch, never
 * priceCredits(..., 0): that throws, and a throw is a silent transient block.
 * ponytail: a free share does not lift the funded CreditAccount gate
 * (authorization.ts): a Snapchat-only post still needs a metered account. */
export const isZeroShareTarget = (target: BillingTarget) => isFreeBoostedPlatform(target.platform) || target.trialReelRefused === true;

/** The rule before 2026-10-19, when Snapchat cost 0 (SPEC D2). A stamp or a
 * pre-funded charge written under it keeps validating against it, so a post
 * authorized or funded across the deploy still refunds and cancels. */
export const isLegacyZeroShareTarget = (target: BillingTarget) => isZeroShareTarget(target) || target.platform === "SNAPCHAT";

/** Only call with the locked, server-validated schedule snapshot. Facebook
 * shares Instagram's remote operation, but is a separate billable platform. */
export function buildSwelloBillingAllocation(targets: readonly BillingTarget[], zeroShare: (target: BillingTarget) => boolean = isZeroShareTarget): SwelloBillingAllocation {
  return { version: 1, rateVersion: 3, targetCredits: Object.fromEntries(targets.map(target => [
    target.accountMappingId, zeroShare(target) ? 0 : priceCredits("PREMIUM_POST", target.platform === "INSTAGRAM" && target.facebookCrosspost === true ? 2 : 1, 3),
  ])) };
}

/** Legacy stamps charged equally per remote target. Never reprice their
 * historical Facebook consent using today's extra-platform policy. */
export function readSwelloBillingAllocation(credit: { exempt?: boolean; required: number; billing?: unknown }, targets: readonly BillingTarget[]): Record<string, number> | null {
  if (!Array.isArray(targets) || !targets.length || targets.some(t => !t || typeof t.accountMappingId !== "string" || !t.accountMappingId) || new Set(targets.map(t => t.accountMappingId)).size !== targets.length) return null;
  // An unfunded stamp allocates 0 credits to every target. Only the exempt
  // marker admits required 0 without billing (the authorization schema is that
  // gate). A funded stamp whose every target is free requires 0 WITH billing:
  // the allocation check below proves each share is 0.
  if (credit.required === 0 && credit.billing === undefined) return Object.fromEntries(targets.map(t => [t.accountMappingId, 0]));
  // An exempt stamp that holds pre-exemption funding: hand it back target by
  // target in whole per-platform units (mapping id order), any remainder on the
  // last target, so the per-target refunds sum to exactly what was taken.
  if (credit.exempt === true) {
    if (credit.billing !== undefined) return null;
    const unit = priceCredits("PREMIUM_POST", 1, 3);
    let left = credit.required;
    // Free targets were never charged, so they get nothing back.
    const billable = targets.filter(t => !isZeroShareTarget(t));
    const ordered = (billable.length ? billable : [...targets]).sort((a, b) => (a.accountMappingId < b.accountMappingId ? -1 : 1));
    const allocation: Record<string, number> = Object.fromEntries(targets.map(t => [t.accountMappingId, 0]));
    for (const t of ordered) { const share = Math.min(unit, left); left -= share; allocation[t.accountMappingId] = share; }
    allocation[ordered[ordered.length - 1].accountMappingId] += left;
    return allocation;
  }
  if (credit.billing === undefined) {
    // Legacy: one unit per billable target (authorization.ts pre-funded branch),
    // under today's rule or the pre-2026-10-19 free-Snapchat rule.
    for (const zeroShare of [isZeroShareTarget, isLegacyZeroShareTarget]) {
      const billable = targets.filter(t => !zeroShare(t)).length;
      const unit = billable ? credit.required / billable : NaN;
      if (unit === priceCredits("PREMIUM_POST", 1, 3)) return Object.fromEntries(targets.map(t => [t.accountMappingId, zeroShare(t) ? 0 : unit]));
    }
    return null;
  }
  const parsed = swelloBillingSchema.safeParse(credit.billing);
  if (!parsed.success) return null;
  const allocation = parsed.data.targetCredits;
  const matches = (zeroShare: (target: BillingTarget) => boolean) => { const expected = buildSwelloBillingAllocation(targets, zeroShare).targetCredits; return targets.every(t => allocation[t.accountMappingId] === expected[t.accountMappingId]); };
  if (Object.keys(allocation).length !== targets.length || !(matches(isZeroShareTarget) || matches(isLegacyZeroShareTarget)) || Object.values(allocation).reduce((a, b) => a + b, 0) !== credit.required) return null;
  return allocation;
}

/** K14: when Swello skips an Instagram target's Facebook cross-post, the
 * Facebook unit it was charged comes back once, under this key, at its receipt
 * (refundSkippedFacebookCrosspost). Every funding check of a live group counts
 * these refunds; any other refund since authorization is still drift. */
const FACEBOOK_SKIP = "swello:facebook-skip:";
export const facebookSkipKey = (operationId: string) => `${FACEBOOK_SKIP}${operationId}`;

/** The Facebook unit this stamp charged the target, or 0. Legacy and exempt
 * stamps price every target as one unit, so they never charged one; a valid
 * per-target stamp charged it exactly when the target asked for Facebook. */
export function facebookUnitCredits(credit: { exempt?: boolean; required: number; billing?: unknown }, targets: readonly BillingTarget[], accountMappingId: string): number {
  const target = targets.find(t => t.accountMappingId === accountMappingId);
  return target?.platform === "INSTAGRAM" && target.facebookCrosspost === true && credit.billing !== undefined && readSwelloBillingAllocation(credit, targets) ? priceCredits("PREMIUM_POST", 1, 3) : 0;
}

/** Credits already returned as a refused operation's share
 * (`swello:share:<op>`), summed. A refused trial reel's share is the one such
 * refund a still-live group may carry (D6). */
export async function swelloShareRefundsInTx(db: Pick<Prisma.TransactionClient, "creditLedgerEntry">, operationIds: readonly string[]): Promise<number> {
  const rows = operationIds.length ? await db.creditLedgerEntry.findMany({ where: { type: "REFUND", idempotencyKey: { in: operationIds.map(id => `swello:share:${id}`) } }, select: { amountCredits: true } }) : [];
  return rows.reduce((sum, row) => sum + Math.abs(row.amountCredits.toNumber()), 0);
}

/** Credits already returned for skipped Facebook units, by operation id. */
export async function facebookSkipRefundsInTx(db: Pick<Prisma.TransactionClient, "creditLedgerEntry">, operationIds: readonly string[]): Promise<Map<string, number>> {
  const rows = operationIds.length ? await db.creditLedgerEntry.findMany({ where: { type: "REFUND", idempotencyKey: { in: operationIds.map(facebookSkipKey) } }, select: { idempotencyKey: true, amountCredits: true } }) : [];
  return new Map(rows.map(row => [row.idempotencyKey.slice(FACEBOOK_SKIP.length), row.amountCredits.toNumber()]));
}

/** The refund key for a trial reel refused at authorization on a pre-funded
 * post: one unit for the post's revision, not a per-operation share. */
export const swelloTrialReelRefundKey = (scheduledPostId: string, revision: number) => `swello:trial-reel-refused:${scheduledPostId}:r${revision}`;
