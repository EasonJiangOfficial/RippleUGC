/**
 * PATCH /api/finances/post-payment
 *
 * Per-post payment control for a single finances row. Replaces the old
 * exclude-checkbox + override-pencil UX with one modal-driven endpoint.
 *
 * The `earningId` may be either:
 *   - a UnifiedVideo id (cross-platform group) — the change applies to the
 *     group's members ON THE DEAL BEING PAID (see "Deal scoping" below), or
 *   - a single PlatformPost id (standalone) — only that row changes.
 *
 * Deal scoping (UnifiedVideo path, 2026-11-05). A group can hold copies on
 * different buckets after a deal rebind (deal A + no deal, or A + B before the
 * nightly repair splits it). Pay reads each copy under ITS OWN account's deal,
 * so an override written to every member was paid once per deal: a SELF
 * override on a no-deal copy paid again once that account joined deal B. The
 * write therefore goes ONLY to members on the deal being paid:
 *   - `campaignId` in the body names it (it must be a deal of a member), or
 *   - with no `campaignId`, the group's members must sit on exactly ONE deal.
 * A group on no deal, or on several deals with no `campaignId`, is refused
 * (409) — the route never guesses. Members are read UNDER the UnifiedVideo
 * row lock, so a concurrent repair split cannot leave a stale member id in
 * the write.
 *
 * Body (zod-validated). Both fields are optional; at least one must be
 * present:
 *   {
 *     earningId: string,
 *     campaignId?: string,                // the deal being paid (group path)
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
import { dealsOf } from "@/lib/matching/deal-rule";
import {
  retryOnceOnTxConflict,
  RetryTxSignal,
  TX_CONFLICT_RETRY_MESSAGE,
  TxConflictAfterRetry,
} from "@/lib/db/tx-conflict";

const NO_DEAL_MESSAGE =
  "This video isn't on a UGC deal, so it has no payment to change.";
const AMBIGUOUS_DEAL_MESSAGE =
  "This video's copies are on more than one UGC deal. Choose the deal (campaignId) to change.";
const NOT_A_DEAL_OF_GROUP_MESSAGE =
  "campaignId is not a UGC deal of this video.";

const schema = z
  .object({
    earningId: z.string().min(1),
    // The deal being paid, for a UnifiedVideo earningId (see "Deal scoping").
    campaignId: z.string().min(1).optional(),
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

  const { earningId, campaignId, ignorePayment, paymentOverride } = parsed.data;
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

  // Try as a UnifiedVideo first — the change goes to the members on the deal
  // being paid (see "Deal scoping" in the header).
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
    // Any brand-sourced member locks the WHOLE group (brand overrides are
    // written group-wide), even a member off the deal being paid. Fail closed
    // BEFORE writing (ownership already proven, so a locked-own group is 403,
    // not 404). This pre-read is a fast path; the lock below re-checks.
    if (
      touchesBrandDecision &&
      unified.links.some((l) => isBrandLockedOverride(l.platformPost))
    ) {
      return NextResponse.json(
        { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
        { status: 403 },
      );
    }
    // TOCTOU CLOSE (F4) + deal scoping, all inside ONE transaction:
    //  1. take the UnifiedVideo row lock FIRST — the lock every group writer
    //     takes (the merge path, the manual link/unlink routes, the brand-
    //     override write, the multi-deal repair). While it is held no member
    //     can join or leave, so the ids read next are the ones written;
    //  2. re-read the members and their deals UNDER it, and resolve the deal
    //     being paid (refuse — never guess — when it is not unambiguous);
    //  3. THEN every member's PlatformPost row FOR UPDATE, ordered by id (THE
    //     LOCK ORDER, app/api/brand/posts/_group-lock.ts), and the existing
    //     brand-decision re-read: 403 if any is brand-locked (a brand override
    //     that committed after the pre-read is seen here);
    //  4. write ONLY the members on that deal.
    // A deadlock / serialization abort is retried once, then answered 409.
    let outcome;
    try {
      outcome = await retryOnceOnTxConflict(() => prisma.$transaction(async (tx) => {
        const lockedGroup = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${earningId} FOR UPDATE
        `;
        if (lockedGroup.length === 0) return { kind: "gone" as const };
        const members = await tx.unifiedVideoLink.findMany({
          where: { unifiedVideoId: earningId },
          select: {
            platformPostId: true,
            platformPost: {
              select: { connectedAccount: { select: { campaignId: true } } },
            },
          },
        });
        if (members.length === 0) return { kind: "written" as const, count: 0 };
        const deals = dealsOf(
          members.map((m) => m.platformPost.connectedAccount.campaignId),
        );
        let deal: string;
        if (campaignId !== undefined) {
          if (!deals.has(campaignId)) return { kind: "not-a-deal" as const };
          deal = campaignId;
        } else if (deals.size === 1) {
          deal = [...deals][0];
        } else {
          return { kind: deals.size === 0 ? ("no-deal" as const) : ("ambiguous" as const) };
        }
        const memberIds = members.map((m) => m.platformPostId);
        await tx.$queryRaw`
          SELECT "id" FROM "PlatformPost"
          WHERE "id" = ANY(${[...memberIds].sort()}) ORDER BY "id" FOR UPDATE
        `;
        if (touchesBrandDecision) {
          const locked = await tx.platformPost.findMany({
            where: { id: { in: memberIds } },
            select: { manualEarningsOverride: true, overrideSource: true },
          });
          if (locked.some((r) => isBrandLockedOverride(r))) {
            return { kind: "brand-locked" as const };
          }
        }
        const result = await tx.platformPost.updateMany({
          where: {
            id: {
              in: members
                .filter((m) => m.platformPost.connectedAccount.campaignId === deal)
                .map((m) => m.platformPostId),
            },
          },
          data: updateData,
        });
        return { kind: "written" as const, count: result.count };
      }));
    } catch (err) {
      if (err instanceof TxConflictAfterRetry) {
        return NextResponse.json(
          { error: TX_CONFLICT_RETRY_MESSAGE, retryable: true },
          { status: 409 },
        );
      }
      throw err;
    }
    switch (outcome.kind) {
      case "gone":
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      case "brand-locked":
        return NextResponse.json(
          { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
          { status: 403 },
        );
      case "no-deal":
        return NextResponse.json({ error: NO_DEAL_MESSAGE }, { status: 409 });
      case "ambiguous":
        return NextResponse.json({ error: AMBIGUOUS_DEAL_MESSAGE }, { status: 409 });
      case "not-a-deal":
        return NextResponse.json(
          { error: NOT_A_DEAL_OF_GROUP_MESSAGE },
          { status: 400 },
        );
      case "written":
        return NextResponse.json({ success: true, updatedRows: outcome.count });
    }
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
  //
  // THE LOCK ORDER (app/api/brand/posts/_group-lock.ts): when the post is
  // grouped, its UnifiedVideo row FIRST, then the PlatformPost row; when it is
  // standalone, the PlatformPost row only. A post that joined or left a group
  // between the resolve and the locks retries once (never locks a group after
  // its post row); a deadlock / serialization abort retries once; then 409.
  let outcome;
  try {
    outcome = await retryOnceOnTxConflict(() => prisma.$transaction(async (tx) => {
      if (touchesBrandDecision) {
        // Do NOT trust post.unifiedVideoLink from the pre-tx read — a link can
        // have landed since. Resolve the CURRENT group now, lock it first.
        const before = await tx.unifiedVideoLink.findUnique({
          where: { platformPostId: post.id },
          select: { unifiedVideoId: true },
        });
        if (before) {
          await tx.$queryRaw`
            SELECT "id" FROM "UnifiedVideo" WHERE "id" = ${before.unifiedVideoId} FOR UPDATE
          `;
        }
        await tx.$queryRaw`
          SELECT "id" FROM "PlatformPost" WHERE "id" = ${post.id} FOR UPDATE
        `;
        const freshLink = await tx.unifiedVideoLink.findUnique({
          where: { platformPostId: post.id },
          select: { unifiedVideoId: true },
        });
        if ((freshLink?.unifiedVideoId ?? null) !== (before?.unifiedVideoId ?? null)) {
          throw new RetryTxSignal();
        }
        let lockRows: {
          manualEarningsOverride: unknown;
          overrideSource: string | null;
        }[];
        if (freshLink) {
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
    }));
  } catch (err) {
    if (err instanceof TxConflictAfterRetry) {
      return NextResponse.json(
        { error: TX_CONFLICT_RETRY_MESSAGE, retryable: true },
        { status: 409 },
      );
    }
    throw err;
  }
  if (outcome.brandLocked) {
    return NextResponse.json(
      { error: BRAND_LOCKED_OVERRIDE_MESSAGE },
      { status: 403 },
    );
  }

  return NextResponse.json({ success: true, updatedRows: 1 });
}
