/**
 * Community course list + create (leader only).
 *  - GET  /api/community/courses        → full course tree (incl. unpublished)
 *  - POST /api/community/courses        → create a course
 *
 * Guarded by requireOrgLeader() — a COMMUNITY or BRAND org leader, scoped to
 * their own org (Course rows are keyed by the org id).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { getCoursesForLeader } from "@/lib/community/courses";
import { parseCourseKind, navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";

export async function GET(req: NextRequest) {
  const { orgId, userId, error } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const kind = parseCourseKind(new URL(req.url).searchParams.get("kind"));
  // The nav key FOLLOWS THE KIND. Recorded calls is a Course twin with its own
  // nav row and its own toggle, so gating both on "course" would make hiding
  // Course silently hide Recorded calls too.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(kind));
  if (disabled) return disabled;
  const courses = await getCoursesForLeader(orgId!, kind);
  return NextResponse.json({ courses });
}

const createSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
  kind: z.enum(["COURSE", "RECORDED_CALLS"]).optional(),
});

async function postHandler(req: NextRequest) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Same rule as GET: the nav key follows the kind being created, so a hidden
  // Course cannot block creating a recorded call, and vice versa.
  const disabled = await refuseHiddenNavFeature(
    orgId!,
    userId!,
    navFeatureKeyForCourseKind(parseCourseKind(parsed.data.kind)),
  );
  if (disabled) return disabled;

  const course = await prisma.course.create({
    data: {
      brandId: orgId!,
      title: parsed.data.title,
      summary: parsed.data.summary ?? null,
      kind: parseCourseKind(parsed.data.kind),
    },
  });
  return NextResponse.json({ course }, { status: 201 });
}

export const POST = routeHandler("community/courses POST", postHandler);
