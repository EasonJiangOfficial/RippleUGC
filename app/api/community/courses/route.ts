/**
 * Community course list + create (leader only).
 *  - GET  /api/community/courses        → full course tree (incl. unpublished)
 *  - POST /api/community/courses        → create a course
 *
 * Guarded by requireCommunityLeader() (asserts orgType === "COMMUNITY").
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getCoursesForLeader } from "@/lib/community/courses";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const courses = await getCoursesForLeader(communityId!);
  return NextResponse.json({ courses });
}

const createSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
});

export async function POST(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const course = await prisma.course.create({
    data: {
      brandId: communityId!,
      title: parsed.data.title,
      summary: parsed.data.summary ?? null,
    },
  });
  return NextResponse.json({ course }, { status: 201 });
}
