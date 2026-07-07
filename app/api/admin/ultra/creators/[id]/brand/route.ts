/**
 * PATCH /api/admin/ultra/creators/[id]/brand — assign creator to brand org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

const patchSchema = z.object({
  brandId: z.string().min(1).nullable(),
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin();
  if (error) return error;

  const { id: creatorId } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const creator = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { id: true, plan: true, role: true },
  });
  if (!creator || creator.plan !== "ULTRA" || creator.role !== "CREATOR") {
    return NextResponse.json({ error: "Ultra creator not found" }, { status: 404 });
  }

  const brandId = parsed.data.brandId;

  if (brandId) {
    const brand = await prisma.user.findFirst({
      where: { id: brandId, role: "BRAND", orgType: "BRAND" },
      select: { id: true },
    });
    if (!brand) {
      return NextResponse.json({ error: "Brand org not found" }, { status: 404 });
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: creatorId },
      data: { brandId },
    });

    if (brandId) {
      await tx.brandMembership.upsert({
        where: { brandId_creatorId: { brandId, creatorId } },
        create: { brandId, creatorId },
        update: {},
      });
    }
  });

  return NextResponse.json({ ok: true, brandId });
}
