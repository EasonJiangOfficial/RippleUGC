/**
 * Update / delete a roadmap step (leader only).
 *  - PATCH  /api/community/roadmap/steps/[id]   → title/description/dueDayOffset/sortOrder
 *  - DELETE /api/community/roadmap/steps/[id]   → delete (cascades member progress)
 *
 * Ownership: the step's roadmap must belong to the acting community.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedModule } from "@/lib/community/courses";
import { canonicalStartOffset, findOwnedStep } from "@/lib/community/roadmap";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(300).optional(),
    description: z.string().max(2000).nullable().optional(),
    // Week is the primary organizer; day offsets are WITHIN the week (0–6).
    week: z.number().int().min(1).max(1040).optional(),
    dueDayOffset: z.number().int().min(0).max(6).optional(),
    // null clears the window back to a single day; a number sets the start.
    startDayOffset: z.number().int().min(0).max(6).nullable().optional(),
    sortOrder: z.number().int().min(0).optional(),
    // Per-step "notify the whole team on completion" toggle.
    notifyTeamOnComplete: z.boolean().optional(),
    // Retarget (or clear, with null) the attached course module. Ownership-checked
    // below against the acting org (IDOR guard, same as the create route).
    moduleId: z.string().nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  const { id } = await params;

  // Ownership + current window in ONE read — needed to validate a partial range
  // edit (start-only or end-only) against the stored counterpart.
  const current = await prisma.roadmapStep.findFirst({
    where: { id, roadmap: { brandId: orgId! } },
    select: { id: true, dueDayOffset: true, startDayOffset: true },
  });
  if (!current) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Resolve the EFFECTIVE window (the incoming value or the stored one) so a
  // start-only or end-only edit is validated against the real other end. This
  // read→validate→write isn't a single transaction, but (a) the builder UI always
  // sends BOTH ends in one PATCH, and (b) the `RoadmapStep_day_window_valid` DB
  // CHECK makes it impossible for any concurrent partial-edit race to PERSIST an
  // inverted window — the worst a race can do is a benign last-writer-wins on one
  // end. So the unguarded path is corruption-proof without a row lock.
  const effEnd = parsed.data.dueDayOffset ?? current.dueDayOffset;
  const effStart =
    parsed.data.startDayOffset !== undefined
      ? parsed.data.startDayOffset
      : current.startDayOffset;
  if (effStart != null && effStart > effEnd) {
    return NextResponse.json(
      { error: "Start day can't be after the due day" },
      { status: 400 },
    );
  }

  // A non-null moduleId retarget must belong to THIS community (IDOR guard).
  // null clears the link; undefined leaves it untouched.
  if (parsed.data.moduleId != null) {
    if (!(await findOwnedModule(orgId!, parsed.data.moduleId))) {
      return NextResponse.json({ error: "Module not found" }, { status: 404 });
    }
  }

  const data = {
    ...parsed.data,
    // XOR invariant (module vs lesson): attaching a module makes this a MODULE
    // step and clears any lesson link — a PATCH must never leave a LESSON/TODO
    // step also carrying a moduleId (Codex). `moduleId: null` (clear) leaves the
    // kind untouched; the member view falls back to null for an empty target.
    ...(parsed.data.moduleId != null
      ? { kind: "MODULE" as const, lessonId: null }
      : {}),
  };
  // Recanonicalize the start whenever either end of the window moved — a single
  // day stores null, and moving the deadline can collapse a range to one day.
  if (
    parsed.data.startDayOffset !== undefined ||
    parsed.data.dueDayOffset !== undefined
  ) {
    data.startDayOffset = canonicalStartOffset(effStart, effEnd);
  }

  // If the deadline moved — the within-week day OR the week itself (both change
  // the absolute due date) — clear the reminder bookkeeping so the cron
  // re-evaluates due/overdue against the NEW date (completedAt is preserved).
  if (parsed.data.dueDayOffset !== undefined || parsed.data.week !== undefined) {
    await prisma.roadmapStepProgress.updateMany({
      where: { stepId: id },
      data: { dueReminderSentAt: null, overdueSentAt: null },
    });
  }

  const step = await prisma.roadmapStep.update({ where: { id }, data });
  return NextResponse.json({ step });
}

export const PATCH = withJsonErrorBoundary("community/roadmap/steps/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  const { id } = await params;

  if (!(await findOwnedStep(orgId!, id))) {
    return NextResponse.json({ error: "Step not found" }, { status: 404 });
  }

  await prisma.roadmapStep.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("community/roadmap/steps/[id] DELETE", deleteHandler);
