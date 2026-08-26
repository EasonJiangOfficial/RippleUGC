/**
 * POST /api/org/preview-role?orgKind=brand|community — start a read-only
 * "Preview as a team-member role" session.
 *
 * An org OWNER previews the permission surface of one of their NON-OWNER seats
 * (a newly hired MANAGER/CSM/VA/EDITOR). It is NOT a userId session-swap: the
 * signed cookie carries the seat's ROLE (+ the target seat, for the banner name
 * and a live-seat re-check), and `applyPreviewRoleCap` (inside requireOrgSession)
 * caps the owner's effective teamRole down to a non-owner seat so every
 * owner-only gate 403s exactly as it would for a real Manager.
 *
 * Authorization (all enforced here):
 *  - NO NESTING: blocked under an admin "Log in as" (guardAdminImpersonation)
 *    and under a leader "View as" (rc_impersonate cookie present).
 *  - OWNER-ONLY to start (requireOrgSession → teamRole must be OWNER). A MANAGER
 *    seat is 403 — managers must never preview other staff. (If a preview is
 *    already live, requireOrgSession returns the CAPPED MANAGER role, which also
 *    naturally 403s here → no nesting of previews.)
 *  - TARGET must hold a LIVE, non-owner BrandTeamMember seat on the
 *    SESSION-resolved org — a cross-org / unknown id is a 404, never an IDOR
 *    existence oracle.
 *
 * On success: a PreviewRoleSession audit row is created and a signed, httpOnly
 * cookie is set. The hard read-only boundary (blocking every non-GET while the
 * cookie is present) lives in middleware.ts / lib/community/mutation-guard.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { parseOrgKindParam } from "@/lib/org/member-statuses";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import {
  PREVIEW_ROLE_COOKIE,
  PREVIEW_ROLE_MAX_AGE_SEC,
  isPreviewRole,
  signPreviewRoleToken,
  type PreviewOrgKind,
  type PreviewRole,
} from "@/lib/org/preview-role-cookie";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { previewHomeForRole } from "@/lib/org/preview-role-home";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(req: NextRequest) {
  // NO NESTING (admin act-as wins): runs the FULL admin claim validation.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  // NO NESTING (View-as wins): a live read-only "View as" owns the surface.
  if (req.cookies.has(IMPERSONATION_COOKIE)) {
    return NextResponse.json(
      { error: "Exit 'View as' before previewing a role" },
      { status: 403 },
    );
  }

  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;
  // OWNER-ONLY: a MANAGER (or a session already capped by a live preview) → 403.
  if (org.teamRole !== "OWNER") {
    return NextResponse.json({ error: "Owner access required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const targetUserId = (body as { targetUserId?: unknown })?.targetUserId;
  if (typeof targetUserId !== "string" || !targetUserId) {
    return NextResponse.json({ error: "Missing targetUserId" }, { status: 400 });
  }
  // An owner may never "preview" their own owner seat.
  if (targetUserId === org.userId || targetUserId === org.brandId) {
    return NextResponse.json(
      { error: "Cannot preview your own seat" },
      { status: 400 },
    );
  }

  // TARGET must be a LIVE, non-owner seat on the SESSION-resolved org. Keyed on
  // (brandId, userId) so a foreign/unknown id is indistinguishable from a
  // missing one → 404 (never an existence oracle).
  const seat = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: org.brandId, userId: targetUserId } },
    select: { role: true },
  });
  if (!seat) {
    return NextResponse.json({ error: "Team member not found" }, { status: 404 });
  }
  if (seat.role === "OWNER" || !isPreviewRole(seat.role)) {
    return NextResponse.json(
      { error: "That seat cannot be previewed" },
      { status: 400 },
    );
  }

  const role: PreviewRole = seat.role;
  const orgKind: PreviewOrgKind =
    orgKindResult.orgKind === "COMMUNITY" ? "community" : "brand";

  // Audit row (owner invariant): the revocation handle + liveness the cap and
  // status endpoint re-check on every read.
  const session = await prisma.previewRoleSession.create({
    data: { orgId: org.brandId, targetUserId, role },
    select: { id: true },
  });

  const token = await signPreviewRoleToken({
    previewId: session.id,
    orgId: org.brandId,
    orgKind,
    role,
    targetUserId,
  });

  // Land the owner on the seat's REAL home, not the leader dashboard. A VA
  // works at /va and an editor at /editor; sending a "preview as your editor"
  // to /brand/dashboard showed a capped MANAGER view of a surface that editor
  // never opens — the "view-as is inaccurate" report. MANAGER has no separate
  // workspace, so it keeps the leader dashboard (where the teamRole cap is
  // exactly the thing being previewed).
  const redirect = previewHomeForRole(role, orgKind);
  const res = NextResponse.json({ ok: true, redirect });
  res.cookies.set({
    name: PREVIEW_ROLE_COOKIE,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PREVIEW_ROLE_MAX_AGE_SEC,
  });
  return res;
}

export const POST = routeHandler("org/preview-role POST", postHandler);
