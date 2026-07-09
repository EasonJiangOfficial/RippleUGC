/**
 * PATCH /api/admin/ultra/creators/[id]/brand — assign creator to brand org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { cleanupCreatorPoolTasks } from "@/lib/editor/pool-org-cleanup";
import { transferOrCancelVaWarmup } from "@/lib/va/warmup-transfer";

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

      // Only when LEAVING a real old org (a move or a detach — NOT a null→org
      // first assignment) is there stranded work to tear down. Deleting the
      // assignment rows above is not enough: the per-post artifacts denormalize
      // the org id at mint and don't self-heal.
      if (creator.brandId) {
        // (S1 a/b) Void/delete the creator's OPEN pool tasks under every org
        // EXCEPT the new one. EditTask.brandId is denormalized at mint and is
        // NOT cleared by the campaign unlink below, so without this an old-org
        // editor keeps LISTING the moved creator's script AND can still
        // Uber-ACCEPT it (a claim stamps the post EDITING under an old-org
        // editor). `{ not: brandId }` = every org but the new one; on a detach
        // (brandId=null) that is `{ not: null }` = ALL org-linked tasks, matching
        // the "purge every membership" detach semantics above. The accept-side
        // re-verification is added separately in the editor round (lib/editor/
        // pool.ts) — this is the read/mint-side reconciliation + the pool-read
        // membership predicate in lib/editor/pool-queue.ts.
        await cleanupCreatorPoolTasks(tx, {
          creatorUserId: creatorId,
          brandId: { not: brandId },
        });

        // (S1 c) Unlink the creator's OLD-org campaigns — clear brandId, exactly
        // as lib/remove-creator.ts does (step 3). This drops them out of the old
        // brand's rollups and (with the account still attached) stops the org's
        // brand-scoped aggregates counting them.
        await tx.campaign.updateMany({
          where: { userId: creatorId, brandId: creator.brandId },
          data: { brandId: null },
        });

        // (A3) Cancel the old VA's pending warmup work for this creator — the
        // same shared teardown the va-assignments DELETE and remove-creator use.
        // The VaAssignment was already deleted above, so this runs in UNASSIGN
        // (cancel) mode: delete actionable per-post + today/future daily rows.
        await transferOrCancelVaWarmup(tx, { creatorUserId: creatorId });
      }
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
