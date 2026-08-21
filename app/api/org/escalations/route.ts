/**
 * GET /api/org/escalations?orgKind=brand|community[&status=OPEN] — the acting
 * org's editor-escalation inbox.
 *
 * The org is ALWAYS session-resolved (`requireOrgSession` — the org account
 * itself, or an OWNER/MANAGER seat), exactly as the sibling
 * /api/org/editor-applications inbox does. A client can never name the org
 * whose escalations it reads.
 *
 * ⚠️ ROWS WITH `brandId IS NULL` ARE NOT MISSING FROM THIS LIST BY ACCIDENT.
 * A null brand routes an escalation to RIPPLE's admin queue
 * (/api/admin/edit-escalations), because the post has no sponsoring org. The
 * `WHERE "brandId" = $org` this route issues excludes them, which is the
 * correct answer for an org inbox. See lib/editor/escalation.ts.
 *
 * READ-ONLY. Nothing here raises an escalation or touches a post.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/member-statuses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  ESCALATION_LIST_SELECT,
  ESCALATION_ORDER_BY,
  ESCALATION_PAGE_SIZE,
  ESCALATION_STATUSES,
  escalationCountsByStatus,
  isEscalationStatus,
  orgEscalationWhere,
} from "@/lib/editor/escalation";

async function getHandler(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

  const rawStatus = req.nextUrl.searchParams.get("status");
  if (rawStatus !== null && !isEscalationStatus(rawStatus)) {
    return NextResponse.json(
      { error: `status must be one of ${ESCALATION_STATUSES.join(", ")}` },
      { status: 400 },
    );
  }

  const [escalations, grouped] = await Promise.all([
    prisma.editorEscalation.findMany({
      where: orgEscalationWhere(org.brandId, rawStatus),
      select: ESCALATION_LIST_SELECT,
      orderBy: [...ESCALATION_ORDER_BY],
      take: ESCALATION_PAGE_SIZE,
    }),
    // Counts ignore the status filter on purpose: the tab strip has to show
    // what the other tabs hold, not just the one being looked at.
    prisma.editorEscalation.groupBy({
      by: ["status"],
      where: orgEscalationWhere(org.brandId),
      _count: { _all: true },
    }),
  ]);

  return NextResponse.json({
    escalations,
    counts: escalationCountsByStatus(grouped),
  });
}

export const GET = withJsonErrorBoundary("org/escalations GET", getHandler);
