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
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedModule } from "@/lib/community/courses";

const patchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    summary: z.string().max(2000).nullable().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedModule(communityId!, id))) {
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

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;

  if (!(await findOwnedModule(communityId!, id))) {
    return NextResponse.json({ error: "Module not found" }, { status: 404 });
  }

  await prisma.courseModule.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
