/**
 * Reorder a course's modules (leader only).
 *  - PUT /api/community/courses/modules/reorder
 *    body: { courseId, moduleIds: [id, …] }   → { ok: true }
 *
 * The owner asked (2026-07-31) to drag course sections and lessons into a
 * manual order. This is the ONE write that expresses the module half of it.
 *
 * The payload must be the COMPLETE order — every module in the course, exactly
 * once. That is a deliberate constraint, not an inconvenience: it is what makes
 * two racing reorders resolve deterministically (see `applyDenseOrder`). A
 * partial list is REJECTED (409), never merged.
 *
 * Routing note: this static segment sits beside the dynamic
 * `modules/[id]/route.ts`. Next.js matches static segments first, so "reorder"
 * is never swallowed as a module id.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedCourse, reorderCourseModules } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { routeHandler } from "@/lib/api/json-boundary";

const schema = z.object({
  courseId: z.string().min(1),
  moduleIds: z
    .array(z.string().min(1))
    .min(1)
    // Each entry becomes its own UPDATE inside ONE transaction, so this cap is
    // really a bound on transaction duration, not on payload size — mirrors the
    // roadmap reorder's own 500 for the same reason.
    .max(500),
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

  // The SAME ownership guard every other module mutation uses. Without it a
  // leader of community A could renumber community B's course.
  const course = await findOwnedCourse(orgId!, parsed.data.courseId);
  if (!course) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(course.kind));
  if (disabled) return disabled;

  const result = await reorderCourseModules(parsed.data.courseId, parsed.data.moduleIds);
  if (!result.ok) {
    // Both failure reasons mean the same thing to the caller — your view of the
    // course is stale, reload and resend — and both are 409, not 500: nothing
    // was written either way.
    return NextResponse.json(
      {
        error: "Send the complete section order: every section exactly once. Reload and try again.",
        code: result.reason,
        expected: result.expected,
        received: result.received,
      },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true });
}

export const PUT = routeHandler("community/courses/modules/reorder PUT", putHandler);
