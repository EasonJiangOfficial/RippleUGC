/**
 * PATCH /api/org/members/[creatorId]/tracker — set (or clear) a member's
 * progress-tracker fields from the tracker table. Body is a PARTIAL of
 * { light, startDate, milestone, notes, phaseId }; only present keys are
 * written, and each may be null to clear.
 *
 * Tenancy (no IDOR):
 *  - the org is ALWAYS session-resolved (requireOrgSession, owner OR manager);
 *  - the (org, creatorId) BrandMembership row must exist → else 404;
 *  - a non-null phaseId must belong to the SAME org → else 404 (a foreign org's
 *    phase id is indistinguishable from a nonexistent one), asserted BEFORE the
 *    write.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  TRACKER_MEMBERSHIP_SELECT,
  parseOrgKindParam,
  parseTrackerLight,
  parseTrackerMilestone,
  parseTrackerNotes,
  parseTrackerStartDate,
  trackerFieldsFromRow,
  type TrackerRowFields,
} from "@/lib/org/tracker";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;
  const { creatorId } = await params;

  const body = (await req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  // Build the partial write, validating each PRESENT field. `phaseSet` records
  // whether a non-null phaseId needs the cross-org ownership check below.
  const data: Prisma.BrandMembershipUncheckedUpdateInput = {};
  let phaseIdToCheck: string | null = null;

  if (body.light !== undefined) {
    const r = parseTrackerLight(body.light);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.trackerLight = r.light;
  }
  if (body.startDate !== undefined) {
    const r = parseTrackerStartDate(body.startDate);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.trackerStartDate = r.startDate;
  }
  if (body.milestone !== undefined) {
    const r = parseTrackerMilestone(body.milestone);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.trackerMilestone = r.milestone;
  }
  if (body.notes !== undefined) {
    const r = parseTrackerNotes(body.notes);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.trackerNotes = r.notes;
  }
  if (body.phaseId !== undefined) {
    const phaseId = body.phaseId;
    if (phaseId !== null && typeof phaseId !== "string") {
      return NextResponse.json(
        { error: "phaseId must be a string or null" },
        { status: 400 },
      );
    }
    data.trackerPhaseId = phaseId;
    if (phaseId !== null) phaseIdToCheck = phaseId;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  // The membership row is looked up by the SESSION org + the path creatorId —
  // a leader of org A can never touch org B's members.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: org.brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  // A non-null phaseId must be one of the SESSION org's own phases (cross-org
  // phaseId → 404, before any write).
  if (phaseIdToCheck !== null) {
    const phase = await prisma.trackerPhase.findFirst({
      where: { id: phaseIdToCheck, orgId: org.brandId },
      select: { id: true },
    });
    if (!phase) {
      return NextResponse.json({ error: "Phase not found" }, { status: 404 });
    }
  }

  const updated = await prisma.brandMembership.update({
    where: { id: membership.id },
    data,
    select: TRACKER_MEMBERSHIP_SELECT,
  });

  return NextResponse.json({
    tracker: trackerFieldsFromRow(updated as TrackerRowFields),
  });
}
