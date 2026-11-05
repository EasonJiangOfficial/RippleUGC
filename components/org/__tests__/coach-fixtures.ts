import type { ActiveDeal, CoachDeal } from "@/components/org/coach-api";

/** A student's personal UGC deal as GET /api/community/creators/[id] sends it (contract K3). */
export function coachDeal(over: Partial<CoachDeal> & Pick<CoachDeal, "id" | "name">): CoachDeal {
  return {
    updatedAt: "2026-10-27T10:00:00.000Z",
    description: "",
    color: "#0a66ed",
    defaultHashtags: null,
    dailyVideos: 1,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    ...over,
  };
}

/** One of the payload's `activeDeals`: a coach-editable deal unless `over` says otherwise. */
export function activeDeal(
  deal: CoachDeal,
  over: Partial<Pick<ActiveDeal, "editable" | "brandSponsored" | "accountCount">> = {},
): ActiveDeal {
  return { ...deal, editable: true, brandSponsored: false, accountCount: 0, ...over };
}

/** A joined brand-sponsored deal: read-only terms, no tracking-only account on it. */
export function brandDeal(over: Partial<CoachDeal> & Pick<CoachDeal, "id" | "name">, accountCount = 0): ActiveDeal {
  return activeDeal(coachDeal(over), { editable: false, brandSponsored: true, accountCount });
}
