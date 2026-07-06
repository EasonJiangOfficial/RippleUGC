/**
 * Shared workspace period parsing for editor + VA dashboards.
 */
import { subDays } from "date-fns";

export type WorkspacePeriod = "7d" | "30d" | "90d";

export interface ParsedWorkspacePeriod {
  period: WorkspacePeriod;
  since: Date;
}

const PERIOD_DAYS: Record<WorkspacePeriod, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

/** Parse `?period=7d|30d|90d` (defaults to 30d). */
export function parseWorkspacePeriod(
  param: string | null | undefined,
): ParsedWorkspacePeriod {
  const period: WorkspacePeriod =
    param === "7d" ? "7d" : param === "90d" ? "90d" : "30d";
  return { period, since: subDays(new Date(), PERIOD_DAYS[period]) };
}
