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
 * Writes `PlatformPost.markedIrrelevantAt` (+ `markedIrrelevantBy` = the acting
 * brand-side userId); null = relevant. Like the siblings, the flag is applied
 * to EVERY linked PlatformPost in the post's cross-platform UnifiedVideo group
 * so the whole video is consistently in/out. The flag does NOT unmatch the
 * group — existing UnifiedVideo links are untouched (flag ≠ unmatch).
 *
 * Creator-side split (documented decision): the creator KEEPS the post in
 * their own video lists / dashboards, but it earns $0 there too — creator
 * earnings derive from the same posts the brand pays for, so money the brand
 * will never pay must not show on the creator's finances either.
 *
 * Both verbs are IDEMPOTENT: re-POSTing an already-flagged group is a no-op
 * (the ORIGINAL markedIrrelevantAt/By are preserved — the audit trail keeps
 * who flagged it first); re-DELETEing an unflagged group is a no-op. No
 * rate limit — the siblings (/match, /exclude) carry none either.
 *
 * Auth: requireBrandSession (owner OR manager) + guardBrandPost (no IDOR — the
 * post must live on THIS brand's single campaign and the owning creator must
 * still be a BrandMembership member; otherwise 404). A COMMUNITY org is 403'd
 * (re-verified from the DB — the JWT orgType may be stale): communities have
 * no payout/statistics lens to scrub.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { guardBrandPost } from "../../_guard";

type Params = { params: Promise<{ id: string }> };

interface ResolvedBrandPost {
  ok: true;
  userId: string;
  groupPostIds: string[];
  campaignId: string;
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
  };
}

/**
 * Re-resolve the post's cross-platform group MEMBERSHIP inside a transaction,
 * under row locks, and apply `apply` to the member ids.
 *
 * Race safety (Bugbot, PR #297): the guard's groupPostIds are a PRE-read — a
 * concurrent add-link can commit a new member between that read and the
 * updateMany, leaving a mixed group (the new member unflagged while its
 * siblings are flagged). So inside the transaction we (1) lock the post row
 * (serializes with the create route's candidate-row locks), (2) re-read the
 * post's UnifiedVideo link and, when grouped, take the SAME UnifiedVideo
 * FOR UPDATE lock the add-link route holds while inserting, then (3) re-read
 * the member list under that lock. Whichever side commits first, the other
 * sees it: a link landing first is included in the flag sweep; a flag landing
 * first trips the link/create routes' in-tx flag re-checks (400).
 */
async function updateGroupUnderLock(
  postId: string,
  campaignId: string,
  apply: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    memberIds: string[],
  ) => Promise<{ count: number }>,
): Promise<{ count: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "PlatformPost" WHERE "id" = ${postId} FOR UPDATE
    `;
    const link = await tx.unifiedVideoLink.findUnique({
      where: { platformPostId: postId },
      select: { unifiedVideoId: true },
    });
    let memberIds = [postId];
    if (link) {
      await tx.$queryRaw`
        SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${link.unifiedVideoId} FOR UPDATE
      `;
      // Scope the sweep to THIS brand's campaign: a (corrupt/legacy)
      // cross-campaign group must never let one brand flag another brand's
      // posts — same fail-closed posture as guardBrandPost's pre-read.
      const members = await tx.unifiedVideoLink.findMany({
        where: {
          unifiedVideoId: link.unifiedVideoId,
          platformPost: { connectedAccount: { campaignId } },
        },
        select: { platformPostId: true },
      });
      memberIds = members.map((m) => m.platformPostId);
    }
    return apply(tx, memberIds);
  });
}

export async function POST(_req: NextRequest, { params }: Params) {
  const { id: postId } = await params;
  const resolved = await resolveBrandPost(postId);
  if (!resolved.ok) return resolved.response;

  // Only stamp rows that are still relevant — an already-flagged row keeps its
  // ORIGINAL markedIrrelevantAt/By (idempotent re-POST, stable audit trail).
  // Membership is re-resolved UNDER LOCKS (see updateGroupUnderLock) so a
  // link committed after the guard's pre-read still gets flagged.
  const result = await updateGroupUnderLock(
    postId,
    resolved.campaignId,
    (tx, memberIds) =>
      tx.platformPost.updateMany({
        where: { id: { in: memberIds }, markedIrrelevantAt: null },
        data: {
          markedIrrelevantAt: new Date(),
          markedIrrelevantBy: resolved.userId,
        },
      }),
  );

  return NextResponse.json({
    success: true,
    markedIrrelevant: true,
    updatedRows: result.count,
  });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id: postId } = await params;
  const resolved = await resolveBrandPost(postId);
  if (!resolved.ok) return resolved.response;

  // Clearing an already-clear group is a no-op (idempotent undo). Same
  // locked membership re-resolution as POST, for the mirror-image race.
  const result = await updateGroupUnderLock(
    postId,
    resolved.campaignId,
    (tx, memberIds) =>
      tx.platformPost.updateMany({
        where: { id: { in: memberIds } },
        data: { markedIrrelevantAt: null, markedIrrelevantBy: null },
      }),
  );

  return NextResponse.json({
    success: true,
    markedIrrelevant: false,
    updatedRows: result.count,
  });
}
