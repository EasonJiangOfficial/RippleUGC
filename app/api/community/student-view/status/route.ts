/**
 * GET /api/community/student-view/status — read-only student-view state for the
 * client banner.
 *
 * The `rc_student_view` cookie is httpOnly, so StudentViewBanner polls this to
 * learn whether a preview is live, which community it is bound to, and where to
 * return on exit. Reports `previewing: true` ONLY when `resolveStudentView`
 * re-verifies the whole chain (signature, audience, community binding, viewer
 * binding, live audit row, live owner/staff standing) — so a stale cookie, one
 * minted for a different community, or one replayed in another user's browser
 * never shows a banner.
 *
 * This endpoint matters beyond cosmetics: the preview cookie makes the WHOLE app
 * read-only for its lifetime (the middleware non-GET wall). A viewer who
 * navigates away from the community-view page must still see that they are in a
 * read-only preview and be able to leave it — otherwise their next save anywhere
 * in the app 403s for no visible reason.
 *
 * Does NOT call resolveActingUserId (this is not the View-as acting-user lane).
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import {
  STUDENT_VIEW_COOKIE,
  verifyStudentViewToken,
} from "@/lib/community/student-view-cookie";
import { resolveStudentView } from "@/lib/community/student-view";

export interface StudentViewStatusResponse {
  previewing: boolean;
  communityId: string | null;
  communityName: string | null;
  /** "OWNER" | "STAFF" — the viewer's live standing on that community. */
  relation: string | null;
}

const NOT_PREVIEWING: StudentViewStatusResponse = {
  previewing: false,
  communityId: null,
  communityName: null,
  relation: null,
};

export async function GET() {
  let raw: string | undefined;
  try {
    const store = await cookies();
    raw = store.get(STUDENT_VIEW_COOKIE)?.value;
  } catch {
    return NextResponse.json(NOT_PREVIEWING);
  }
  // Cheap decode ONLY to learn which community to re-verify against — every
  // authorization decision below comes from resolveStudentView, not this claim.
  const claim = await verifyStudentViewToken(raw);
  if (!claim) return NextResponse.json(NOT_PREVIEWING);

  const { userId, error } = await requireSession();
  if (error || !userId) return NextResponse.json(NOT_PREVIEWING);

  const preview = await resolveStudentView(claim.communityId, userId);
  if (!preview.active) return NextResponse.json(NOT_PREVIEWING);

  const community = await prisma.user.findUnique({
    where: { id: preview.communityId },
    select: { brandName: true, name: true },
  });

  const body: StudentViewStatusResponse = {
    previewing: true,
    communityId: preview.communityId,
    communityName: community?.brandName ?? community?.name ?? null,
    relation: preview.relation,
  };
  return NextResponse.json(body);
}
