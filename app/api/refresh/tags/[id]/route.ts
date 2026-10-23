/**
 * PATCH  /api/refresh/tags/[id] — rename or recolor a tag
 * DELETE /api/refresh/tags/[id] — delete a tag (cascades assignments)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { updateTagSchema } from "@/lib/refresh/tag-schemas";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function patchHandler(req: NextRequest, { params }: Params) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;
  const tag = await prisma.refreshTag.findFirst({
    where: { id, userId: userId! },
    select: { id: true, name: true },
  });
  if (!tag) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = updateTagSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  if (parsed.data.name && parsed.data.name !== tag.name) {
    const conflict = await prisma.refreshTag.findUnique({
      where: { userId_name: { userId: userId!, name: parsed.data.name } },
      select: { id: true },
    });
    if (conflict) {
      return NextResponse.json({ error: "A tag with this name already exists" }, { status: 409 });
    }
  }

  const updated = await prisma.refreshTag.update({
    where: { id },
    data: {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
    },
    select: { id: true, name: true, color: true, sortOrder: true },
  });

  return NextResponse.json({ tag: updated });
}

export const PATCH = routeHandler("refresh/tags/[id] PATCH", patchHandler);

async function deleteHandler(_req: NextRequest, { params }: Params) {
  // Admin-only — the user-side tag UI was removed; see tags/route.ts (FIX 5).
  const { error: adminError } = await requireAdmin("page:refresh-tags");
  if (adminError) return adminError;

  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;
  const tag = await prisma.refreshTag.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!tag) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  await prisma.refreshTag.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("refresh/tags/[id] DELETE", deleteHandler);
