/**
 * PUT /api/community/roadmap/weeks  (leader only)
 *   body: { weekNumber, title }  — set (or clear, title=null) a week's label.
 *
 * Weeks are the roadmap's primary organizer; this only carries the optional
 * display title ("Week 2 · First posts"). A missing row renders "Week N".
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { setRoadmapWeekTitle } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({
  weekNumber: z.number().int().min(1).max(1040),
  title: z.string().max(120).nullable(),
});

async function putHandler(req: NextRequest) {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  await setRoadmapWeekTitle(orgId!, parsed.data.weekNumber, parsed.data.title);
  return NextResponse.json({ ok: true });
}

export const PUT = withJsonErrorBoundary("community/roadmap/weeks PUT", putHandler);
