/**
 * Update / delete a community course (leader only).
 *  - PATCH  /api/community/courses/[id]   → title / summary / published
 *  - DELETE /api/community/courses/[id]   → delete (cascades modules + lessons)
 *
 * Ownership: the course must belong to the acting community (findOwnedCourse).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedCourse } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { refuseStaffWrite } from "@/lib/org/staff-write-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { routeHandler } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    summary: z.string().max(2000).nullable().optional(),
    published: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Keep this call on ONE line and in exactly this spelling —
  // lib/org/__tests__/staff-content-guard-parity.test.ts regex-matches
  // `await requireOrgLeader({ allowStaff: true })` and fails on any other form.
  const { orgId, userId, teamRole, error } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;

  // `allowStaff: true` above ADMITS a confined VA / EDITOR / HEAD_EDITOR seat
  // (teamRole "STAFF"), scoped to the oldest seat it holds — for a pool editor
  // that is the Ripple platform org that owns the training curriculum. Staff
  // may read and ADD org content, never rewrite or destroy it; see
  // lib/org/staff-write-guard.ts. Runs BEFORE findOwnedCourse so a staff seat
  // cannot probe which course ids exist.
  const staffRefusal = refuseStaffWrite(teamRole);
  if (staffRefusal) return staffRefusal;

  const { id } = await params;

  const owned = await findOwnedCourse(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.kind));
  if (disabled) return disabled;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const course = await prisma.course.update({ where: { id }, data: parsed.data });
  return NextResponse.json({ course });
}

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Keep this call on ONE line and in exactly this spelling —
  // lib/org/__tests__/staff-content-guard-parity.test.ts regex-matches
  // `await requireOrgLeader({ allowStaff: true })` and fails on any other form.
  const { orgId, userId, teamRole, error } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;

  // `allowStaff: true` above ADMITS a confined VA / EDITOR / HEAD_EDITOR seat
  // (teamRole "STAFF"), scoped to the oldest seat it holds — for a pool editor
  // that is the Ripple platform org that owns the training curriculum. Staff
  // may read and ADD org content, never rewrite or destroy it; see
  // lib/org/staff-write-guard.ts. Runs BEFORE findOwnedCourse so a staff seat
  // cannot probe which course ids exist.
  const staffRefusal = refuseStaffWrite(teamRole);
  if (staffRefusal) return staffRefusal;

  const { id } = await params;

  const owned = await findOwnedCourse(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.kind));
  if (disabled) return disabled;

  await prisma.course.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const PATCH = routeHandler("community/courses/[id] PATCH", patchHandler);
export const DELETE = routeHandler("community/courses/[id] DELETE", deleteHandler);
