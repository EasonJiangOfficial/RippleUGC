/**
 * PATCH /api/admin/ultra/creators/[id]/brand — assign creator to brand org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { cleanupCreatorPoolTasks } from "@/lib/editor/pool-org-cleanup";
import { transferOrCancelVaWarmup } from "@/lib/va/warmup-transfer";
import {
  lockCommunityRow,
  lockMembershipRow,
} from "@/lib/community/opportunities/lock-order";
import {
  forceDeclineMemberApplications,
  type ForcedDeclineDescriptor,
} from "@/lib/community/opportunities/forced-decline";
import { notifyApplicationDecision } from "@/lib/community/opportunities/notifications";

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

  const forcedDeclineBatches = await prisma.$transaction(
    async (
      tx,
    ): Promise<Array<{ communityId: string; declines: ForcedDeclineDescriptor[] }>> => {
    const batches: Array<{ communityId: string; declines: ForcedDeclineDescriptor[] }> = [];

    await tx.user.update({
      where: { id: creatorId },
      data: { brandId },
    });

    if (orgChanged) {
      // (J5-1) Community Opportunities forced-decline BEFORE the membership
      // deleteMany below wipes the creator's community BrandMemberships. A brand
      // reassign detaches the creator from EVERY community (the new brandId is a
      // BRAND org, validated above — never a community), so any ACCEPTED community
      // opportunity application they still hold would otherwise linger: it pins a
      // slot as a tombstone (countAcceptedApplications' live-membership JOIN no
      // longer sees the removed member, so a leader can accept a replacement) AND
      // resurrects on rejoin — join-campaign re-creates the BrandMembership, the
      // never-declined ACCEPTED row re-satisfies the JOIN, and the slot silently
      // over-subscribes. Mirror lib/user-delete.ts / lib/remove-creator.ts: route
      // through the SHARED forceDeclineMemberApplications under THE ONE LOCK ORDER
      // — community User FOR SHARE → applicant BrandMembership FOR UPDATE →
      // opportunity FOR UPDATE → decline — scoped to the communities where the
      // creator has open apps, in sorted id order for a deadlock-free lock graph.
      // The BrandMembership rows locked here are the same ones the deleteMany
      // removes next (same tx holds the lock — no conflict).
      const openApps = await tx.communityOpportunityApplication.findMany({
        where: {
          applicantId: creatorId,
          status: { in: ["PENDING", "ACCEPTED"] },
        },
        select: { communityId: true },
        distinct: ["communityId"],
      });
      const affectedCommunityIds = Array.from(
        new Set(openApps.map((a) => a.communityId)),
      ).sort();
      for (const communityId of affectedCommunityIds) {
        await lockCommunityRow(tx, communityId);
        await lockMembershipRow(tx, communityId, creatorId);
        const declines = await forceDeclineMemberApplications(tx, {
          communityId,
          applicantId: creatorId,
          decidedByUserId: null,
        });
        if (declines.length) batches.push({ communityId, declines });
      }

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

    return batches;
    },
  );

  // (J5-1) Post-commit: tell the reassigned creator — who SURVIVES, unlike the
  // account-deletion path (lib/user-delete.ts discards descriptors) — that their
  // community applications were force-declined. Mirrors lib/remove-creator.ts:
  // best-effort (notifyApplicationDecision swallows its own errors), only after
  // the tx commits, and only for rows that actually transitioned.
  for (const { communityId, declines } of forcedDeclineBatches) {
    for (const fd of declines) {
      await notifyApplicationDecision({
        applicantId: creatorId,
        communityId,
        opportunityTitle: fd.opportunityTitle,
        status: "DECLINED",
        appId: fd.appId,
        decisionVersion: fd.newDecisionVersion,
      });
    }
  }

  return NextResponse.json({ ok: true, brandId });
}
