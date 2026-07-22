/**
 * GET  /api/org/tracker-phases — list the acting org's progress-tracker phases
 * POST /api/org/tracker-phases — create one (label)
 *
 * Org-shared surface (BOTH brand and community workspaces). The org is ALWAYS
 * session-resolved via requireOrgSession() (owner OR manager); a client can
 * never supply an orgId, so a team of org A can never read or write org B's
 * phases. Clones the /api/org/member-statuses collection contract — phases have
 * a label only (no color).
 *
 * Rules (shared with the [id] PATCH via lib/org/tracker.ts):
 *  - label: trimmed, 1–40 chars; duplicates per org rejected CASE-INSENSITIVELY
 *    (409). The DB @@unique([orgId, label]) additionally catches exact-case
 *    races (mapped to 409).
 *  - at most 20 phases per org (400 once at the cap).
 *  - sortOrder = insertion order (max existing + 1); the list returns
 *    sortOrder asc.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  MAX_TRACKER_PHASES,
  isDuplicateLabel,
  parseOrgKindParam,
  parsePhaseLabel,
  type TrackerPhasePayload,
} from "@/lib/org/tracker";

export async function GET(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

  const phases: TrackerPhasePayload[] = await prisma.trackerPhase.findMany({
    where: { orgId: org.brandId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, label: true, sortOrder: true },
  });

  return NextResponse.json({ phases });
}

export async function POST(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

  const body = (await req.json().catch(() => null)) as {
    label?: unknown;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const labelResult = parsePhaseLabel(body.label);
  if (labelResult.error !== null) {
    return NextResponse.json({ error: labelResult.error }, { status: 400 });
  }

  // One read powers BOTH the cap check and the case-insensitive duplicate
  // check, plus the insertion-order sortOrder.
  const existing = await prisma.trackerPhase.findMany({
    where: { orgId: org.brandId },
    select: { label: true, sortOrder: true },
  });

  if (existing.length >= MAX_TRACKER_PHASES) {
    return NextResponse.json(
      { error: `You can have at most ${MAX_TRACKER_PHASES} phases` },
      { status: 400 },
    );
  }
  if (
    isDuplicateLabel(
      labelResult.label,
      existing.map((p) => p.label),
    )
  ) {
    return NextResponse.json(
      { error: "A phase with that name already exists" },
      { status: 409 },
    );
  }

  const sortOrder = existing.reduce((m, p) => Math.max(m, p.sortOrder), -1) + 1;

  try {
    const created = await prisma.trackerPhase.create({
      data: {
        orgId: org.brandId,
        label: labelResult.label,
        sortOrder,
      },
      select: { id: true, label: true, sortOrder: true },
    });
    return NextResponse.json({ phase: created }, { status: 201 });
  } catch (err) {
    // Concurrent create racing the read above: the DB unique constraint is the
    // backstop for exact-case duplicates.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "A phase with that name already exists" },
        { status: 409 },
      );
    }
    throw err;
  }
}
