import type { CoachDeal } from "@/components/org/coach-api";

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
