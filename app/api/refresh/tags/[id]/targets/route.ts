/**
 * POST   /api/refresh/tags/[id]/targets — assign tag to a refresh target
 * DELETE /api/refresh/tags/[id]/targets — unassign tag from a refresh target
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { assignTagToTarget } from "@/lib/refresh/targets";
import { assignTagTargetSchema } from "@/lib/refresh/tag-schemas";
import { resolveTargetIdForPublicCreator } from "@/lib/refresh/tag-queries";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function resolveTargetId(
  input: { targetId?: string; publicCreatorId?: string },
): Promise<string | null> {
  if (input.targetId) return input.targetId;
  if (input.publicCreatorId) {
    return resolveTargetIdForPublicCreator(input.publicCreatorId);
  }
  return null;
}

async function postHandler(req: NextRequest, { params }: Params) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id: tagId } = await params;
  const tag = await prisma.refreshTag.findFirst({
    where: { id: tagId, userId: userId! },
    select: { id: true },
  });
  if (!tag) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = assignTagTargetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const targetId = await resolveTargetId(parsed.data);
  if (!targetId) {
    return NextResponse.json({ error: "Refresh target not found" }, { status: 404 });
  }

  const target = await prisma.refreshTarget.findUnique({
    where: { id: targetId },
    select: { id: true },
  });
  if (!target) {
    return NextResponse.json({ error: "Refresh target not found" }, { status: 404 });
  }

  await assignTagToTarget(tagId, targetId);
  return NextResponse.json({ ok: true }, { status: 201 });
}

export const POST = routeHandler("refresh/tags/[id]/targets POST", postHandler);

async function deleteHandler(req: NextRequest, { params }: Params) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id: tagId } = await params;
  const tag = await prisma.refreshTag.findFirst({
    where: { id: tagId, userId: userId! },
    select: { id: true },
  });
  if (!tag) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const parsed = assignTagTargetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const targetId = await resolveTargetId(parsed.data);
  if (!targetId) {
    return NextResponse.json({ error: "Refresh target not found" }, { status: 404 });
  }

  await prisma.refreshTagOnTarget.deleteMany({
    where: { tagId, targetId },
  });

  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("refresh/tags/[id]/targets DELETE", deleteHandler);
