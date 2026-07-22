/**
 * PATCH /api/org/members/[creatorId]/status — assign (or clear) a member's
 * status on the roster card. Body: { statusId: string | null }.
 *
 * Tenancy (no IDOR):
 *  - the org is ALWAYS session-resolved (requireOrgSession, owner OR manager);
 *  - the (org, creatorId) BrandMembership row must exist → else 404;
 *  - a non-null statusId must belong to the SAME org → else 404 (a foreign
 *    org's status id is indistinguishable from a nonexistent one).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/member-statuses";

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

  const body = (await req.json().catch(() => null)) as {
    statusId?: unknown;
  } | null;
  if (!body || typeof body !== "object" || !("statusId" in body)) {
    return NextResponse.json({ error: "statusId is required" }, { status: 400 });
  }
  const { statusId } = body;
  if (statusId !== null && typeof statusId !== "string") {
    return NextResponse.json(
      { error: "statusId must be a string or null" },
      { status: 400 },
    );
  }

  // The membership row is looked up by the SESSION org + the path creatorId —
  // a leader of org A can never touch org B's members.
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: org.brandId, creatorId },
    },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  if (statusId === null) {
    await prisma.brandMembership.update({
      where: { id: membership.id },
      data: { statusId: null },
    });
    return NextResponse.json({ status: null });
  }

  // The status must be one of the SESSION org's own definitions (cross-org
  // statusId → 404, before any write).
  const definition = await prisma.memberStatusDefinition.findFirst({
    where: { id: statusId, orgId: org.brandId },
    select: { id: true, label: true, color: true },
  });
  if (!definition) {
    return NextResponse.json({ error: "Status not found" }, { status: 404 });
  }

  await prisma.brandMembership.update({
    where: { id: membership.id },
    data: { statusId: definition.id },
  });
  return NextResponse.json({ status: definition });
}
