/**
 * PATCH  /api/org/member-statuses/[id] — rename / recolor / reorder one status
 * DELETE /api/org/member-statuses/[id] — delete it (assignments auto-clear via
 *         the BrandMembership.statusId ON DELETE SET NULL FK — never blocks)
 *
 * Same session-resolved org gate as the collection route (requireOrgSession,
 * owner OR manager). Ownership is asserted BEFORE any write: the [id] must
 * belong to the acting org or the route 404s — a foreign org's status id is
 * indistinguishable from a nonexistent one (no IDOR oracle).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  isDuplicateLabel,
  parseOrgKindParam,
  parseStatusColor,
  parseStatusLabel,
} from "@/lib/org/member-statuses";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;
  const { id } = await params;

  const body = (await req.json().catch(() => null)) as {
    label?: unknown;
    color?: unknown;
    sortOrder?: unknown;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const data: { label?: string; color?: string; sortOrder?: number } = {};

  if (body.label !== undefined) {
    const labelResult = parseStatusLabel(body.label);
    if (labelResult.error !== null) {
      return NextResponse.json({ error: labelResult.error }, { status: 400 });
    }
    data.label = labelResult.label;
  }
  if (body.color !== undefined) {
    const colorResult = parseStatusColor(body.color);
    if (colorResult.error !== null) {
      return NextResponse.json({ error: colorResult.error }, { status: 400 });
    }
    data.color = colorResult.color;
  }
  if (body.sortOrder !== undefined) {
    if (
      typeof body.sortOrder !== "number" ||
      !Number.isInteger(body.sortOrder) ||
      body.sortOrder < 0
    ) {
      return NextResponse.json(
        { error: "sortOrder must be a non-negative integer" },
        { status: 400 },
      );
    }
    data.sortOrder = body.sortOrder;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  // Ownership FIRST — a cross-org (or unknown) id 404s before any other work.
  const existing = await prisma.memberStatusDefinition.findFirst({
    where: { id, orgId: org.brandId },
    select: { id: true, label: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Status not found" }, { status: 404 });
  }

  // Rename: case-insensitive duplicate check against the org's OTHER labels.
  if (data.label !== undefined) {
    const siblings = await prisma.memberStatusDefinition.findMany({
      where: { orgId: org.brandId, id: { not: id } },
      select: { label: true },
    });
    if (
      isDuplicateLabel(
        data.label,
        siblings.map((s) => s.label),
      )
    ) {
      return NextResponse.json(
        { error: "A status with that name already exists" },
        { status: 409 },
      );
    }
  }

  const updated = await prisma.memberStatusDefinition.update({
    where: { id },
    data,
    select: { id: true, label: true, color: true, sortOrder: true },
  });
  return NextResponse.json({ status: updated });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;
  const { id } = await params;

  const existing = await prisma.memberStatusDefinition.findFirst({
    where: { id, orgId: org.brandId },
    select: { id: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Status not found" }, { status: 404 });
  }

  // Assignments clear themselves: BrandMembership.statusId carries
  // ON DELETE SET NULL, so members with this status simply drop to "No status".
  await prisma.memberStatusDefinition.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
