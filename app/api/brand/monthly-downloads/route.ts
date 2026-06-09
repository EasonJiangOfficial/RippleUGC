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

  // BRAND scope: only THIS brand's rows. No cross-brand read is possible.
  const rows = await prisma.brandMonthlyDownloads.findMany({
    where: { brandId: brand.brandId },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    select: { year: true, month: true, downloads: true },
  });

  const now = new Date();
  const body: BrandMonthlyDownloadsResponse = {
    rows,
    current: { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 },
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
      { error: "year (2000–2100), month (1–12), and downloads (≥0) are required" },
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
