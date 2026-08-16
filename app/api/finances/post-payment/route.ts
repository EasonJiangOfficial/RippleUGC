/**
 * PATCH /api/finances/post-payment
 *
 * Per-post payment control for a single finances row. Replaces the old
 * exclude-checkbox + override-pencil UX with one modal-driven endpoint.
 *
 * The `earningId` may be either:
 *   - a UnifiedVideo id (cross-platform group) — change applies to ALL
 *     linked PlatformPost rows, or
 *   - a single PlatformPost id (standalone) — only that row changes.
 *
 * Body (zod-validated). Both fields are optional; at least one must be
 * present:
 *   {
 *     earningId: string,
 *     ignorePayment?: boolean,            // true = exclude from totals
 *     paymentOverride?: number | null,    // dollar amount, or null to clear
 *   }
 *
 *   - `ignorePayment` maps to PlatformPost.excludeFromEarnings.
 *   - `paymentOverride` maps to PlatformPost.manualEarningsOverride.
 *     A null value clears the override (revert to computed pay).
 *   - `paymentOverride` must be a non-negative finite number when set.
 *
 * Auth: requireSession + ownership check via ConnectedAccount.userId
 * (standalone) or UnifiedVideo.userId (group).
 *
 * MONEY SAFETY (mirrors app/api/posts/[id]/irrelevant): a creator may NOT clear
 * or overwrite a payout amount their BRAND set. Any `paymentOverride` change
 * (set OR null) against a stored override whose CURRENT source is "BRAND" fails
 * closed with 403 — the check reads the stored source, never the request body,
 * so a creator can't launder it by sending overrideSource/SELF. "SELF" and
 * legacy-null overrides stay freely creator-editable.
 *
 * Response: { success: true, updatedRows: number }
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  OVERRIDE_SOURCE_SELF,
  isBrandLockedOverride,
  BRAND_LOCKED_OVERRIDE_MESSAGE,
} from "@/lib/override-source";

const schema = z
  .object({
    earningId: z.string().min(1),
    ignorePayment: z.boolean().optional(),
    paymentOverride: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional(),
  })
  .refine(
    (v) => v.ignorePayment !== undefined || v.paymentOverride !== undefined,
    { message: "Provide ignorePayment and/or paymentOverride" },
  );

/**
 * Build the Prisma update payload from the validated body. Only the fields
 * the caller actually sent are written — an absent field is left untouched.
 *
 * Override ATTRIBUTION is stamped in lockstep with the amount (mirrors the
 * brand route): setting a self-override marks overrideSource = "SELF" and clears
 * any prior brand attribution (a creator who edits their own pay OWNS it now —
 * the "Adjusted by your brand" message must not linger); clearing the override
 * nulls all attribution. `overrideOriginalCents` / `overrideReason` are stamped
 * ONLY by the brand path, so the creator path always nulls them. A creator can
 * never set overrideSource = "BRAND" — this route is the only self-override
 * writer and it hard-codes "SELF".
 */
function buildUpdateData(input: {
  ignorePayment?: boolean;
  paymentOverride?: number | null;
}): {
  excludeFromEarnings?: boolean;
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
  overrideOriginalCents?: number | null;
  overrideReason?: string | null;
} {
  const data: {
    excludeFromEarnings?: boolean;
    manualEarningsOverride?: number | null;
    overrideSource?: string | null;
    overrideOriginalCents?: number | null;
    overrideReason?: string | null;
  } = {};
  if (input.ignorePayment !== undefined) {
    data.excludeFromEarnings = input.ignorePayment;
  }
  if (input.paymentOverride !== undefined) {
    data.manualEarningsOverride = input.paymentOverride;
    data.overrideSource =
      input.paymentOverride === null ? null : OVERRIDE_SOURCE_SELF;
    // Standard-original + reason are BRAND-only attribution; a self-override
    // clears them (they'd otherwise be stale from a prior brand adjustment).
    data.overrideOriginalCents = null;
    data.overrideReason = null;
  }
  return data;
}

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // This writes excludeFromEarnings / manualEarningsOverride — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().formErrors.join(", ") || "Invalid input" },
      { status: 400 },
    );
  }

  const { earningId, ignorePayment, paymentOverride } = parsed.data;
  const updateData = buildUpdateData({ ignorePayment, paymentOverride });

  // The brand-lock guard fires when the creator would ERASE the brand's payout
  // decision on a brand-locked row. Two verbs do that:
  //  - changing the override amount (set OR clear), and
  //  - EXCLUDING the video (ignorePayment === true zeroes its payout — the same
  //    "undo the brand's decision" via a different verb).
  // UN-excluding (ignorePayment === false) is allowed: restoring a brand-decided
  // payout does not contradict the brand, and blocking it could trap a video the
  // creator excluded before the override ever existed.
  const changingOverride = paymentOverride !== undefined;
  const excludingVideo = ignorePayment === true;
  const touchesBrandDecision = changingOverride || excludingVideo;

  // Try as a UnifiedVideo first — change propagates to every linked post.
  const unified = await prisma.unifiedVideo.findUnique({
    where: { id: earningId },
    select: {
      userId: true,
      links: {
        select: {
          platformPostId: true,
          // Read the CURRENT stored override state for the brand-lock guard —
          // never trust the request body's source.
          platformPost: {
            select: { manualEarningsOverride: true, overrideSource: true },
          },
        },
      },
    },
  });

  if (unified) {
    if (unified.userId !== userId) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // The override propagates to every member row, so any brand-sourced member
    // locks the group. Fail closed BEFORE writing (ownership already proven, so
    // a locked-own group is 403, not 404).
    if (
      touchesBrandDecision &&
      unified.links.some((l) => isBrandLockedOverride(l.platformPost))
    ) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }
    const postIds = unified.links.map((l) => l.platformPostId);
    if (postIds.length === 0) {
      return NextResponse.json({ success: true, updatedRows: 0 });
    }
    // TOCTOU CLOSE (F4): the pre-read above is beatable — a creator spamming
    // clear/exclude can straddle the brand's override write. Re-read the
    // members' CURRENT source UNDER a row lock inside the SAME transaction as
    // the write, so a brand override that commits after the pre-read is seen
    // here and blocks the erase. Same 403 semantics; fail closed.
    const outcome = await prisma.$transaction(async (tx) => {
      if (touchesBrandDecision) {
        await tx.$queryRaw`
          SELECT "id" FROM "PlatformPost"
          WHERE "id" = ANY(${[...postIds].sort()}) ORDER BY "id" FOR UPDATE
        `;
        const locked = await tx.platformPost.findMany({
          where: { id: { in: postIds } },
          select: { manualEarningsOverride: true, overrideSource: true },
        });
        if (locked.some((r) => isBrandLockedOverride(r))) {
          return { brandLocked: true as const };
        }
      }
      const result = await tx.platformPost.updateMany({
        where: { id: { in: postIds } },
        data: updateData,
      });
      return { brandLocked: false as const, count: result.count };
    });
    if (outcome.brandLocked) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }
    return NextResponse.json({ success: true, updatedRows: outcome.count });
  }

  // Otherwise treat as a standalone PlatformPost id. NOTE: a cross-platform
  // GROUP member is also addressed by its own post id here (unifiedVideo.
  // findUnique above only matches a UnifiedVideo id), so this branch must be
  // group-aware for the brand-lock guard below.
  const post = await prisma.platformPost.findUnique({
    where: { id: earningId },
    select: {
      id: true,
      manualEarningsOverride: true,
      overrideSource: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
      connectedAccount: { select: { userId: true } },
    },
  });

  if (!post || post.connectedAccount.userId !== userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Brand-lock guard — SIBLING-AWARE. Excluding OR overriding this post zeroes
  // the WHOLE UnifiedVideo group's pay (the pay engine drops a group when ANY
  // member is excluded/overridden — app/api/finances/route.ts, lib/pay-cycle-
  // service.ts), so a creator must not erase a brand override by acting on a
  // NON-locked sibling addressed by its own post id. When this post is grouped,
  // check EVERY member (one extra query, only when touchesBrandDecision); an
  // ungrouped post keeps the single-row check. Fail closed; STORED sources only.
  if (touchesBrandDecision) {
    let brandLocked = isBrandLockedOverride(post);
    const groupId = post.unifiedVideoLink?.unifiedVideoId ?? null;
    if (!brandLocked && groupId) {
      const members = await prisma.unifiedVideoLink.findMany({
        where: { unifiedVideoId: groupId },
        select: {
          platformPost: {
            select: { manualEarningsOverride: true, overrideSource: true },
          },
        },
      });
      brandLocked = members.some((m) => isBrandLockedOverride(m.platformPost));
    }
    if (brandLocked) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }
  }

  // TOCTOU CLOSE (F4 + F3b): re-check the brand lock UNDER a row lock in the
  // SAME transaction as the write, AND re-resolve this post's group membership
  // FRESH inside the tx — never trust the pre-tx snapshot. The pre-read is
  // beatable two ways: a brand override can commit after a clean read (F4), and
  // a concurrent link can pull this post from standalone INTO a brand group
  // after a clean STANDALONE read (F3b) — excluding/overriding it would then
  // zero that group. Re-resolving membership + re-reading the group's CURRENT
  // sources under lock catches both. The write stays single-row (this post id),
  // but the lock + re-check spans the whole group when the post is grouped.
  const outcome = await prisma.$transaction(async (tx) => {
    if (touchesBrandDecision) {
      await tx.$queryRaw`
        SELECT "id" FROM "PlatformPost" WHERE "id" = ${post.id} FOR UPDATE
      `;
      // Do NOT trust post.unifiedVideoLink from the pre-tx read — a link can
      // have landed since. Re-resolve the CURRENT group membership now.
      const freshLink = await tx.unifiedVideoLink.findUnique({
        where: { platformPostId: post.id },
        select: { unifiedVideoId: true },
      });
      let lockRows: {
        manualEarningsOverride: unknown;
        overrideSource: string | null;
      }[];
      if (freshLink) {
        await tx.$queryRaw`
          SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${freshLink.unifiedVideoId} FOR UPDATE
        `;
        const members = await tx.unifiedVideoLink.findMany({
          where: { unifiedVideoId: freshLink.unifiedVideoId },
          select: {
            platformPost: {
              select: { manualEarningsOverride: true, overrideSource: true },
            },
          },
        });
        lockRows = members.map((m) => m.platformPost);
      } else {
        const self = await tx.platformPost.findUnique({
          where: { id: post.id },
          select: { manualEarningsOverride: true, overrideSource: true },
        });
        lockRows = self ? [self] : [];
      }
      if (lockRows.some((r) => isBrandLockedOverride(r))) {
        return { brandLocked: true as const };
      }
    }
    await tx.platformPost.update({
      where: { id: post.id },
      data: updateData,
    });
    return { brandLocked: false as const };
  });
  if (outcome.brandLocked) {
    return NextResponse.json(
      { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
      { status: 403 },
    );
  }

  return NextResponse.json({ success: true, updatedRows: 1 });
}
