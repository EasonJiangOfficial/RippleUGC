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
import { roadmapStepFieldsArraySchema } from "@/lib/community/roadmap-step-fields";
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
    // Typed input fields — FULL-REPLACE semantics: present entries with an
    // `id` are updated, entries without an `id` are created, and any existing
    // field NOT present in this array is deleted (cascading its responses).
    // Rejected on a LESSON step (checked below, needs the step's stored kind).
    fields: roadmapStepFieldsArraySchema.optional(),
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
  // edit (start-only or end-only) against the stored counterpart. `kind` is
  // needed to reject `fields` on a LESSON step (fields are only ever valid on
  // TODO/MODULE — a PATCH can't change `kind` itself, so the STORED kind is
  // authoritative here).
  const current = await prisma.roadmapStep.findFirst({
    where: { id, roadmap: { brandId: orgId! } },
    select: { id: true, kind: true, dueDayOffset: true, startDayOffset: true },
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

  if (parsed.data.fields && parsed.data.fields.length > 0 && current.kind === "LESSON") {
    return NextResponse.json(
      { error: "Lesson steps can't have input fields" },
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

  // `fields` is a relation, not a scalar column — it's reconciled separately
  // below (full-replace by id) and must never be passed straight into the
  // roadmapStep.update `data` object.
  const { fields, ...scalarPatch } = parsed.data;

  const data = {
    ...scalarPatch,
    // XOR invariant (module vs lesson): attaching a module makes this a MODULE
    // step and clears any lesson link — a PATCH must never leave a LESSON/TODO
    // step also carrying a moduleId (Codex). `moduleId: null` (clear) leaves the
    // kind untouched; the member view falls back to null for an empty target.
    ...(scalarPatch.moduleId != null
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

  // FULL-REPLACE field reconcile by id, VALIDATED (including the IDOR check)
  // BEFORE any write below (fix round 1, verifier finding: a scalar update
  // must never commit ahead of a 400 on the fields payload — a PATCH carrying
  // both must be all-or-nothing). This block only READS
  // (roadmapStepField.findMany) and computes what to delete; it performs no
  // writes itself.
  let toDelete: string[] = [];
  if (fields !== undefined) {
    const existingFields = await prisma.roadmapStepField.findMany({
      where: { stepId: id },
      select: { id: true },
    });
    const existingIds = new Set(existingFields.map((f) => f.id));
    const incomingIds = new Set(fields.filter((f) => f.id).map((f) => f.id!));

    // IDOR: an incoming id not owned by THIS step (another step, possibly in
    // another org entirely) is rejected outright — never silently adopted.
    // This runs BEFORE the transaction below, so a 400 here means ZERO writes
    // anywhere in this PATCH — including the scalar step update.
    for (const f of fields) {
      if (f.id && !existingIds.has(f.id)) {
        return NextResponse.json({ error: "Field not found on this step" }, { status: 400 });
      }
    }

    toDelete = [...existingIds].filter((eid) => !incomingIds.has(eid));
  }

  // ALL validation (scalar schema, day-window, module IDOR, field IDOR) is
  // now complete — everything from here on WRITES, and it all lands in ONE
  // literal $transaction array so a mid-PATCH failure can never partially
  // apply: the scalar step update, the reminder-bookkeeping clear, and the
  // full field reconcile (delete + update + create) are all-or-nothing
  // together. The step update is always element 0.
  const stepUpdateOp = prisma.roadmapStep.update({ where: { id }, data });
  const results = await prisma.$transaction([
    stepUpdateOp,
    // If the deadline moved — the within-week day OR the week itself (both
    // change the absolute due date) — clear the reminder bookkeeping so the
    // cron re-evaluates due/overdue against the NEW date (completedAt is
    // preserved).
    ...(parsed.data.dueDayOffset !== undefined || parsed.data.week !== undefined
      ? [
          prisma.roadmapStepProgress.updateMany({
            where: { stepId: id },
            data: { dueReminderSentAt: null, overdueSentAt: null },
          }),
        ]
      : []),
    ...(toDelete.length > 0
      ? [prisma.roadmapStepField.deleteMany({ where: { id: { in: toDelete } } })]
      : []),
    ...(fields !== undefined
      ? fields.map((f, i) =>
          f.id
            ? prisma.roadmapStepField.update({
                where: { id: f.id },
                data: { label: f.label, type: f.type, required: f.required, mapping: f.mapping, sortOrder: i },
              })
            : prisma.roadmapStepField.create({
                data: {
                  stepId: id,
                  label: f.label,
                  type: f.type,
                  required: f.required,
                  mapping: f.mapping,
                  sortOrder: i,
                },
              }),
        )
      : []),
  ]);
  const step = results[0] as Awaited<typeof stepUpdateOp>;

  // Fresh read (post-commit — reads don't need to be inside the write
  // transaction) so the response reflects the reconciled field set, including
  // real ids for newly-created fields.
  const stepFields =
    fields !== undefined
      ? await prisma.roadmapStepField.findMany({
          where: { stepId: id },
          orderBy: { sortOrder: "asc" },
        })
      : undefined;

  return NextResponse.json({ step: stepFields !== undefined ? { ...step, fields: stepFields } : step });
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
