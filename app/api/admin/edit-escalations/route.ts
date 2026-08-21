/**
 * GET /api/admin/edit-escalations?scope=all|platform[&status=OPEN] — Ripple's
 * editor-escalation queue (ADMIN session).
 *
 * ═══ THE ONE THING THAT MUST NOT BE "TIDIED" ════════════════════════════════
 * `EditorEscalation.brandId IS NULL` means "no sponsoring org, so this is
 * RIPPLE's to handle". Those rows have no other inbox anywhere in the product.
 *
 * `scope=all` therefore issues NO predicate on `brandId` whatsoever, and
 * `scope=platform` issues the explicit `brandId IS NULL`. Both come from
 * `adminEscalationWhere` (lib/editor/escalation.ts) and this route never spells
 * a `brandId` filter of its own. Writing the queue as "everything that is not
 * some org's" — `brandId: { not: … }` — compiles to `"brandId" <> $1`, which is
 * UNKNOWN for NULL in SQL, and would silently empty the queue of exactly the
 * rows it exists for. A guard test pins that.
 *
 * READ-ONLY.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  ESCALATION_LIST_SELECT,
  ESCALATION_ORDER_BY,
  ESCALATION_PAGE_SIZE,
  ESCALATION_STATUSES,
  adminEscalationWhere,
  escalationCountsByStatus,
  isEscalationStatus,
} from "@/lib/editor/escalation";

async function getHandler(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const rawScope = req.nextUrl.searchParams.get("scope");
  if (rawScope !== null && rawScope !== "all" && rawScope !== "platform") {
    return NextResponse.json(
      { error: "scope must be 'all' or 'platform'" },
      { status: 400 },
    );
  }
  const scope = rawScope === "platform" ? "PLATFORM" : "ALL";

  const rawStatus = req.nextUrl.searchParams.get("status");
  if (rawStatus !== null && !isEscalationStatus(rawStatus)) {
    return NextResponse.json(
      { error: `status must be one of ${ESCALATION_STATUSES.join(", ")}` },
      { status: 400 },
    );
  }

  const [escalations, grouped] = await Promise.all([
    prisma.editorEscalation.findMany({
      where: adminEscalationWhere(scope, rawStatus),
      select: ESCALATION_LIST_SELECT,
      orderBy: [...ESCALATION_ORDER_BY],
      take: ESCALATION_PAGE_SIZE,
    }),
    prisma.editorEscalation.groupBy({
      by: ["status"],
      where: adminEscalationWhere(scope),
      _count: { _all: true },
    }),
  ]);

  return NextResponse.json({
    scope,
    escalations,
    counts: escalationCountsByStatus(grouped),
  });
}

export const GET = withJsonErrorBoundary(
  "admin/edit-escalations GET",
  getHandler,
);
