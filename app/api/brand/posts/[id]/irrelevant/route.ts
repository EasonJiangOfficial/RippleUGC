/**
 * POST   /api/brand/posts/[id]/irrelevant — brand marks a video IRRELEVANT
 * DELETE /api/brand/posts/[id]/irrelevant — brand undoes the flag
 *
 * "Irrelevant" is the brand-side lens that disowns a post entirely: it stops
 * counting in payouts AND every brand statistic (top videos, top creators,
 * views/videos counts, dashboard hero, trends, platform donuts, cadence,
 * finances/pay cycles, CPM math). It is STRONGER than the sibling /match +
 * /exclude toggles, which only flip `excludeFromEarnings` (pay-only).
 *
 * Writes `PlatformPost.markedIrrelevantAt` (+ `markedIrrelevantBy: "BRAND"` —
 * the actor stamp; legacy rows may carry the old acting-userId stamp, treated
 * as BRAND everywhere); null = relevant. Like the siblings, the flag is
 * applied to EVERY linked PlatformPost in the post's cross-platform
 * UnifiedVideo group so the whole video is consistently in/out. The flag does
 * NOT unmatch the group — existing UnifiedVideo links are untouched (flag ≠
 * unmatch).
 *
 * Creator-side split (documented decision): the creator KEEPS the post in
 * their own video lists / dashboards, but it earns $0 there too — creator
 * earnings derive from the same posts the brand pays for, so money the brand
 * will never pay must not show on the creator's finances either. Creators can
 * mark/clear their OWN flags via PATCH /api/posts/[id]/irrelevant, but only
 * the brand may clear a BRAND mark — DELETE here clears ANY mark (including a
 * creator's: re-including a video is the brand's prerogative).
 *
 * Both verbs are IDEMPOTENT: re-POSTing an already-flagged group is a no-op
 * (the ORIGINAL markedIrrelevantAt/By are preserved — the audit trail keeps
 * who flagged it first); re-DELETEing an unflagged group is a no-op. No
 * rate limit — the siblings (/match, /exclude) carry none either.
 *
 * Auth: requireBrandSession (owner OR manager) + guardBrandPost (no IDOR — the
 * post must live on THIS brand's campaigns and the owning creator must
 * still be a BrandMembership member; otherwise 404). A COMMUNITY org is 403'd
 * (re-verified from the DB — the JWT orgType may be stale): communities have
 * no payout/statistics lens to scrub.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { IRRELEVANT_BY_BRAND } from "@/lib/marked-irrelevant";
import { guardBrandPost } from "../../_guard";
import { groupBusyResponse, updateGroupUnderLock } from "../../_group-lock";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

interface ResolvedBrandPost {
  ok: true;
  userId: string;
  groupPostIds: string[];
  campaignId: string;
  brandId: string;
}
interface ResolvedBrandPostError {
  ok: false;
  response: NextResponse;
}

/**
 * Shared POST/DELETE preamble: brand session → community 403 → post guard.
 * Returns the acting userId + the cross-platform group's post ids on success.
 */
async function resolveBrandPost(
  postId: string,
): Promise<ResolvedBrandPost | ResolvedBrandPostError> {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return { ok: false, response: error };

  // Brand-ONLY: a COMMUNITY org is also role=BRAND. Re-verify the sub-type
  // from the DB (stale JWT orgType can't lie) and reject — mirrors the brand
  // dashboard/top-videos routes.
  const org = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Community organizations cannot mark posts irrelevant" },
        { status: 403 },
      ),
    };
  }

  const guard = await guardBrandPost(brandId!, postId);
  if (!guard.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: guard.message },
        { status: guard.status },
      ),
    };
  }

  return {
    ok: true,
    userId: userId!,
    groupPostIds: guard.groupPostIds,
    campaignId: guard.campaignId,
    brandId: guard.brandId,
  };
}

// The locked group-membership re-resolution lives in ../../_group-lock.ts —
// shared with the /override sibling so the race-safety pattern is written
// exactly once.

async function postHandler(_req: NextRequest, { params }: Params) {
  const { id: postId } = await params;
  const resolved = await resolveBrandPost(postId);
  if (!resolved.ok) return resolved.response;

  // Only stamp rows that are still relevant — an already-flagged row keeps its
  // ORIGINAL markedIrrelevantAt/By (idempotent re-POST, stable audit trail).
  // Membership is re-resolved UNDER LOCKS (see updateGroupUnderLock) so a
  // link committed after the guard's pre-read still gets flagged.
  let result: { count: number };
  try {
    result = await updateGroupUnderLock(
      postId,
      resolved.brandId,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: { id: { in: memberIds }, markedIrrelevantAt: null },
          data: {
            markedIrrelevantAt: new Date(),
            markedIrrelevantBy: IRRELEVANT_BY_BRAND,
          },
        }),
    );
  } catch (err) {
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

export const POST = routeHandler("brand/posts/[id]/irrelevant POST", postHandler);

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { id: postId } = await params;
  const resolved = await resolveBrandPost(postId);
  if (!resolved.ok) return resolved.response;

  // Clearing an already-clear group is a no-op (idempotent undo). Same
  // locked membership re-resolution as POST, for the mirror-image race.
  let result: { count: number };
  try {
    result = await updateGroupUnderLock(
      postId,
      resolved.brandId,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: { id: { in: memberIds } },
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

export const DELETE = routeHandler("brand/posts/[id]/irrelevant DELETE", deleteHandler);
