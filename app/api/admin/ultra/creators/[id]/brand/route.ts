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
    select: { id: true, plan: true, role: true, brandId: true },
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

  // Whether the creator is actually moving orgs (including detach to null). A
  // no-op re-assign to the SAME org must NOT wipe the current org's legitimate
  // VA/editor links, so the cleanup only runs on a real change.
  const orgChanged = creator.brandId !== brandId;

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: creatorId },
      data: { brandId },
    });

    if (orgChanged) {
      // Collapse the double-scope intersection so a stale VA/editor from the
      // OLD org loses access. resolveVaCreatorIds (lib/va/auth.ts) and the
      // leader overview intersect VaAssignment with the creator's
      // BrandMembership; every VA write path (warmup, brand-decision) scopes
      // ONLY by that creatorId set with no current-org recheck. If the prior
      // BrandMembership(oldOrg, creator) + VaAssignment/EditorAssignment
      // survive a move, the old org's VA/editor keep READ + APPROVE/SCHEDULE
      // authority over a creator they no longer manage (a cross-org leak that
      // does NOT self-heal). Mirror lib/remove-creator.ts: delete the stale
      // links in the SAME tx as the brandId flip.
      await tx.brandMembership.deleteMany({
        where: { creatorId, ...(brandId ? { brandId: { not: brandId } } : {}) },
      });
      // VaAssignment.creatorUserId is @unique — a surviving stale row also
      // BLOCKS the new org from assigning a fresh VA. EditorAssignment is
      // per-(editor,creator). Clear both so the move fully resets staffing.
      await tx.vaAssignment.deleteMany({ where: { creatorUserId: creatorId } });
      await tx.editorAssignment.deleteMany({
        where: { creatorUserId: creatorId },
      });
    }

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
