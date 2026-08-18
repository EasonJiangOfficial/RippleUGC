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
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET() {
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;
  const courses = await getCoursesForLeader(orgId!);
  return NextResponse.json({ courses });
}

const createSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
});

async function postHandler(req: NextRequest) {
  const { orgId, userId, error } = await requireOrgLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, "course");
  if (disabled) return disabled;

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
    },
  });
  return NextResponse.json({ course }, { status: 201 });
}

export const POST = withJsonErrorBoundary("community/courses POST", postHandler);
