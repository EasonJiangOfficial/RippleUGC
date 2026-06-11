/**
 * PATCH /api/brand/posts/[id]/override — brand sets / clears a per-video
 * custom pay amount (click-to-edit on the creator-detail video ledger).
 *
 * Body (zod): { override: number | null }
 *   - a non-negative finite number SETS the override (rounded to whole
 *     cents — the column is Decimal(12,2); 2dp is the currency contract);
 *   - null CLEARS it ("Reset to standard" — back to computed pay).
 *
 * REUSES the existing per-video override plumbing end-to-end: the value is
 * written to `PlatformPost.manualEarningsOverride`, the SAME column the
 * creator-side PATCH /api/finances/post-payment writes and the one the
 * canonical pay engine already honors everywhere:
 *   - lib/pay-aggregate computeAggregatePay — override REPLACES that video's
 *     base + CPM (its views still feed the bonus aggregate);
 *   - lib/video-earnings buildVideoEarningsBreakdown — `hasOverride` +
 *     row money on BOTH the brand ledger and the creator's own panel;
 *   - lib/pay-cycle-service — cycles pay the override.
 * No display-only math anywhere: totals, cycles, and creator-side views all
 * agree automatically because they all read this one column.
 *
 * Like the /irrelevant + /match siblings, the write propagates to EVERY
 * linked PlatformPost in the cross-platform UnifiedVideo group (the builder
 * resolves a group's override from ANY member row, and a post can be split
 * out later — every row carrying the value keeps that deterministic), using
 * the SAME locked membership re-resolution (../../_group-lock.ts) so a
 * concurrent add-link can't leave a mixed group.
 *
 * Auth: same guard family as /irrelevant — requireBrandSession (owner OR
 * manager), COMMUNITY org 403 (re-verified from the DB), guardBrandPost (no
 * IDOR: the post must live on THIS brand's single campaign and the owning
 * creator must still be a member; otherwise 404 — so a member's
 * personal-campaign posts, which the widened ledger DISPLAYS, can never be
 * overridden: they are not payable). Mutations during a read-only
 * impersonation session are blocked in middleware (assertNotImpersonating-
 * Mutation rejects every non-GET request while the cookie is live).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { roundCents } from "@/lib/money";
import { guardBrandPost } from "../../_guard";
import { updateGroupUnderLock } from "../../_group-lock";

const schema = z.object({
  override: z.number().finite().nonnegative().nullable(),
});

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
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
      { error: "Provide override: a non-negative amount, or null to reset" },
      { status: 400 },
    );
  }

  // Brand-ONLY: a COMMUNITY org is also role=BRAND. Re-verify the sub-type
  // from the DB (stale JWT orgType can't lie) and reject — mirrors the
  // /irrelevant sibling. Communities have no payout lens to override.
  const org = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Community organizations cannot override video pay" },
      { status: 403 },
    );
  }

  const guard = await guardBrandPost(brandId!, postId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // Whole cents only — the column is Decimal(12,2) and every consumer
  // formats 2dp; rounding here keeps float dust out of the canonical engine.
  const override =
    parsed.data.override === null ? null : roundCents(parsed.data.override);

  // Group-wide write under the shared locks (see _group-lock.ts): every
  // member row carries the same override / clear, exactly like /irrelevant.
  const result = await updateGroupUnderLock(
    postId,
    guard.campaignId,
    (tx, memberIds) =>
      tx.platformPost.updateMany({
        where: { id: { in: memberIds } },
        data: { manualEarningsOverride: override },
      }),
  );

  return NextResponse.json({
    success: true,
    override,
    updatedRows: result.count,
  });
}
