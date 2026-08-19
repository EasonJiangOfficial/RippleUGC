/**
 * POST /api/editing/requests/[id]/add-to-planner
 *
 * The delivered cut comes back and the creator puts it on their Post Planner,
 * with the campaign, the reference video, the caption and the brief carried
 * across.
 *
 * All the work is `addDeliveredEditToPlanner`. This route adds session
 * resolution, a rate limit, and the campaign requirement. It contains no
 * `prisma.scheduledPost.create` of its own.
 *
 * ==== IDEMPOTENT: A DOUBLE-CLICK CREATES ONE ROW ===========================
 * The domain function takes an advisory transaction lock on the request id and
 * keys existence off the `@unique` `Video.storagePath` of the delivered asset.
 * The second call returns the FIRST call's `scheduledPostId` with
 * `created: false` and a 200 - a replay is a success, not a conflict, because
 * the caller's goal ("this video is in my planner") is satisfied either way.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditingCreator } from "@/lib/editing/session";
import { addDeliveredEditToPlanner } from "@/lib/editing/creator-requests";

const bodySchema = z.object({
  /** REQUIRED. The creator chooses which campaign the finished video is part
   *  of, and the choice is re-proven against their own postable campaigns. */
  campaignId: z.string().trim().min(1).max(255),
});

async function postHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-add-planner:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Choose a campaign before adding this video to the planner.",
        reason: "CAMPAIGN_REQUIRED",
      },
      { status: 400 },
    );
  }

  // OWNERSHIP IS INSIDE the domain function, in three separate `where` terms:
  // the request read, the campaign (via `listPostableCampaigns`), and the
  // re-scope of `EditRequest.scheduledPostId`. None of them is read from the
  // payload.
  const result = await addDeliveredEditToPlanner({
    creatorUserId: userId!,
    editRequestId: id,
    campaignId: parsed.data.campaignId,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    scheduledPostId: result.scheduledPostId,
    created: result.created,
  });
}

export const POST = withJsonErrorBoundary(
  "editing/requests/[id]/add-to-planner POST",
  postHandler,
);
