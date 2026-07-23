/**
 * DELETE /api/org/members/[creatorId]/progress-log/[entryId]?orgKind=brand|community
 *
 * Leader/manager MODERATION delete of ANY entry in their org — member-
 * authored included. There is deliberately NO leader-facing PATCH: a leader
 * edits their own note by deleting and reposting (keeps this route surface
 * as small as member-statuses' [id] PATCH+DELETE pair, avoids two edit paths
 * with different trust rules on one route). Mirrors the trust level
 * requireOrgSession already grants leaders/managers over tracker fields.
 *
 * Tenancy (no IDOR): the entry lookup is ALWAYS (session org, path entryId)
 * → 404 when the entry isn't in THIS org (a cross-org id is indistinguishable
 * from nonexistent — same rule the status/tracker routes already use). No
 * idempotent-200 special case: a double-delete is a plain 404 (no optimistic-
 * retry UI path calls for it here, unlike RemoveCreatorDialog).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/progress-log";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; entryId: string }> },
) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;
  const { entryId } = await params;

  // Cross-org id → indistinguishable from nonexistent (404), before any
  // write — the SAME rule the status/tracker DELETE-adjacent routes use.
  const entry = await prisma.progressLogEntry.findFirst({
    where: { id: entryId, brandId: org.brandId },
    select: { id: true },
  });
  if (!entry) {
    return NextResponse.json({ error: "Entry not found" }, { status: 404 });
  }

  await prisma.progressLogEntry.delete({ where: { id: entry.id } });
  return NextResponse.json({ ok: true });
}
