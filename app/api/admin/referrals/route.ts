/**
 * GET /api/admin/referrals — program summary, paginated attributions, top referrers
 */
import { NextRequest, NextResponse } from "next/server";
import type { ReferralAttributionStatus } from "@prisma/client";
import { requireAdmin } from "@/lib/admin-auth";
import {
  getReferralProgramSummary,
  getTopReferrers,
  listReferralAttributions,
} from "@/lib/referral/analytics";

const VALID_STATUSES = new Set<ReferralAttributionStatus>([
  "CLICKED",
  "SIGNED_UP",
  "CONVERTED",
  "REVERSED",
  "INVALID",
]);

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:referrals");
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const page = Math.max(1, Number(searchParams.get("page") ?? 1));
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") ?? 20)));
  const statusParam = searchParams.get("status");
  const referrerId = searchParams.get("referrerId") || undefined;

  const status =
    statusParam && VALID_STATUSES.has(statusParam as ReferralAttributionStatus)
      ? (statusParam as ReferralAttributionStatus)
      : undefined;

  const [summary, attributions, topReferrers] = await Promise.all([
    getReferralProgramSummary(),
    listReferralAttributions({ page, limit, status, referrerId }),
    getTopReferrers(10),
  ]);

  return NextResponse.json({
    summary,
    attributions: attributions.items,
    total: attributions.total,
    page: attributions.page,
    limit: attributions.limit,
    topReferrers,
  });
}
