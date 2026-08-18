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
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;
  const { id } = await params;

  if (!(await findOwnedCourse(orgId!, id))) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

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
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;
  const { id } = await params;

  if (!(await findOwnedCourse(orgId!, id))) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  await prisma.course.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("community/courses/[id] PATCH", patchHandler);
export const DELETE = withJsonErrorBoundary("community/courses/[id] DELETE", deleteHandler);
