/**
 * POST /api/editing/requests/[id]/add-to-planner — owner spec Q12.6.
 *
 * > "Once a video comes back... there's a button on the video row on the editing
 * > side where the creator can add this video to Post Planner... The creator
 * > needs to choose a campaign that it's a part of on the editing page. Once
 * > they click Add it creates the video in Post Planner with the campaign, the
 * > reference video, the caption, and everything."
 *
 * ═══ IT GOES THROUGH `lib/scheduling/create.ts`. ═══════════════════════════
 * All the work is in `addDeliveredEditToPlanner`, which calls
 * `createScheduledPostRow` — the shared `ScheduledPost` row-creation
 * chokepoint. This route deliberately contains NO `prisma.scheduledPost.create`
 * of its own: hand-rolling one here is precisely how the codebase ended up with
 * 14 un-migrated call sites the shared layer was built to eliminate.
 *
 * ═══ IDEMPOTENT: A DOUBLE-CLICK CREATES ONE ROW ════════════════════════════
 * `addDeliveredEditToPlanner` takes an advisory transaction lock on the request
 * id and keys existence off the `@unique` `Video.storagePath` of the delivered
 * asset. The second call returns the FIRST call's `scheduledPostId` with
 * `created: false` and a 200 — a replay is a success, not a conflict, because
 * the caller's goal ("this video is in my planner") is satisfied either way.
 *
 * ═══ NO CREDIT MOVES HERE ══════════════════════════════════════════════════
 * The 4 EDIT credits were charged at request submission. The separate 1 POST
 * credit is charged when the resulting row is actually scheduled for publish —
 * which this row is not (no targets, no `publishJobId`). Adding must never
 * double-charge.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { addDeliveredEditToPlanner } from "@/lib/editor/creator-requests";

const bodySchema = z.object({
  /** REQUIRED (Q12.6) — "The creator needs to choose a campaign". */
  campaignId: z.string().trim().min(1).max(255),
  deliveryIndex: z.number().int().min(0).max(19).optional(),
});

async function postHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireCreatorWithPlan();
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

  const result = await addDeliveredEditToPlanner({
    creatorUserId: userId!,
    editRequestId: id,
    campaignId: parsed.data.campaignId,
    deliveryIndex: parsed.data.deliveryIndex,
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

export const POST = routeHandler(
  "editing/requests/[id]/add-to-planner POST",
  postHandler,
);
