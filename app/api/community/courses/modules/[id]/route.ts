/**
 * Update / delete a course module (leader only).
 *  - PATCH  /api/community/courses/modules/[id]   → title / summary / sortOrder
 *  - DELETE /api/community/courses/modules/[id]   → delete (cascades lessons)
 *
 * Ownership: the module's course must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedModule } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { routeHandler } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    summary: z.string().max(2000).nullable().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const { id } = await params;

  const owned = await findOwnedModule(orgId!, id);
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

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const courseModule = await prisma.courseModule.update({ where: { id }, data: parsed.data });
  return NextResponse.json({ module: courseModule });
}

export const PATCH = routeHandler("community/courses/modules/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const { id } = await params;

  const owned = await findOwnedModule(orgId!, id);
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

  await prisma.courseModule.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("community/courses/modules/[id] DELETE", deleteHandler);
