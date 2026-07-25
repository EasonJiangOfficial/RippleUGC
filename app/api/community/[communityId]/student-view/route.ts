/**
 * POST /api/community/[communityId]/student-view — start a read-only,
 * self-scoped "Student view" preview of a community's MEMBER surface.
 *
 * The founder question this answers: *"what does a student actually see?"* A
 * community founder holds no `BrandMembership` in their own community, so every
 * member route correctly refuses them. This mints a narrow, audited, read-only
 * capability that unlocks the member SHELL of a community THEY own or staff —
 * and nothing else.
 *
 * Authorization (all enforced here):
 *  - NO NESTING: blocked under an admin "Log in as" (guardAdminImpersonation)
 *    and under a leader "View as" (rc_impersonate cookie present). A preview
 *    must never compose with an identity swap.
 *  - SELF-SCOPED: the community is taken from the PATH and the viewer from the
 *    SESSION; the caller must own or staff THAT community
 *    (`resolveCommunityRelation`). There is no request field that can name a
 *    different community or a different viewer — previewing someone else's
 *    community, or previewing as somebody else, is unrepresentable.
 *  - 404, NEVER AN EXISTENCE ORACLE: a community the caller has no standing on
 *    is indistinguishable from a non-existent one, a brand org, or a plain user.
 *
 * On success: a CommunityStudentViewSession audit row is created and a signed,
 * httpOnly cookie is set. The hard read-only boundary (blocking every non-GET
 * while the cookie is present) lives in middleware.ts /
 * lib/community/mutation-guard.ts — this route never authorizes a write.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { PREVIEW_ROLE_COOKIE } from "@/lib/org/preview-role-cookie";
import { resolveCommunityRelation } from "@/lib/community/student-view";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_MAX_AGE_SEC,
  signStudentViewToken,
} from "@/lib/community/student-view-cookie";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Ctx = { params: Promise<{ communityId: string }> };

async function postHandler(req: NextRequest, ctx: Ctx) {
  // NO NESTING (admin act-as wins): runs the FULL admin claim validation.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  // NO NESTING (View-as wins): a live read-only "View as" owns the surface.
  if (req.cookies.has(IMPERSONATION_COOKIE)) {
    return NextResponse.json(
      { error: "Exit 'View as' before opening the student view" },
      { status: 403 },
    );
  }
  // NO NESTING (preview-role): two read-only modes at once would stack two
  // fixed banners on top of each other and make "which preview am I in?"
  // ambiguous — the exact confusion this feature must not create. The reverse
  // direction is already impossible: POST /api/org/preview-role is a non-GET
  // request, so the read-only wall blocks it while rc_student_view is present.
  if (req.cookies.has(PREVIEW_ROLE_COOKIE)) {
    return NextResponse.json(
      { error: "Exit the role preview before opening the student view" },
      { status: 403 },
    );
  }

  const { communityId } = await ctx.params;

  const { userId, error } = await requireSession();
  if (error || !userId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // SELF-SCOPED: the caller must own or staff THIS community. A caller with no
  // standing gets the same 404 as a missing/non-community id — never an oracle.
  const relation = await resolveCommunityRelation(communityId, userId);
  if (!relation) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  // One live preview per viewer: end any earlier un-ended row first, so the
  // audit never accumulates orphans and a stale cookie for a DIFFERENT community
  // cannot remain server-side-live after the viewer moves on.
  await prisma.communityStudentViewSession.updateMany({
    where: { viewerUserId: userId, endedAt: null },
    data: { endedAt: new Date() },
  });

  const session = await prisma.communityStudentViewSession.create({
    data: { communityId, viewerUserId: userId, relation },
    select: { id: true },
  });

  const token = await signStudentViewToken({
    previewId: session.id,
    communityId,
    viewerUserId: userId,
    relation,
  });

  const res = NextResponse.json({
    ok: true,
    relation,
    redirect: `/community-view/${communityId}`,
  });
  res.cookies.set({
    name: STUDENT_VIEW_COOKIE,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: STUDENT_VIEW_MAX_AGE_SEC,
  });
  return res;
}

export const POST = withJsonErrorBoundary<Ctx>(
  "community/student-view POST",
  postHandler,
);
