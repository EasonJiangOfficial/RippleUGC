/**
 * POST /api/community/student-view/exit — end the current "Student view".
 *
 * The one non-GET path allowed while the `rc_student_view` cookie is present
 * (exempted in lib/community/mutation-guard.ts), so a viewer can ALWAYS leave —
 * the read-only wall must never be able to trap someone inside a preview.
 * Closes the live CommunityStudentViewSession audit row and clears the cookie.
 * Requires a logged-in session so anonymous callers cannot poke it.
 *
 * The audit row is closed only for the LIVE session user (`viewerUserId`), so
 * this endpoint can never end somebody else's preview.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import {
  STUDENT_VIEW_COOKIE,
  verifyStudentViewToken,
} from "@/lib/community/student-view-cookie";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler() {
  const { userId, error } = await requireSession();
  if (error || !userId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Close the live audit row (best-effort) — clearing the cookie is what ends
  // the preview regardless. Scoped to the caller's OWN viewerUserId.
  try {
    const store = await cookies();
    const claim = await verifyStudentViewToken(
      store.get(STUDENT_VIEW_COOKIE)?.value,
    );
    if (claim) {
      await prisma.communityStudentViewSession.updateMany({
        where: { id: claim.previewId, viewerUserId: userId, endedAt: null },
        data: { endedAt: new Date() },
      });
    }
  } catch {
    /* ignore — the cookie clear below is the authoritative end */
  }

  const res = NextResponse.json({ ok: true, home: "/dashboard" });
  res.cookies.set({
    name: STUDENT_VIEW_COOKIE,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}

export const POST = withJsonErrorBoundary(
  "community/student-view/exit POST",
  postHandler,
);
