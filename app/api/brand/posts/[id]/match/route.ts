/**
 * PATCH /api/brand/posts/[id]/match — brand matches / unmatches a video TO its campaign
 *
 * This is the brand-facing "does this video count toward MY campaign's payout?"
 * toggle, surfaced on the brand creator-detail page. It is the inverse-framed
 * twin of /api/brand/posts/[id]/exclude and drives the SAME single source of
 * truth, `PlatformPost.excludeFromEarnings` — it is NOT a parallel match state:
 *
 *   - matched:true  → excludeFromEarnings = false  (video counts toward payout)
 *   - matched:false → excludeFromEarnings = true   (video pays $0, dropped from
 *                     the creator's bonus-view aggregate)
 *
 * The payout aggregation (lib/pay-aggregate.ts → lib/pay-cycle-service.ts) and
 * the brand earnings breakdown (app/api/brand/creators/[id]/videos) already read
 * excludeFromEarnings, so the recompute honors the match state with no extra
 * wiring. The cross-platform UnifiedVideo grouping (the SAME video on IG +
 * TikTok + YouTube) is a separate concern handled by /unmatch — here the flag is
 * propagated to EVERY linked PlatformPost in the group so the whole video is
 * matched / unmatched consistently (mirrors /exclude and the creator-side
 * /api/finances/post-payment).
 *
 * Body (zod):  { matched: boolean }
 *
 * The next pay-cycle calc reflects the change; closed cycles are not eagerly
 * recomputed (the brand can re-open / re-close to pull the new state in).
 *
 * Auth: requireBrandSession (owner OR manager) + guardBrandPost. No IDOR — the
 * post must live on THIS brand's campaigns and the owning creator must
 * still be a BrandMembership member; otherwise 404/403.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardBrandPost } from "../../_guard";
import { groupBusyResponse, updateGroupUnderLock } from "../../_group-lock";

const schema = z.object({ matched: z.boolean() });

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
      { error: parsed.error.flatten().formErrors.join(", ") || "Invalid input" },
      { status: 400 },
    );
  }

  const guard = await guardBrandPost(brandId!, postId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // matched → counts toward payout → excludeFromEarnings=false (and vice versa).
  // Applied to EVERY PlatformPost in the cross-platform group so a matched
  // IG+TikTok video is consistently in/out together. The membership is
  // re-resolved UNDER LOCKS and CAMPAIGN-SCOPED (see _group-lock.ts) — a
  // mixed group (a member moved an account to a personal campaign after
  // matching) must never let the brand flip the member's read-only personal
  // post, and the pre-read can't race a concurrent add-link.
  const exclude = !parsed.data.matched;
  let result: { count: number };
  try {
    result = await updateGroupUnderLock(
      guard.postId,
      guard.brandId,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: { id: { in: memberIds } },
          data: { excludeFromEarnings: exclude },
        }),
    );
  } catch (err) {
    const busy = groupBusyResponse(err);
    if (busy) return busy;
    throw err;
  }

  return NextResponse.json({
    success: true,
    matched: parsed.data.matched,
    updatedRows: result.count,
  });
}
