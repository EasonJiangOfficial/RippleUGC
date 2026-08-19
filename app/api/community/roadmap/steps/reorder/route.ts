/**
 * Reorder a community's roadmap steps (leader only).
 *  - PUT /api/community/roadmap/steps/reorder
 *    body: { steps: [{ id, week? }, …] }   → { steps: [{ id, week, sortOrder }] }
 *
 * The owner asked (2026-07-24) to drag roadmap items into a manual order. This
 * is the ONE write that expresses it.
 *
 * The payload must be the COMPLETE order — every step in the roadmap, exactly
 * once. That is a deliberate constraint, not an inconvenience: it is what makes
 * two racing reorders resolve deterministically. Each request rewrites
 * `sortOrder` on all N rows inside a single transaction, so the loser of a race
 * is overwritten in full and the surviving order is exactly one of the two a
 * human submitted. N per-item PATCHes, or a partial list, could interleave into
 * an order nobody asked for — so a partial payload is REJECTED (409), never
 * merged.
 *
 * `week` per item is optional: omit it for a pure within-week drag; include it
 * to move a step to another week in the same atomic write.
 *
 * Routing note: this static segment sits beside the dynamic
 * `steps/[id]/route.ts`. Next.js matches static segments first, so "reorder" is
 * never swallowed as a step id.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { getRoadmapForLeader, reorderRoadmapSteps } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({
  steps: z
    .array(
      z.object({
        id: z.string().min(1),
        // Same bounds as the step create/update routes.
        week: z.number().int().min(1).max(1040).optional(),
      }),
    )
    .min(1)
    // Each entry becomes its own UPDATE inside ONE transaction, so this cap is
    // really a bound on transaction duration, not on payload size: at a few
    // thousand statements a reorder would blow through Prisma's default 5s
    // interactive-transaction timeout and roll the whole thing back. 500 is far
    // above any real roadmap (production's largest is 14 steps) while staying
    // comfortably inside that budget.
    .max(500),
});

async function putHandler(req: NextRequest) {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Scoped to the acting org's own roadmap — an id belonging to another
  // community is simply not part of this roadmap's step set and is rejected by
  // the completeness check, with no distinguishing error.
  const result = await reorderRoadmapSteps(orgId!, parsed.data.steps);
  if (!result.ok) {
    // Both failure reasons mean the same thing to the caller — your view of the
    // roadmap is stale, reload and resend — and both are 409, not 500: nothing
    // was written either way. `stale_order` specifically covers a step deleted
    // between the read and the write, which would otherwise surface as a Prisma
    // P2025 through the error boundary and tell the leader their roadmap is
    // broken when it merely moved underneath them.
    return NextResponse.json(
      {
        error:
          "Send the complete roadmap order — every step exactly once. Reload and try again.",
        code: result.reason,
        expected: result.expected,
        received: result.received,
      },
      { status: 409 },
    );
  }

  // Return the roadmap's steps in their NEW canonical order so the client can
  // reconcile against the server rather than trusting its optimistic state.
  const { steps } = await getRoadmapForLeader(orgId!);
  return NextResponse.json({
    steps: steps.map((s) => ({ id: s.id, week: s.week, sortOrder: s.sortOrder })),
  });
}

export const PUT = withJsonErrorBoundary("community/roadmap/steps/reorder PUT", putHandler);
