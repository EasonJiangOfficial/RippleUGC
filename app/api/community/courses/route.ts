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
import { getCoursesForLeader } from "@/lib/community/courses";
import { parseCourseKind } from "@/lib/community/course-kind";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(req: NextRequest) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const kind = parseCourseKind(new URL(req.url).searchParams.get("kind"));
  const courses = await getCoursesForLeader(orgId!, kind);
  return NextResponse.json({ courses });
}

const createSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
  kind: z.enum(["COURSE", "RECORDED_CALLS"]).optional(),
});

async function postHandler(req: NextRequest) {
  const { orgId, error } = await requireOrgLeader();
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
      brandId: orgId!,
      title: parsed.data.title,
      summary: parsed.data.summary ?? null,
      kind: parseCourseKind(parsed.data.kind),
    },
  });
  return NextResponse.json({ course }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/courses POST", postHandler);
