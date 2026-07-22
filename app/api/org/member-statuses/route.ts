/**
 * GET  /api/org/member-statuses — list the acting org's custom member statuses
 * POST /api/org/member-statuses — create one (label + color)
 *
 * Org-shared surface: works for BOTH brand and community workspaces. The org is
 * ALWAYS session-resolved via requireOrgSession() (owner OR manager — the same
 * gate as the campaign/settings PATCH surfaces, e.g. app/api/brand/campaign);
 * a client can never supply an orgId, so a team of org A can never read or
 * write org B's definitions.
 *
 * Rules (shared with the [id] PATCH via lib/org/member-statuses.ts):
 *  - label: trimmed, 1–40 chars; duplicates per org rejected CASE-INSENSITIVELY
 *    (409). The DB @@unique([orgId, label]) additionally catches exact-case
 *    races (mapped to 409).
 *  - color: exactly "#RRGGBB".
 *  - at most 20 definitions per org (400 once at the cap).
 *  - sortOrder = insertion order (max existing + 1); the list returns
 *    sortOrder asc.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  MAX_MEMBER_STATUS_DEFINITIONS,
  isDuplicateLabel,
  parseOrgKindParam,
  parseStatusColor,
  parseStatusLabel,
  type MemberStatusDefinitionPayload,
} from "@/lib/org/member-statuses";

export async function GET(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

  const statuses: MemberStatusDefinitionPayload[] =
    await prisma.memberStatusDefinition.findMany({
      where: { orgId: org.brandId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, label: true, color: true, sortOrder: true },
    });

  return NextResponse.json({ statuses });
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
    color?: unknown;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const labelResult = parseStatusLabel(body.label);
  if (labelResult.error !== null) {
    return NextResponse.json({ error: labelResult.error }, { status: 400 });
  }
  const colorResult = parseStatusColor(body.color);
  if (colorResult.error !== null) {
    return NextResponse.json({ error: colorResult.error }, { status: 400 });
  }

  // One read powers BOTH the cap check and the case-insensitive duplicate
  // check, plus the insertion-order sortOrder.
  const existing = await prisma.memberStatusDefinition.findMany({
    where: { orgId: org.brandId },
    select: { label: true, sortOrder: true },
  });

  if (existing.length >= MAX_MEMBER_STATUS_DEFINITIONS) {
    return NextResponse.json(
      {
        error: `You can have at most ${MAX_MEMBER_STATUS_DEFINITIONS} statuses`,
      },
      { status: 400 },
    );
  }
  if (
    isDuplicateLabel(
      labelResult.label,
      existing.map((s) => s.label),
    )
  ) {
    return NextResponse.json(
      { error: "A status with that name already exists" },
      { status: 409 },
    );
  }

  const sortOrder = existing.reduce((m, s) => Math.max(m, s.sortOrder), -1) + 1;

  try {
    const created = await prisma.memberStatusDefinition.create({
      data: {
        orgId: org.brandId,
        label: labelResult.label,
        color: colorResult.color,
        sortOrder,
      },
      select: { id: true, label: true, color: true, sortOrder: true },
    });
    return NextResponse.json({ status: created }, { status: 201 });
  } catch (err) {
    // Concurrent create racing the read above: the DB unique constraint is the
    // backstop for exact-case duplicates.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "A status with that name already exists" },
        { status: 409 },
      );
    }
    throw err;
  }
}
