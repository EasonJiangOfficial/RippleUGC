/**
 * PATCH /api/admin/ultra/creators/[id]/brand — assign creator to brand org.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { cleanupCreatorPoolTasks } from "@/lib/editor/pool-org-cleanup";
import { transferOrCancelVaWarmup } from "@/lib/va/warmup-transfer";
import { withOpportunityTxRetry } from "@/lib/community/opportunities/lock-order";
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

  const forcedDeclineBatches = await withOpportunityTxRetry(() =>
    prisma.$transaction(
    async (
      tx,
    ): Promise<Array<{ communityId: string; declines: ForcedDeclineDescriptor[] }>> => {
    const batches: Array<{ communityId: string; declines: ForcedDeclineDescriptor[] }> = [];

    if (orgChanged) {
      // (J7) DELETE-FIRST, then APPLICANT-SCOPED force-decline — the proven
      // race-free ordering of lib/remove-creator.ts, generalized to the
      // multi-community reassign.
      //
      // A brand reassign detaches the creator from EVERY community (the new
      // brandId is a BRAND org, validated above — never a community), so every
      // ACCEPTED community-opportunity application they still hold must be
      // declined: an undeclined ACCEPTED row pins a slot as a tombstone
      // (countAcceptedApplications' live-membership JOIN no longer sees the
      // removed member, so a leader can accept a replacement) AND resurrects on
      // rejoin — join-campaign re-creates the BrandMembership, the never-declined
      // ACCEPTED row re-satisfies the JOIN, and the slot silently over-subscribes
      // (#3).
      //
      // WHY delete-first — supersedes J5-1's decline-then-delete AND J6's
      // lock-all-first-then-decline, both of which left a READ COMMITTED residual.
      // The reassign tx runs at READ COMMITTED (no isolationLevel). J6 resolved the
      // departing-membership set with a PRE-LOCK findMany SNAPSHOT and only
      // locked/scanned THAT set, but the membership deleteMany evaluated a LATER
      // snapshot. A community BrandMembership CREATED in-window by a concurrent
      // join-campaign upsert (its FK FOR KEY SHARE on User(creator) is compatible
      // with this tx's FOR NO KEY UPDATE, so it is NOT serialized behind the
      // reassign) landed in the DELETE set but NOT the locked/scanned set, so its
      // in-window ACCEPTED app was reaped WITHOUT being declined → stale ACCEPTED →
      // #3 over-subscription on rejoin. Delete-first closes it:
      //
      //   A. deleteMany the departing memberships FIRST. Its per-row EXCLUSIVE
      //      locks are the SERIALIZATION POINT vs a concurrent leader ACCEPT (which
      //      locks the applicant BrandMembership FOR UPDATE, J2-1): the accept
      //      either (a) commits BEFORE this delete → its ACCEPTED app is caught by
      //      step B's post-delete scan, or (b) blocks on the delete's lock, then
      //      re-reads 0 membership rows → 409 applicant_not_member. Either way no
      //      stale ACCEPTED survives. The deleteMany reads the CURRENT snapshot, so
      //      it ALSO removes any in-window-created membership.
      //   B. AFTER the delete, scan APPLICANT-SCOPED — keyed on applicantId =
      //      creatorId, NOT a pre-computed community set — for every community
      //      opportunity application the creator still holds open. Because this runs
      //      AFTER the delete, it catches every app accepted before the delete,
      //      INCLUDING one on an in-window-created membership the old pre-scan set
      //      never saw. A join that lands AFTER the delete creates a fresh
      //      membership consistently (brandId is already the new brand) → out of
      //      this reassign's scope, correctly.
      //   C. force-decline each affected community via the SHARED
      //      forceDeclineMemberApplications helper (opportunity FOR UPDATE → re-read
      //      → decline), in sorted community order for a deadlock-free lock graph.
      //
      // LOCK ORDER: membership (deleteMany, step A) is taken BEFORE opportunity
      // (helper, step C) — the canonical membership→opportunity order. No community
      // FOR SHARE is taken (this teardown declines UNCONDITIONALLY, not gated on
      // opportunitiesEnabled, so it never observes that flag), so no
      // membership↔community inversion is possible. The whole tx is
      // withOpportunityTxRetry-wrapped so a transient 40001/40P01 vs a concurrent
      // accept RETRIES instead of 500ing.

      // (A) Delete EVERY departing membership FIRST — the serialization point.
      // Unfiltered by orgType so it also removes the old plain-BRAND membership;
      // the new brandId is always a BRAND org, so this ALWAYS detaches every
      // community membership. This ALSO collapses the double-scope VA/editor
      // intersection so a stale VA/editor from the OLD org loses access
      // (resolveVaCreatorIds / the leader overview intersect VaAssignment with the
      // creator's BrandMembership; every VA write path scopes ONLY by that
      // creatorId set with no current-org recheck) — mirror lib/remove-creator.ts:
      // drop the stale membership rows in the SAME tx as the brandId flip.
      await tx.brandMembership.deleteMany({
        where: { creatorId, ...(brandId ? { brandId: { not: brandId } } : {}) },
      });

      // (B) Post-delete APPLICANT-SCOPED scan. CommunityOpportunityApplication
      // rows exist ONLY for community opportunities, so no orgType filter is
      // needed — every open app the creator still holds is a departing-community
      // app that must be declined.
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

      // (C) Force-decline each affected community's open apps via the SHARED
      // helper (opportunity FOR UPDATE → re-read → decline).
      for (const communityId of affectedCommunityIds) {
        const declines = await forceDeclineMemberApplications(tx, {
          communityId,
          applicantId: creatorId,
          decidedByUserId: null,
        });
        if (declines.length) batches.push({ communityId, declines });
      }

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

    // Flip the creator's primary brand assignment. Placed AFTER the departing
    // membership deleteMany so this reassign acquires the User(creator) lock
    // (user.update → FOR NO KEY UPDATE) AFTER the BrandMembership locks — the SAME
    // acquisition order as lib/user-delete.ts (which locks the membership FOR
    // UPDATE at step 2b before its step-3 user.delete takes User(creator)
    // exclusive). Aligning the two admin paths on {membership → User(creator)}
    // removes the lock-order inversion that could otherwise deadlock a concurrent
    // reassign + account-delete of the SAME creator. (user-delete.ts is left
    // untouched this round.)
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

    return batches;
    },
    ),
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
