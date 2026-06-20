/**
 * Create a course module (leader only).
 *  - POST /api/community/courses/modules   body: { courseId, title, summary? }
 *
 * Ownership: the parent course must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedCourse, nextModuleSortOrder } from "@/lib/community/courses";

const schema = z.object({
  courseId: z.string().min(1),
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
});

export async function POST(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  if (!(await findOwnedCourse(communityId!, parsed.data.courseId))) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  const courseModule = await prisma.courseModule.create({
    data: {
      courseId: parsed.data.courseId,
      title: parsed.data.title,
      summary: parsed.data.summary ?? null,
      sortOrder: await nextModuleSortOrder(parsed.data.courseId),
    },
  });
  return NextResponse.json({ module: courseModule }, { status: 201 });
}
