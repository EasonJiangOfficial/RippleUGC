/**
 * `GET /api/posts/[id]/edit-request` — does THIS planner row have an editing
 * request, and may this creator raise one?
 *
 * Owner, 2026-08-08: *"editing shouldnt be it's own page. this should be built
 * into the plan post flow and also the auto poster slideout when I click on a
 * row."* The slideout needs one answer per row, and the creator board's
 * `GET /api/editing/requests` cannot give it: that returns EVERY request the
 * creator ever sent, unindexed by planner row, and re-reading it per row would
 * be a 100-row payload to answer a one-row question.
 *
 * ═══ THE GATE COMES WITH IT, AND IT IS THE SAME GATE ═══════════════════════
 * `resolveCreatorEditRequestGate` — the exact function `GET/POST
 * /api/editing/requests` call. Owner spec Q6 wants the block visible BEFORE
 * anything is assembled, and Q8 keeps a non-credit-metered plan (LITE) from
 * ever seeing a balance: both properties come from reusing that resolver rather
 * than answering "can they?" a second way. The PRO/MAX gate therefore did not
 * move when the feature moved — `isEditRequestEligiblePlan` still decides, off
 * the EFFECTIVE plan (`requireCreatorWithPlan`), and `POST
 * /api/editing/requests` re-checks it as the authority regardless of what this
 * read says.
 *
 * ═══ IDOR ═════════════════════════════════════════════════════════════════
 * The post is re-proven to belong to the session creator before anything else
 * is read, and `getEditRequestForScheduledPost` is ALSO scoped on
 * `creatorUserId` — two independent bounds, because a post id is guessable and
 * an edit request carries a brief, a caption and a credit charge.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import {
  getEditRequestForScheduledPost,
  resolveCreatorEditRequestGate,
} from "@/lib/editor/creator-requests";

async function getHandler(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await ctx.params;

  const owned = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!owned) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const [gate, request] = await Promise.all([
    resolveCreatorEditRequestGate(userId!, plan!, creditMetered),
    getEditRequestForScheduledPost(userId!, id),
  ]);

  return NextResponse.json({ gate, request });
}

export const GET = withJsonErrorBoundary(
  "posts/[id]/edit-request GET",
  getHandler,
);
