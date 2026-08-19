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
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { setRoadmapWeekTitle } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({
  weekNumber: z.number().int().min(1).max(1040),
  title: z.string().max(120).nullable(),
});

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
