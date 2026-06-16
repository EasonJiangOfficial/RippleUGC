import { prisma } from "@/lib/prisma";
import { resolveRangeWindow } from "@/lib/community/dashboard/content";
import type { OverviewWindow } from "@/lib/brand/overview";
import type {
  BrandOverviewRange,
  CommunityOverviewRange,
} from "@/lib/brand/overview-types";

const BRAND_RANGES: ReadonlySet<BrandOverviewRange> = new Set([
  "all",
  "day",
  "week",
  "month",
  "cycle",
  "custom",
]);

const COMMUNITY_RANGES: ReadonlySet<CommunityOverviewRange> = new Set([
  "all",
  "day",
  "week",
  "month",
  "custom",
]);

export type OverviewWindowResolution =
  | {
      ok: true;
      range: BrandOverviewRange;
      window: OverviewWindow;
      cycleId: string | null;
    }
  | { ok: false; status: 400 | 404; error: string };

export type CommunityOverviewWindowResolution =
  | {
      ok: true;
      range: CommunityOverviewRange;
      window: OverviewWindow;
      cycleId: null;
    }
  | { ok: false; status: 400; error: string };

function parseBrandRange(value: string | null): BrandOverviewRange {
  return BRAND_RANGES.has(value as BrandOverviewRange)
    ? (value as BrandOverviewRange)
    : "all";
}

function parseCommunityRange(value: string | null): CommunityOverviewRange {
  return COMMUNITY_RANGES.has(value as CommunityOverviewRange)
    ? (value as CommunityOverviewRange)
    : "all";
}

function validateCustomWindow(
  range: "custom" | string,
  start: string | null,
  end: string | null,
): { ok: true } | { ok: false; error: string } {
  if (range !== "custom") return { ok: true };

  const startMs = start ? Date.parse(start) : NaN;
  const endMs = end ? Date.parse(end) : NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return {
      ok: false,
      error:
        "Custom range requires valid start and end dates with start on or before end",
    };
  }
  return { ok: true };
}

export async function resolveBrandOverviewWindow({
  brandId,
  rangeParam,
  start,
  end,
  cycleId,
}: {
  brandId: string;
  rangeParam: string | null;
  start: string | null;
  end: string | null;
  cycleId: string | null;
}): Promise<OverviewWindowResolution> {
  const range = parseBrandRange(rangeParam);
  const custom = validateCustomWindow(range, start, end);
  if (!custom.ok) return { ok: false, status: 400, error: custom.error };

  if (range === "cycle") {
    if (!cycleId) {
      return {
        ok: false,
        status: 400,
        error: "Cycle range requires a cycleId",
      };
    }

    const cycle = await prisma.payCycle.findFirst({
      where: { id: cycleId, brandId },
      select: { id: true, periodStart: true, periodEnd: true },
    });
    if (!cycle) {
      return { ok: false, status: 404, error: "Pay cycle not found" };
    }
    return {
      ok: true,
      range,
      cycleId: cycle.id,
      window: { gte: cycle.periodStart, lte: cycle.periodEnd },
    };
  }

  return {
    ok: true,
    range,
    cycleId: null,
    window: resolveRangeWindow(range, { start, end }),
  };
}

export function resolveCommunityOverviewWindow({
  rangeParam,
  start,
  end,
}: {
  rangeParam: string | null;
  start: string | null;
  end: string | null;
}): CommunityOverviewWindowResolution {
  const range = parseCommunityRange(rangeParam);
  const custom = validateCustomWindow(range, start, end);
  if (!custom.ok) return { ok: false, status: 400, error: custom.error };

  return {
    ok: true,
    range,
    cycleId: null,
    window: resolveRangeWindow(range, { start, end }),
  };
}
