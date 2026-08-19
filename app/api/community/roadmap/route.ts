/**
 * Community roadmap (leader only).
 *  - GET /api/community/roadmap   → the roadmap + ordered steps (auto-creates an
 *    empty roadmap on first access)
 *  - PUT /api/community/roadmap   → update title / published
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { getRoadmapForLeader, getOrCreateRoadmap } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET() {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;
  const { roadmap, steps } = await getRoadmapForLeader(orgId!);
  return NextResponse.json({ roadmap, steps });
}

const putSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    published: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function putHandler(req: NextRequest) {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;

  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Ensure the (single, brandId-unique) roadmap exists, then update it.
  await getOrCreateRoadmap(orgId!);

  // Stamp publishedAt ATOMICALLY on the false→true transition only. The
  // `published: false` guard means a no-op re-save while already published can't
  // match → the cutoff never shifts (which would wrongly re-suppress legit
  // manager alerts), and there's no read-then-write lost-update race. The daily
  // manager sweep uses publishedAt as the retro-spam cutoff.
  if (parsed.data.published === true) {
    await prisma.roadmap.updateMany({
      where: { brandId: orgId!, published: false },
      data: { publishedAt: new Date() },
    });
  }

  const roadmap = await prisma.roadmap.update({
    where: { brandId: orgId! },
    data: parsed.data,
  });
  return NextResponse.json({ roadmap });
}

export const PUT = withJsonErrorBoundary("community/roadmap PUT", putHandler);
