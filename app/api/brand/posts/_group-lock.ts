/**
 * Shared locked group-membership re-resolution for the brand per-post
 * mutation routes that propagate a flag/value to EVERY PlatformPost in a
 * cross-platform UnifiedVideo group (/irrelevant, /override, /exclude, /match).
 *
 * ── THE LOCK ORDER (every group writer, 2026-11-05) ────────────────────────
 *   1. the UnifiedVideo row, FOR UPDATE (when the post is grouped);
 *   2. then the PlatformPost rows, FOR UPDATE, ordered by id;
 *   3. then re-read and write.
 * Followed by: this helper, the creator twin (app/api/posts/_group-lock.ts),
 * the creator post-payment route (group and standalone paths), the creator
 * and brand add-link routes, the creator unlink route, the hash merge and the
 * multi-deal repair (lib/matching). A writer that took PlatformPost first and
 * UnifiedVideo second could deadlock against one that takes them the other
 * way; with ONE order they queue instead. A writer that finds, under the
 * locks, that its post moved to another group asks for one retry
 * (RetryTxSignal) rather than lock a second group out of order. A deadlock or
 * serialization abort is retried once; after that the caller answers 409.
 *
 * Race safety (Bugbot, PR #297): a guard's groupPostIds are a PRE-read — a
 * concurrent add-link can commit a new member between that read and the
 * updateMany, leaving a mixed group (the new member missing the write while
 * its siblings carry it). So the member list is re-read UNDER the
 * UnifiedVideo lock the add-link routes hold while inserting. Whichever side
 * commits first, the other sees it: a link landing first is included in the
 * sweep; a flag landing first trips the link/create routes' in-tx flag
 * re-checks (400).
 *
 * The member sweep is scoped to THIS brand's campaigns: a (corrupt/legacy)
 * cross-brand group must never let one brand write another brand's posts
 * — same fail-closed posture as guardBrandPost's pre-read.
 *
 * `scope.campaignId` narrows the sweep further to ONE deal. The override
 * route passes it: a group can span two deals of the SAME brand after a deal
 * rebind (until the nightly multi-deal repair splits it, and the repair skips
 * groups that carry an override), and pay reads each copy under its own deal,
 * so an override written to both deals' copies was paid once per deal.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  retryOnceOnTxConflict,
  RetryTxSignal,
  TX_CONFLICT_RETRY_MESSAGE,
  TxConflictAfterRetry,
} from "@/lib/db/tx-conflict";

/** The retryable 409 a caller returns when the group write still conflicted. */
export function groupBusyResponse(err: unknown): NextResponse | null {
  return err instanceof TxConflictAfterRetry
    ? NextResponse.json(
        { error: TX_CONFLICT_RETRY_MESSAGE, retryable: true },
        { status: 409 },
      )
    : null;
}

export async function updateGroupUnderLock(
  postId: string,
  brandId: string,
  apply: (
    tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
    memberIds: string[],
  ) => Promise<{ count: number }>,
  scope: { campaignId?: string } = {},
): Promise<{ count: number }> {
  return retryOnceOnTxConflict(() =>
    prisma.$transaction(async (tx) => {
      // 1. UnifiedVideo FIRST: resolve the post's group, then lock it.
      const before = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: postId },
        select: { unifiedVideoId: true },
      });
      if (before) {
        await tx.$queryRaw`
          SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${before.unifiedVideoId} FOR UPDATE
        `;
      }
      // Re-resolve under the lock: the post may have joined or left a group
      // since the read above. Never lock a second group out of order — retry.
      const link = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: postId },
        select: { unifiedVideoId: true },
      });
      if ((link?.unifiedVideoId ?? null) !== (before?.unifiedVideoId ?? null)) {
        throw new RetryTxSignal();
      }
      let memberIds = [postId];
      if (link) {
        const members = await tx.unifiedVideoLink.findMany({
          where: {
            unifiedVideoId: link.unifiedVideoId,
            platformPost: {
              connectedAccount: {
                campaign: { brandId },
                ...(scope.campaignId ? { campaignId: scope.campaignId } : {}),
              },
            },
          },
          select: { platformPostId: true },
        });
        memberIds = members.map((m) => m.platformPostId);
      }
      // 2. THEN the PlatformPost rows, ordered by id (the post itself too —
      // it serializes with the create routes' candidate-row locks).
      const lockIds = [...new Set([postId, ...memberIds])].sort();
      await tx.$queryRaw`
        SELECT "id" FROM "PlatformPost" WHERE "id" = ANY(${lockIds}) ORDER BY "id" FOR UPDATE
      `;
      // 3. Re-read and write (the caller's apply).
      return apply(tx, memberIds);
    }),
  );
}
