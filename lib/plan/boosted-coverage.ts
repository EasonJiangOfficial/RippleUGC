/**
 * lib/plan/boosted-coverage.ts — THE I/O HALF OF "IS BOOSTED POSTING ON THIS
 * DEAL COVERED BY THE PLAN RIGHT NOW?". The rule itself is
 * `classifyBoostedDeals` (lib/plan/boosted-campaigns.ts); this file only loads
 * its inputs, the same way the daily charge sweep does, so a door and the sweep
 * can never compute two different answers.
 *
 * Owner, 2026-10-19: *"naw it'll just be there but u cant post more vids unless
 * u switch it back to normal campaign"*.
 *
 * WORKER-SAFE: Prisma, the credit plan resolver and the trial gate only. No
 * `next/*`, no notification stack. The Railway worker (Drive import, Swello
 * send) and the Vercel routes both import it.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "@/lib/credits/tx";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  resolveEffectivePlan,
  type CreditEffectivePlanUser,
} from "@/lib/credits/effective-plan";
import { isTrialFunded } from "@/lib/trial-gate";
import {
  BOOSTED_CAMPAIGN_ORDER_BY,
  BOOSTED_CAMPAIGN_REF_TYPE,
  BOOSTED_CAMPAIGN_WHERE,
  CAMPAIGN_FULFILMENT,
  classifyBoostedDeals,
  type BoostedUncoveredReason,
} from "@/lib/plan/boosted-campaigns";

type CoverageClient = Pick<PrismaTx, "user" | "campaign" | "creditLedgerEntry">;

/** The user columns the coverage plan is resolved from. */
export const BOOSTED_COVERAGE_USER_SELECT = {
  id: true,
  adminRole: true,
  ...CREDIT_EFFECTIVE_PLAN_SELECT,
} as const;

/** The live-deal columns the roster split reads. */
export const BOOSTED_COVERAGE_CAMPAIGN_SELECT = {
  id: true,
  name: true,
  userId: true,
  boostedAt: true,
  boostUnpaidAt: true,
} as const;

/**
 * The plan and trial flag the boosted roster is measured against. ONE
 * definition, shared with `runBoostedCampaignCharges`: a full admin is MAX and
 * never trial-capped; everyone else is their effective plan.
 *
 * The WHOLE user goes to `isTrialFunded`, as the boost route does
 * (`{ ...currentUser, plan }`). Passing only `trialEndsAt` and
 * `stripeSubscriptionId` skipped its creator-rollout branch
 * (`creatorTrialAcceptedAt`), so a rollout-trial user read as credit-metered
 * and got full MAX coverage instead of the one-deal trial cap.
 */
export function boostedCoveragePlan(
  user: CreditEffectivePlanUser & { adminRole?: string | null },
  now: Date,
): { plan: PrismaPlan; creditMetered: boolean; chargeExempt: boolean } {
  const admin = user.adminRole === "ADMIN";
  const plan = (admin ? "MAX" : resolveEffectivePlan(user, now)) as PrismaPlan;
  const creditMetered = admin || !isTrialFunded({ ...user, plan }, now);
  // A full admin is never debited (debitCreditsInTx check 0a), so a paid-band
  // deal of theirs can never show a charge and must not wait for one.
  return { plan, creditMetered, chargeExempt: admin };
}

/**
 * ⛳ 2026-08-14 — WHICH LIVE CAMPAIGNS HAVE ALREADY BEEN CHARGED DURING THEIR
 * CURRENT BOOST STREAK. Moved here from lib/plan/boosted-campaign-billing.ts
 * (which re-exports it) so coverage can read it without pulling the billing
 * module's notification stack. Read `splitBoostedCampaignRoster`'s
 * `stickyPaidIds` docblock for the rule.
 *
 * Sticky iff the NET debit of this campaign's charge rows since its CURRENT
 * `boostedAt` is above zero (a REFUND is a row too: boosted-rail-06). A row
 * with `boostedAt: null` bounds by the epoch and fails toward sticky (paid).
 */
export async function stickyPaidCampaignIds(
  tx: Pick<PrismaTx, "creditLedgerEntry">,
  userId: string,
  live: ReadonlyArray<{ readonly id: string; readonly boostedAt: Date | null }>,
): Promise<Set<string>> {
  const sticky = new Set<string>();
  await Promise.all(
    live.map(async (c) => {
      const since = c.boostedAt ?? new Date(0);
      const entries = await tx.creditLedgerEntry.findMany({
        where: { userId, refType: BOOSTED_CAMPAIGN_REF_TYPE, refId: c.id },
        select: { createdAt: true, amountCredits: true },
      });
      // DEBIT rows are negative and REFUND rows positive, so the net debit is
      // the negated sum. `Number()`: the column is Decimal, a fake is a number.
      const netDebit = -entries
        .filter((e) => e.createdAt >= since)
        .reduce((sum, e) => sum + Number(e.amountCredits), 0);
      if (netDebit > 0) sticky.add(c.id);
    }),
  );
  return sticky;
}

/** Every live boosted deal this creator owns, and which of them are covered. */
export async function loadBoostedCoverageForUser(
  userId: string,
  now: Date = new Date(),
  client: CoverageClient = prisma,
): Promise<{
  plan: PrismaPlan;
  covered: ReadonlySet<string>;
  /** Uncovered only for payment (see `classifyBoostedDeals`). */
  unpaid: ReadonlySet<string>;
} | null> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: BOOSTED_COVERAGE_USER_SELECT,
  });
  if (!user) return null;
  const { plan, creditMetered, chargeExempt } = boostedCoveragePlan(
    user as unknown as CreditEffectivePlanUser & { adminRole?: string | null },
    now,
  );
  const live = (await client.campaign.findMany({
    where: { userId, ...BOOSTED_CAMPAIGN_WHERE },
    select: BOOSTED_COVERAGE_CAMPAIGN_SELECT,
    orderBy: [...BOOSTED_CAMPAIGN_ORDER_BY],
  })) as unknown as Array<{ id: string; boostedAt: Date | null; boostUnpaidAt: Date | null }>;
  const sticky = await stickyPaidCampaignIds(client, userId, live);
  const { covered, unpaid } = classifyBoostedDeals(plan, live, creditMetered, sticky, chargeExempt);
  return { plan, covered, unpaid };
}

/** Why a live boosted deal of this user is uncovered, or null when it is covered. */
export function boostedUncoveredReason(
  coverage: { covered: ReadonlySet<string>; unpaid: ReadonlySet<string> } | null | undefined,
  campaignId: string,
): BoostedUncoveredReason | null {
  if (coverage?.covered.has(campaignId)) return null;
  return coverage?.unpaid.has(campaignId) ? "UNPAID" : "PLAN";
}

export interface BoostedDealCoverage {
  /** Is the deal BOOSTED at all? A NORMAL deal has nothing to cover. */
  readonly boosted: boolean;
  /** True for a NORMAL deal (nothing to block) and for a covered BOOSTED one. */
  readonly covered: boolean;
  /** Why it is not covered (`null` when covered): picks the sentence and the way out. */
  readonly reason: BoostedUncoveredReason | null;
}

/**
 * ⛳ THE DOOR CHECK. "May a NEW Boosted post go out on this deal?" Measured
 * against the deal OWNER's plan (the person who pays for the boost), never the
 * caller's. A missing deal reads as not boosted: the door's own lookup answers
 * the 404.
 */
export async function loadBoostedDealCoverage(
  campaignId: string | null | undefined,
  now: Date = new Date(),
  client: CoverageClient = prisma,
): Promise<BoostedDealCoverage> {
  if (!campaignId) return { boosted: false, covered: true, reason: null };
  const campaign = await client.campaign.findUnique({
    where: { id: campaignId },
    select: { userId: true, fulfilment: true },
  });
  if (!campaign || campaign.fulfilment !== CAMPAIGN_FULFILMENT.BOOSTED) {
    return { boosted: false, covered: true, reason: null };
  }
  const coverage = await loadBoostedCoverageForUser(campaign.userId, now, client);
  const reason = boostedUncoveredReason(coverage, campaignId);
  return { boosted: true, covered: reason === null, reason };
}
