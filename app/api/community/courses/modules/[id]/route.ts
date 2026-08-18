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
import { findOwnedModule } from "@/lib/community/courses";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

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
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;
  const { id } = await params;

  if (!(await findOwnedModule(orgId!, id))) {
    return NextResponse.json({ error: "Module not found" }, { status: 404 });
  }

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

export const PATCH = withJsonErrorBoundary("community/courses/modules/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;
  const { id } = await params;

  if (!(await findOwnedModule(orgId!, id))) {
    return NextResponse.json({ error: "Module not found" }, { status: 404 });
  }

  await prisma.courseModule.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("community/courses/modules/[id] DELETE", deleteHandler);
