/**
 * Budget-cap cycle-spend computation — a thin, read-only composition of the
 * campaign's EXISTING earnings aggregation (lib/campaign-earnings.ts), the
 * same calcPay + composeCampaignTotal pair app/campaigns/[id]/page.tsx already
 * uses for its "Total Earnings" card. This module adds NO new pay math and
 * never touches the payout engine (lib/pay-cycle-service.ts, lib/payout/*) —
 * it is scoping + reuse only, so a budget-cap spend figure can never diverge
 * from what the campaign page itself would show for the same videos.
 */
import {
  calcPay,
  composeCampaignTotal,
  type ViewBonusTier,
  type BonusMode,
  type CpmConfig,
} from "@/lib/campaign-earnings";

export interface SpendVideoInput {
  /** Per-platform view totals for one video (e.g. Object.values(viewsByPlatform(posts))). */
  perPlatformViews: ReadonlyArray<number>;
}

/**
 * Sum a set of videos' pay through the campaign's existing rate config.
 * Callers are responsible for scoping `videos` to whatever window counts as
 * "the current cycle" (e.g. this calendar month) — this function only sums
 * whatever it's given, exactly like composeCampaignTotal does today.
 */
export function computeCycleSpend(
  videos: ReadonlyArray<SpendVideoInput>,
  payPerVideo: number,
  bonusTiers: ReadonlyArray<ViewBonusTier>,
  bonusMode: BonusMode,
  basePayMinViews: number,
  cpm: CpmConfig,
): number {
  const rows = videos.map((v) =>
    calcPay(v.perPlatformViews, payPerVideo, bonusTiers, bonusMode, basePayMinViews, cpm),
  );
  return composeCampaignTotal(rows, cpm.cpmMode ?? null);
}
