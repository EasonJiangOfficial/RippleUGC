/**
 * Community roadmap (leader only).
 *  - GET /api/community/roadmap   → the roadmap + ordered steps (auto-creates an
 *    empty roadmap on first access)
 *  - PUT /api/community/roadmap   → update title / published
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getRoadmapForLeader, getOrCreateRoadmap } from "@/lib/community/roadmap";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { roadmap, steps } = await getRoadmapForLeader(communityId!);
  return NextResponse.json({ roadmap, steps });
}

const putSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    published: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

export async function PUT(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Ensure the (single, brandId-unique) roadmap exists, then update it.
  await getOrCreateRoadmap(communityId!);

  // Stamp publishedAt on the false→true transition (the latest publish). The
  // daily manager sweep uses it as the retro-spam cutoff, so it must reflect
  // when the roadmap actually went live — not a no-op re-save while already
  // published (which would shift the cutoff and re-suppress legit alerts).
  const data: typeof parsed.data & { publishedAt?: Date } = { ...parsed.data };
  if (parsed.data.published === true) {
    const current = await prisma.roadmap.findUnique({
      where: { brandId: communityId! },
      select: { published: true },
    });
    if (!current?.published) data.publishedAt = new Date();
  }

  const roadmap = await prisma.roadmap.update({
    where: { brandId: communityId! },
    data,
  });
  return NextResponse.json({ roadmap });
}
