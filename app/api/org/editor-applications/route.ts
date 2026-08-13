/**
 * GET /api/org/editor-applications — an org's incoming editor-join
 * applications (default PENDING, the "needs your review" queue).
 *
 * ONE route serving both brand and community orgs: `requireOrgSession()`
 * (no orgKind) already resolves either kind generically (mirrors the public
 * team-invite meta route's `invite.brand.orgType` handling), so — unlike the
 * invite-LINK create/revoke routes, which are split into brand/community
 * siblings only because they sit behind two different page trees — this
 * needs no split. Gated by `requireTeamInviteManager`, the SAME raw-role
 * re-check ("true OWNER or MANAGER on THIS org") the invite-link routes use.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/brand-auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import { listOrgApplications } from "@/lib/editor/org-applications";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import type { EditorOrgApplicationStatus } from "@prisma/client";

const VALID_STATUSES = new Set(["PENDING", "ACCEPTED", "DECLINED", "all"]);

async function handleGet(req: NextRequest): Promise<NextResponse> {
  const session = await requireOrgSession();
  if (session.error) return session.error;

  const managerCheck = await requireTeamInviteManager(session.brandId, session.userId);
  if (managerCheck) return managerCheck;

  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status") ?? "PENDING";
  const status = VALID_STATUSES.has(statusParam)
    ? (statusParam as EditorOrgApplicationStatus | "all")
    : "PENDING";

  const applications = await listOrgApplications(session.brandId, status);
  return NextResponse.json({ applications });
}

export const GET = withJsonErrorBoundary("org/editor-applications GET", handleGet);
