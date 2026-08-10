/**
 * GET  /api/org/members/[creatorId]/progress-log?orgKind=brand|community&limit=&before=
 *   List one member's progress-log entries within the acting org, newest
 *   first (entryDate desc, createdAt desc). Leader/manager surface.
 * POST /api/org/members/[creatorId]/progress-log?orgKind=brand|community
 *   Leader/manager posts a note. Body { body: string, entryDate?: string }.
 *   ALWAYS creates (never upserts — see lib/org/progress-log.ts's §1 design
 *   note): a leader editing their own note deletes + reposts (no PATCH here
 *   by design — mirrors member-statuses' [id] PATCH+DELETE-only surface).
 *
 * Tenancy (no IDOR):
 *  - the org is ALWAYS session-resolved (requireOrgSession, owner OR manager);
 *  - the (org, creatorId) BrandMembership row must exist → else 404, before
 *    any read/write;
 *  - authorUserId is stamped as the REAL signed-in person (org.userId), never
 *    org.brandId — a MANAGER seat's userId differs from the org's owner id.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  parseOrgKindParam,
  parseLogBody,
  parseEntryDate,
  toEntryPayload,
} from "@/lib/org/progress-log";

/** Default page size for the leader timeline read. */
const DEFAULT_LIMIT = 50;

export async function GET(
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

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: org.brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  const limitParam = req.nextUrl.searchParams.get("limit");
  const limit =
    limitParam && Number.isFinite(Number(limitParam)) && Number(limitParam) > 0
      ? Math.min(Number(limitParam), 200)
      : DEFAULT_LIMIT;
  const before = req.nextUrl.searchParams.get("before");

  const rows = await prisma.progressLogEntry.findMany({
    where: { brandId: org.brandId, creatorId },
    orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
    take: limit,
    ...(before ? { cursor: { id: before }, skip: 1 } : {}),
    include: { author: { select: { name: true } } },
  });

  const entries = rows.map((r) =>
    toEntryPayload(r, r.author?.name ?? null, org.userId),
  );
  return NextResponse.json({ entries });
}

export async function POST(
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

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: org.brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  const raw = (await req.json().catch(() => null)) as {
    body?: unknown;
    entryDate?: unknown;
  } | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const bodyResult = parseLogBody(raw.body);
  if (bodyResult.error !== null) {
    return NextResponse.json({ error: bodyResult.error }, { status: 400 });
  }
  const dateResult = parseEntryDate(raw.entryDate);
  if (dateResult.error !== null) {
    return NextResponse.json({ error: dateResult.error }, { status: 400 });
  }

  // ALWAYS creates — never an upsert-by-day (§1 of the spec). The real
  // signed-in person's id, NOT org.brandId, is the author.
  //
  // PRIVATE, explicitly — NOT the column's SHARED default. Owner, 2026-08-10:
  // "notes on brand or community side should not be visible to the creator."
  // This composer is that brand/community side, so it now writes the same
  // staff-only visibility Discord's `/note` does, and the timeline badges the
  // result "Private" like any other leader note. The creator-facing read
  // (CREATOR_VISIBLE_ENTRY_SCOPE) excludes leader entries on authorRole too,
  // so this is the intent-declaring half of the fix, not the only guard.
  const created = await prisma.progressLogEntry.create({
    data: {
      brandId: org.brandId,
      creatorId,
      authorRole: "LEADER",
      authorUserId: org.userId,
      entryDate: dateResult.entryDate,
      body: bodyResult.body,
      visibility: "PRIVATE",
    },
    include: { author: { select: { name: true } } },
  });

  const entry = toEntryPayload(created, created.author?.name ?? null, org.userId);
  return NextResponse.json({ entry }, { status: 201 });
}
