/**
 * Fixtures for the UGC deal page's Revenue Tracking card
 * (`/review/harness/deal-revenue-gap`), shaped to reproduce the state the
 * owner reported the dead space on: a pay structure with FIVE view-bonus
 * tiers, both extra pay lanes on, beside an earnings summary with nothing
 * earned yet.
 */
import type { PayStructureValues } from "@/components/campaigns/PayStructureForm";
import type { RevenueTierSummary } from "@/components/campaigns/RevenueTrackingCard";

/** The tall case: five tiers, CPM on, retainer + one-time both on. */
export const DEAL_PAY_TALL: PayStructureValues = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [
    { views: 10000, bonus: 10 },
    { views: 50000, bonus: 25 },
    { views: 100000, bonus: 60 },
    { views: 500000, bonus: 150 },
    { views: 1000000, bonus: 400 },
  ],
  viewBonusMode: "REPLACE",
  cpmRate: 2,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmMinViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: 14,
  retainerEnabled: true,
  retainerAmount: 200,
  flatRateEnabled: true,
  flatRateAmount: 500,
};

/** Nothing posted yet — the "Total Earned $0.00" state from the report. */
export const TIER_SUMMARY_EMPTY: RevenueTierSummary = {
  base: { count: 0, subtotal: 0 },
  tiers: [],
  cpmTotal: 0,
};

/** A deal that HAS earned, so the summary column carries real rows. */
export const TIER_SUMMARY_EARNING: RevenueTierSummary = {
  base: { count: 6, subtotal: 150 },
  tiers: [
    { tier: { views: 10000, bonus: 10 }, count: 3, subtotal: 30 },
    { tier: { views: 50000, bonus: 25 }, count: 2, subtotal: 50 },
    { tier: { views: 100000, bonus: 60 }, count: 1, subtotal: 60 },
  ],
  cpmTotal: 84.5,
};
