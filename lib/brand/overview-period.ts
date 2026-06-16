import type {
  BrandOverviewPeriod,
  CommunityOverviewPeriod,
} from "@/lib/brand/overview-types";

export type OverviewPeriod = BrandOverviewPeriod | CommunityOverviewPeriod;

export const DEFAULT_OVERVIEW_PERIOD: BrandOverviewPeriod = {
  range: "all",
  start: "",
  end: "",
  cycleId: null,
};

export function overviewPeriodSearchParams(
  period?: OverviewPeriod | null,
): URLSearchParams {
  const params = new URLSearchParams();
  if (!period) return params;

  params.set("range", period.range);
  if (period.range === "custom") {
    if (period.start) params.set("start", period.start);
    if (period.end) params.set("end", period.end);
  }
  if (period.range === "cycle" && period.cycleId) {
    params.set("cycleId", period.cycleId);
  }
  return params;
}

export function withOverviewPeriod(
  endpoint: string,
  period?: OverviewPeriod | null,
): string {
  const params = overviewPeriodSearchParams(period);
  const qs = params.toString();
  if (!qs) return endpoint;
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}${qs}`;
}

export function overviewPeriodLabel(period?: OverviewPeriod | null): string {
  switch (period?.range ?? "all") {
    case "day":
      return "last 24 hours";
    case "week":
      return "last 7 days";
    case "month":
      return "last 30 days";
    case "custom":
      return "custom range";
    case "cycle":
      return "cycle";
    case "all":
    default:
      return "all time";
  }
}
