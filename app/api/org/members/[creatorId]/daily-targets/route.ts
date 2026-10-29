/**
 * GET /api/org/members/[creatorId]/daily-targets?orgKind=brand|community&month=YYYY-MM
 *   One creator's month of daily video targets for the coach calendar
 *   (contract C): per local day, the summed target of the UGC deals active
 *   that day, the distinct videos that went live, and hit / partial / missed /
 *   none / future. `month` defaults to the creator's current local month.
 *
 * Gate: the post-detail route's (lib/org/post-detail.ts `requireOrgMemberGate`).
 * 400 bad orgKind or month, 401 no session, 403 not an OWNER/MANAGER of that
 * org or creator not on its roster. Rules and payload:
 * lib/org/daily-target-calendar.ts. Money-free and email-free.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { MONTH_PATTERN, loadDailyTargetCalendar } from "@/lib/org/daily-target-calendar";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const { creatorId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const months = req.nextUrl.searchParams.getAll("month");
  if (months.length > 1 || (months.length === 1 && !MONTH_PATTERN.test(months[0]))) {
    return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 });
  }
  return NextResponse.json(await loadDailyTargetCalendar(gated.gate, creatorId, months[0] ?? null));
}
