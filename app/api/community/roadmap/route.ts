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

  // Stamp publishedAt ATOMICALLY on the false→true transition only. The
  // `published: false` guard means a no-op re-save while already published can't
  // match → the cutoff never shifts (which would wrongly re-suppress legit
  // manager alerts), and there's no read-then-write lost-update race. The daily
  // manager sweep uses publishedAt as the retro-spam cutoff.
  if (parsed.data.published === true) {
    await prisma.roadmap.updateMany({
      where: { brandId: communityId!, published: false },
      data: { publishedAt: new Date() },
    });
  }

  const roadmap = await prisma.roadmap.update({
    where: { brandId: communityId! },
    data: parsed.data,
  });
  return NextResponse.json({ roadmap });
}
