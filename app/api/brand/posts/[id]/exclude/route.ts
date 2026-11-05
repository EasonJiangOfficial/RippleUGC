/**
 * PATCH /api/brand/posts/[id]/exclude — brand toggles a video's earnings flag
 *
 * Body (zod):  { exclude: boolean }
 *   - exclude:true  → PlatformPost.excludeFromEarnings = true  (video pays $0)
 *   - exclude:false → include the video again
 *
 * When the post is part of a cross-platform group (UnifiedVideo), the flag is
 * applied to EVERY linked PlatformPost so the whole video is consistently
 * excluded/included — matching the creator-side /api/finances/post-payment.
 *
 * The next pay-cycle calc reflects the change; closed cycles are not eagerly
 * recomputed (the brand can re-open / re-close to pull the new state in).
 *
 * Auth: requireBrandSession + guardBrandPost (no IDOR — post must live on this
 * brand's campaigns and the creator must still be a member).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardBrandPost } from "../../_guard";
import { groupBusyResponse, updateGroupUnderLock } from "../../_group-lock";

const schema = z.object({ exclude: z.boolean() });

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

  // Group-wide flag write under the shared locks, CAMPAIGN-SCOPED (see
  // _group-lock.ts): a mixed group must never let the brand flip the
  // member's read-only personal post, and the guard's pre-read can't race
  // a concurrent add-link.
  let result: { count: number };
  try {
    result = await updateGroupUnderLock(
      guard.postId,
      guard.brandId,
      (tx, memberIds) =>
        tx.platformPost.updateMany({
          where: { id: { in: memberIds } },
          data: { excludeFromEarnings: parsed.data.exclude },
        }),
    );
  } catch (err) {
    const busy = groupBusyResponse(err);
    if (busy) return busy;
    throw err;
  }

  return NextResponse.json({
    success: true,
    excluded: parsed.data.exclude,
    updatedRows: result.count,
  });
}
