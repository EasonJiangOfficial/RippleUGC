/**
 * GET /api/brand/overview
 *
 * Range-filterable OVERVIEW metrics for the brand dashboard hero band:
 * { videos, views, audience, payouts } — videos/views/audience each with a
 * per-platform IG/TT/YT split, payouts split paid/pending — plus the brand's
 * pay-cycle list for the "Cycle ▾" range option. The CPM tile derives
 * client-side from the ranged paid ÷ views (lib/brand/cpm).
 *
 * Query params:
 *   - `range`   : "all" | "day" | "week" | "month" | "cycle" | "custom"
 *                 (default "all"; unknown values fall back to "all")
 *   - `start`   : ISO date — only read when range==="custom"
 *   - `end`     : ISO date — only read when range==="custom" (inclusive of its day)
 *   - `cycleId` : PayCycle id — required when range==="cycle"; the window is
 *                 that cycle's [periodStart, periodEnd]
 *
 * Windowing is on `postedAt` (UTC) via the SAME `resolveRangeWindow` the
 * Top-Videos endpoint uses (trailing day/week/month; custom end-of-day
 * inclusive). Trailing ranges also return current-vs-prior-window deltas;
 * all-time/custom/cycle return `deltas: null` (no meaningful prior period).
 *
 * Brand scope (#244 leak guard): identical to the dashboard route — every
 * post/account read is pinned to THIS brand's campaign accounts
 * (`connectedAccount.campaign.brandId === brand.brandId`); payouts read the
 * brand's own Payment rows. A requested cycle must BELONG to this brand (404
 * otherwise — never another brand's bounds).
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org
 * is rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { resolveRangeWindow } from "@/lib/community/dashboard/content";
import {
  aggregateBrandOverview,
  listBrandPayCycleOptions,
  type OverviewWindow,
} from "@/lib/brand/overview";
import type { BrandOverviewData } from "@/lib/brand/overview-types";

/** Range preset; unknown values fall back to the all-time default. */
const rangeSchema = z
  .enum(["all", "day", "week", "month", "cycle", "custom"])
  .catch("all");

/** The serialized overview response. */
export type BrandOverviewApiResponse = BrandOverviewData;

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Re-verify the org sub-type from the DB (the JWT `orgType` may be stale). A
  // COMMUNITY org has its own dashboard; reject it so this stays brand-only.
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const start = params.get("start");
  const end = params.get("end");

  // Custom range MUST carry a well-formed, non-inverted window (same guard as
  // /api/brand/top-videos): a missing/non-ISO/NaN bound would silently degrade
  // to a one-sided or all-time scan, so 400 BEFORE aggregating. A same-day pick
  // (start === end) is valid — the resolver extends `end` to end-of-day.
  if (range === "custom") {
    const startMs = start ? Date.parse(start) : NaN;
    const endMs = end ? Date.parse(end) : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      return NextResponse.json(
        {
          error:
            "Custom range requires valid start and end dates with start on or before end",
        },
        { status: 400 },
      );
    }
  }

  // Cycle range resolves its window from one of THIS brand's pay cycles. The
  // ownership check (`brandId` in the where) is the authz boundary — a cycle
  // id belonging to another brand reads as "not found", never as its bounds.
  let cycleId: string | null = null;
  let window: OverviewWindow;
  if (range === "cycle") {
    const requestedCycleId = params.get("cycleId");
    if (!requestedCycleId) {
      return NextResponse.json(
        { error: "Cycle range requires a cycleId" },
        { status: 400 },
      );
    }
    const cycle = await prisma.payCycle.findFirst({
      where: { id: requestedCycleId, brandId: brand.brandId },
      select: { id: true, periodStart: true, periodEnd: true },
    });
    if (!cycle) {
      return NextResponse.json(
        { error: "Pay cycle not found" },
        { status: 404 },
      );
    }
    cycleId = cycle.id;
    window = { gte: cycle.periodStart, lte: cycle.periodEnd };
  } else {
    window = resolveRangeWindow(range, { start, end });
  }

  const memberIds = await getCommunityMemberIds(brand.brandId);

  const [metrics, cycles] = await Promise.all([
    aggregateBrandOverview({
      brandId: brand.brandId,
      memberIds,
      range,
      window,
      cycleId,
    }),
    listBrandPayCycleOptions(brand.brandId),
  ]);

  const response: BrandOverviewApiResponse = { ...metrics, cycles };
  return NextResponse.json(response);
}
