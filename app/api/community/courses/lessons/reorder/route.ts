/**
 * Reorder a module's lessons (leader only).
 *  - PUT /api/community/courses/lessons/reorder
 *    body: { moduleId, lessonIds: [id, …] }   → { ok: true }
 *
 * The lesson half of the 2026-07-31 drag-to-reorder request; the module half is
 * `modules/reorder/route.ts` and the two are deliberately symmetric.
 *
 * The payload must be the COMPLETE order — every lesson in the module, exactly
 * once — which is what makes two racing reorders resolve deterministically (see
 * `applyDenseOrder`). A partial list is REJECTED (409), never merged.
 *
 * WITHIN ONE MODULE ONLY. `moduleId` scopes both the ownership check and the
 * lesson set, so this endpoint cannot re-parent a lesson into another module
 * even if a client asked it to — a cross-module id is simply not in the set and
 * fails the completeness check. Moving a lesson between modules is a different
 * operation and is not offered here.
 *
 * Routing note: this static segment sits beside the dynamic
 * `lessons/[id]/route.ts`. Next.js matches static segments first, so "reorder"
 * is never swallowed as a lesson id.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedModule, reorderModuleLessons } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { routeHandler } from "@/lib/api/json-boundary";

const schema = z.object({
  moduleId: z.string().min(1),
  lessonIds: z.array(z.string().min(1)).min(1).max(500),
});

async function putHandler(req: NextRequest) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // The SAME ownership guard every other lesson mutation uses — the module's
  // course must belong to the acting community.
  const owned = await findOwnedModule(orgId!, parsed.data.moduleId);
  if (!owned) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.course.kind));
  if (disabled) return disabled;

  const result = await reorderModuleLessons(parsed.data.moduleId, parsed.data.lessonIds);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: "Send the complete lesson order: every lesson exactly once. Reload and try again.",
        code: result.reason,
        expected: result.expected,
        received: result.received,
      },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true });
}

export const PUT = routeHandler("community/courses/lessons/reorder PUT", putHandler);
