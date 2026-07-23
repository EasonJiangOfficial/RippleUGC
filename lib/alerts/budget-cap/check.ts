/**
 * Budget-cap alert check — the thin DB-touching orchestrator that ties
 * together evaluate.ts (pure threshold check), spend.ts (existing earnings
 * aggregation reuse) and campaign-trends/persist.ts (existing dedupe/write
 * plan). Never touches the payout engine — read-only earnings reuse plus a
 * write to the SAME CampaignTrendAlert table UNDER_DELIVERY already uses.
 *
 * Fail-soft by construction (mirrors lib/alerts/record.ts's recordAlert): a
 * failure here is logged and swallowed, NEVER thrown, so a budget-cap alert
 * check can never break the page load that triggered it.
 */
import { prisma } from "@/lib/prisma";
import {
  viewsByPlatform,
  type ViewBonusTier,
  type BonusMode,
  type CpmConfig,
  type CpmTier,
} from "@/lib/campaign-earnings";
import { evaluateBudgetCapAlerts } from "./evaluate";
import { computeCycleSpend } from "./spend";
import {
  planWrites,
  executeTrendWritePlan,
  type ExistingCampaignTrendAlertRow,
} from "@/lib/alerts/campaign-trends/persist";

export interface BudgetCapCampaignConfig {
  id: string;
  name: string;
  brandId: string | null;
  archivedAt: Date | null;
  /** Already-converted plain number (Decimal → number), or null when unset. */
  budgetCap: number | null;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ReadonlyArray<ViewBonusTier> | null;
  viewBonusMode: string | null;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: ReadonlyArray<CpmTier> | null;
  cpmMode: string | null;
  cpmMinViews: number | null;
}

export interface BudgetCapCycleVideo {
  postedAt: Date | null;
  posts: ReadonlyArray<{ platform: string; viewCount: number }>;
}

/** UTC calendar-month key — the "current pay-cycle" dedupe axis (see evaluate.ts doc). */
export function utcMonthKey(d: Date): string {
  return d.toISOString().slice(0, 7); // "YYYY-MM"
}

function startOfUtcMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/**
 * Compute this campaign's current-month spend from `videos` (reusing the
 * existing calcPay/composeCampaignTotal aggregation), evaluate budget-cap
 * thresholds, and persist any newly-crossed alert via the shared
 * campaign-trends write plan. A no-op when there's no brandId (budget cap is
 * a brand-only concept) or no cap set. Never throws.
 */
export async function checkBudgetCapAlerts(
  campaign: BudgetCapCampaignConfig,
  videos: ReadonlyArray<BudgetCapCycleVideo>,
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!campaign.brandId) return;
    if (
      campaign.budgetCap === null ||
      !Number.isFinite(campaign.budgetCap) ||
      campaign.budgetCap <= 0
    ) {
      return;
    }

    const monthStart = startOfUtcMonth(now);
    const cycleVideos = videos.filter(
      (v) => v.postedAt !== null && v.postedAt >= monthStart,
    );
    const cpm: CpmConfig = {
      cpmRate: campaign.cpmRate,
      cpmViewUnit: campaign.cpmViewUnit,
      cpmCapViews: campaign.cpmCapViews,
      cpmTiers: (campaign.cpmTiers ?? []) as CpmTier[],
      cpmMode: campaign.cpmMode,
      cpmMinViews: campaign.cpmMinViews,
    };
    const cycleSpend = computeCycleSpend(
      cycleVideos.map((v) => ({
        perPlatformViews: Object.values(viewsByPlatform(v.posts)),
      })),
      campaign.paymentPerVideo ?? 0,
      campaign.viewBonuses ?? [],
      (campaign.viewBonusMode as BonusMode) ?? "REPLACE",
      campaign.basePayMinViews,
      cpm,
    );

    const cycleKey = utcMonthKey(now);
    const candidates = evaluateBudgetCapAlerts({
      campaignId: campaign.id,
      campaignName: campaign.name,
      budgetCap: campaign.budgetCap,
      cycleSpend,
      cycleKey,
      archivedAt: campaign.archivedAt,
    });
    if (candidates.length === 0) return;

    const existingRows: ExistingCampaignTrendAlertRow[] =
      await prisma.campaignTrendAlert.findMany({
        where: {
          campaignId: campaign.id,
          alertType: { in: ["BUDGET_CAP_80", "BUDGET_CAP_100"] },
          period: cycleKey,
        },
        select: {
          id: true,
          campaignId: true,
          alertType: true,
          period: true,
          cooldownUntil: true,
          dismissedAt: true,
        },
      });

    const plan = planWrites(existingRows, candidates, now);
    if (plan.upserts.length === 0) return;
    await executeTrendWritePlan(campaign.brandId, plan, now);
  } catch (err) {
    console.error(
      `[budget-cap] alert check failed for campaign ${campaign.id}:`,
      err instanceof Error ? err.message : err,
    );
  }
}
