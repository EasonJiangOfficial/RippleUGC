/**
 * GET / PUT /api/brand/monthly-downloads
 *
 * The brand's app/site DOWNLOADS PER CALENDAR MONTH — the input behind the
 * dashboard's "Cost per download = Total Paid ÷ downloads" metric.
 *
 *   GET  → all of THIS brand's stored monthly rows (`{ year, month, downloads }`),
 *          plus the resolved current `{year, month}` so the UI can default the
 *          editor to the present month.
 *   PUT  → upsert one month's count: `{ year, month, downloads }`. Idempotent on
 *          the `(brandId, year, month)` unique key, so re-saving the same month
 *          overwrites rather than duplicating.
 *
 * Brand scope / IDOR: every row is keyed + filtered on the session-resolved
 * `brand.brandId` — a brand can only ever set/read its OWN downloads. The body
 * NEVER carries a brandId; it is taken from the session, so a brand cannot write
 * another brand's row by spoofing the payload.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org is
 * rejected with 403 — communities have no money/spend surface, so a
 * cost-per-download input is meaningless for them.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { monthsForWindow } from "@/lib/brand/monthly-downloads";
import { aggregatePaidByMonth } from "@/lib/brand/monthly-paid.server";
import type { PaidByMonth } from "@/lib/brand/monthly-paid";

/** Serialized monthly-downloads row returned to the client. */
export interface BrandMonthlyDownloadsRow {
  year: number;
  month: number;
  downloads: number;
}

export interface BrandMonthlyDownloadsResponse {
  rows: BrandMonthlyDownloadsRow[];
  /** Resolved current UTC `{year, month}` so the editor defaults to this month. */
  current: { year: number; month: number };
  /**
   * This brand's accrued spend (paid) per CALENDAR MONTH — the NUMERATOR for
   * cost-per-download, summed by the client over the SAME calendar months it
   * sums downloads (`monthsForWindow`), so the metric covers one coherent
   * period (paid ÷ downloads, both over the active window's calendar months).
   * Covers the union of the 30d + 90d windows so a window toggle needs no
   * refetch. Brand-scoped; only months with paid appear.
   */
  paidByMonth: PaidByMonth[];
}

/**
 * Reject a COMMUNITY org (the JWT orgType can be stale, so re-read from the DB).
 * Returns a 403 response when the org is a community, else null.
 */
async function rejectCommunity(brandId: string): Promise<NextResponse | null> {
  const org = await prisma.user.findUnique({
    where: { id: brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }
  return null;
}

export async function GET() {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const community = await rejectCommunity(brand.brandId);
  if (community) return community;

  const now = new Date();

  // The calendar months the cost-per-download metric can cover: the union of the
  // 30d (current month) and 90d (trailing 3 months) windows — i.e. just the 90d
  // set, which already contains the 30d month. Both the downloads denominator
  // and the paid numerator are summed over this same set client-side, so the
  // ratio stays period-coherent regardless of the active window.
  const windowMonths = monthsForWindow("90d", now);

  // BRAND scope: only THIS brand's rows + spend. No cross-brand read possible.
  const [rows, paidByMonth] = await Promise.all([
    prisma.brandMonthlyDownloads.findMany({
      where: { brandId: brand.brandId },
      orderBy: [{ year: "desc" }, { month: "desc" }],
      select: { year: true, month: true, downloads: true },
    }),
    aggregatePaidByMonth(brand.brandId, windowMonths),
  ]);

  const body: BrandMonthlyDownloadsResponse = {
    rows,
    current: { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 },
    paidByMonth,
  };
  return NextResponse.json(body);
}

/**
 * Upsert body. `downloads` is a non-negative integer capped at a generous bound
 * to reject absurd input; `month` is 1–12; `year` a four-digit calendar year.
 */
const putSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  downloads: z.number().int().min(0).max(1_000_000_000),
});

export async function PUT(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const community = await rejectCommunity(brand.brandId);
  if (community) return community;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = putSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "year (2000 to 2100), month (1 to 12), and downloads (≥0) are required" },
      { status: 400 },
    );
  }
  const { year, month, downloads } = parsed.data;

  // BRAND scope / IDOR guard: the brandId in the unique key is ALWAYS the
  // session brand — the request body cannot target another brand's row.
  const row = await prisma.brandMonthlyDownloads.upsert({
    where: {
      brandId_year_month: { brandId: brand.brandId, year, month },
    },
    create: { brandId: brand.brandId, year, month, downloads },
    update: { downloads },
    select: { year: true, month: true, downloads: true },
  });

  return NextResponse.json(row);
}
