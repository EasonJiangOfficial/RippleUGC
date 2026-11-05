/**
 * PATCH /api/posts/[id]/irrelevant — the OWNING CREATOR marks one of their
 * own videos irrelevant, or undoes their own mark.
 *
 * Body (zod): { irrelevant: boolean }
 *
 * The creator twin of POST/DELETE /api/brand/posts/[id]/irrelevant — same
 * column (PlatformPost.markedIrrelevantAt), same group propagation (the flag
 * lands on EVERY linked PlatformPost in the post's cross-platform
 * UnifiedVideo group, flag != unmatch), same idempotency (re-marking an
 * already-marked group is a no-op that preserves the original stamp). The
 * locked, race-safe membership re-resolution lives in ../_group-lock.ts,
 * scoped to the CREATOR'S OWN posts (the brand helper scopes to a campaign).
 *
 * Actor stamping + MONEY SAFETY (the asymmetry that matters):
 *  - Setting writes markedIrrelevantBy: "CREATOR".
 *  - Clearing is allowed ONLY when the current mark is the creator's own
 *    (markedIrrelevantBy === "CREATOR"). A BRAND mark — or a legacy mark
 *    (null / an old brand-side userId) — returns 403: a creator must never
 *    be able to un-disown a video the brand disowned (that would silently
 *    put money back into payouts the brand removed). The in-transaction
 *    sweep re-applies the same filter as defense in depth.
 *  - The brand may clear ANY mark, including a creator's (re-including a
 *    video is the brand's prerogative) — that stays on the brand route.
 *
 * Auth: requireSession + ownership (post.connectedAccount.userId must be the
 * acting user; 404 otherwise — never reveal whether a foreign id exists).
 * Mutations during a read-only impersonation session are blocked in
 * middleware like every other non-GET.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  IRRELEVANT_BY_BRAND,
  IRRELEVANT_BY_CREATOR,
  markedIrrelevantActor,
} from "@/lib/marked-irrelevant";
import {
  isBrandLockedOverride,
  BRAND_LOCKED_OVERRIDE_MESSAGE,
} from "@/lib/override-source";
import { updateCreatorGroupUnderLock } from "../../_group-lock";
import { groupBusyResponse } from "@/app/api/brand/posts/_group-lock";

const schema = z.object({
  irrelevant: z.boolean(),
});

/**
 * Thrown inside the mark-irrelevant transaction to surface a 403 when the
 * UNDER-LOCK re-check finds a brand-locked override (money-safety, override
 * attribution round 4 — closes the TOCTOU the pre-read guard alone can't).
 */
class BrandLockedError extends Error {}

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: postId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide irrelevant: true or false" },
      { status: 400 },
    );
  }

  const post = await prisma.platformPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      markedIrrelevantAt: true,
      markedIrrelevantBy: true,
      // For the SET-direction brand-lock guard (a mark zeroes the group's pay).
      manualEarningsOverride: true,
      overrideSource: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
      connectedAccount: { select: { userId: true } },
    },
  });
  if (!post || post.connectedAccount.userId !== userId) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  if (parsed.data.irrelevant) {
    // BRAND-LOCK guard (SET direction only): marking a video irrelevant zeroes
    // its WHOLE group's pay (the pay engine drops a group when ANY member is
    // irrelevant), so a creator must not mark-irrelevant a video whose group
    // carries a BRAND-set override — that would erase the brand's payout
    // decision, exactly like excluding a non-locked sibling. Check EVERY group
    // member (one extra query when grouped), or this post alone when ungrouped.
    // Fail closed; STORED sources only. Un-marking (irrelevant:false) is the
    // creator's own undo, gated separately below — not a pay-erasing action.
    const groupId = post.unifiedVideoLink?.unifiedVideoId ?? null;
    const lockRows = groupId
      ? (
          await prisma.unifiedVideoLink.findMany({
            where: { unifiedVideoId: groupId },
            select: {
              platformPost: {
                select: { manualEarningsOverride: true, overrideSource: true },
              },
            },
          })
        ).map((m) => m.platformPost)
      : [
          {
            manualEarningsOverride: post.manualEarningsOverride,
            overrideSource: post.overrideSource,
          },
        ];
    if (lockRows.some((r) => isBrandLockedOverride(r))) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }

    // Only stamp rows that are still relevant — an already-marked row keeps
    // its ORIGINAL markedIrrelevantAt/By (idempotent re-mark; in particular a
    // creator can never overwrite a BRAND stamp with their own). Membership
    // is re-resolved UNDER LOCKS (see ../_group-lock.ts) so a link committed
    // after this pre-read still gets flagged.
    let result: { count: number };
    try {
      result = await updateCreatorGroupUnderLock(
        postId,
        userId!,
        async (tx, memberIds) => {
          // F4 TOCTOU (money-safety): the brand-lock guard above reads BEFORE
          // the row/group locks, so a creator firing repeated mark requests can
          // statistically straddle a concurrent brand override write and slip a
          // group-zeroing mark through. Re-check the members' STORED override
          // source UNDER the same locks the helper already holds, and fail
          // closed if any is brand-locked — this is the authoritative gate; the
          // pre-read is only a fast path.
          const lockRows = await tx.platformPost.findMany({
            where: { id: { in: memberIds } },
            select: { manualEarningsOverride: true, overrideSource: true },
          });
          if (lockRows.some((r) => isBrandLockedOverride(r))) {
            throw new BrandLockedError();
          }
          return tx.platformPost.updateMany({
            where: { id: { in: memberIds }, markedIrrelevantAt: null },
            data: {
              markedIrrelevantAt: new Date(),
              markedIrrelevantBy: IRRELEVANT_BY_CREATOR,
            },
          });
        },
      );
    } catch (err) {
      if (err instanceof BrandLockedError) {
        return NextResponse.json(
          { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
          { status: 403 },
        );
      }
      const busy = groupBusyResponse(err);
      if (busy) return busy;
      throw err;
    }
    return NextResponse.json({
      success: true,
      markedIrrelevant: true,
      updatedRows: result.count,
    });
  }

  // Clearing: ONLY the creator's own marks. A brand mark (or a legacy mark —
  // null / an old brand-side userId) fails closed with a clear message.
  if (
    post.markedIrrelevantAt != null &&
    markedIrrelevantActor(post) === IRRELEVANT_BY_BRAND
  ) {
    return NextResponse.json(
      { error: "Your brand marked this video; ask them to undo it." },
      { status: 403 },
    );
  }

  // Clearing an already-clear group is a no-op (idempotent undo). The sweep
  // re-applies the CREATOR-mark filter under the locks — even if a brand mark
  // lands between the pre-check and the transaction, it is never cleared.
  let result: { count: number };
  try {
    result = await updateCreatorGroupUnderLock(
      postId,
      userId!,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: {
            id: { in: memberIds },
            markedIrrelevantBy: IRRELEVANT_BY_CREATOR,
          },
          data: { markedIrrelevantAt: null, markedIrrelevantBy: null },
        }),
    );
  } catch (err) {
    const busy = groupBusyResponse(err);
    if (busy) return busy;
    throw err;
  }

  return NextResponse.json({
    success: true,
    markedIrrelevant: false,
    updatedRows: result.count,
  });
}
