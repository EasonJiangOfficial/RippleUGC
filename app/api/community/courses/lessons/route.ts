/**
 * Create a lesson (leader only).
 *  - POST /api/community/courses/lessons   body: { moduleId, title, description?, resources? }
 *
 * The video is attached separately via the upload-url route, then PATCHed onto
 * the lesson. Ownership: the parent module's course must belong to the community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedModule, nextLessonSortOrder, resourceSchema } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { routeHandler } from "@/lib/api/json-boundary";

const schema = z.object({
  moduleId: z.string().min(1),
  title: z.string().min(1).max(200),
  description: z.string().max(10000).optional(),
  resources: resourceSchema.optional(),
});

async function postHandler(req: NextRequest) {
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

  const owned = await findOwnedModule(orgId!, parsed.data.moduleId);
  if (!owned) {
    return NextResponse.json({ error: "Module not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.course.kind));
  if (disabled) return disabled;

  const lesson = await prisma.lesson.create({
    data: {
      moduleId: parsed.data.moduleId,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      resources: parsed.data.resources ?? undefined,
      sortOrder: await nextLessonSortOrder(parsed.data.moduleId),
    },
  });
  return NextResponse.json({ lesson }, { status: 201 });
}

export const POST = routeHandler("community/courses/lessons POST", postHandler);
