/**
 * GET   /api/org/editor-applications?orgKind=brand|community — the applicant
 *       inbox: editors who have asked to join this org and are still waiting.
 * PATCH /api/org/editor-applications?orgKind=… — accept or decline one.
 *
 * Org-shared surface (BOTH workspaces), same contract as the sibling
 * /api/org/* collections: the org is ALWAYS session-resolved via
 * requireOrgSession(), so a client can never name the org whose applicants it
 * reads or decides.
 *
 * ⚠️ ACCEPTING MINTS A STAFF SEAT, so this route carries the SAME second gate
 * the invite-link routes carry: requireTeamInviteManager, which RE-READS the
 * caller's true `BrandTeamMember.role` from the database. requireOrgSession
 * already admits only OWNER/MANAGER, so this is deliberately an INDEPENDENT
 * assertion rather than a restatement of whatever the session resolver decided
 * — the same posture lib/brand-auth.ts states for `hasOrgAuthority`. The READ
 * sits behind it too: an applicant list is the names, emails and pitches of
 * people who have not been hired.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgSession } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/member-statuses";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  decideApplication,
  listPendingApplications,
} from "@/lib/editor/org-applications";

const decideSchema = z.object({
  id: z.string().min(1).max(64),
  decision: z.enum(["ACCEPT", "DECLINE"]),
});

/** Resolve the acting org and assert the caller may manage its staff seats. */
async function requireOrgStaffManager(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(req.nextUrl.searchParams.getAll("orgKind"));
  if (orgKindResult.error !== null) {
    return { error: NextResponse.json({ error: orgKindResult.error }, { status: 400 }) };
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return { error: org.error };

  const denied = await requireTeamInviteManager(org.brandId, org.userId);
  if (denied) return { error: denied };

  return { brandId: org.brandId, userId: org.userId, error: null as null };
}

async function getHandler(req: NextRequest) {
  const gate = await requireOrgStaffManager(req);
  if (gate.error) return gate.error;

  return NextResponse.json({
    applications: await listPendingApplications(gate.brandId),
  });
}

async function patchHandler(req: NextRequest) {
  const gate = await requireOrgStaffManager(req);
  if (gate.error) return gate.error;

  const parsed = decideSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const result = await decideApplication({
    brandId: gate.brandId,
    applicationId: parsed.data.id,
    decidedByUserId: gate.userId,
    accept: parsed.data.decision === "ACCEPT",
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({ ok: true, status: result.status });
}

export const GET = withJsonErrorBoundary("org/editor-applications GET", getHandler);
export const PATCH = withJsonErrorBoundary("org/editor-applications PATCH", patchHandler);
