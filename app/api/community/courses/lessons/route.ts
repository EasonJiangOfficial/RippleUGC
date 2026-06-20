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
import { requireCommunityLeader } from "@/lib/community/auth";
import { findOwnedModule, nextLessonSortOrder, resourceSchema } from "@/lib/community/courses";

const schema = z.object({
  moduleId: z.string().min(1),
  title: z.string().min(1).max(200),
  description: z.string().max(10000).optional(),
  resources: resourceSchema.optional(),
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

  if (!(await findOwnedModule(communityId!, parsed.data.moduleId))) {
    return NextResponse.json({ error: "Module not found" }, { status: 404 });
  }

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
