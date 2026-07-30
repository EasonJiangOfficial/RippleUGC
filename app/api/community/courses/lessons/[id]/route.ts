/**
 * Update / delete a lesson (leader only).
 *  - PATCH  /api/community/courses/lessons/[id]   → title/description/resources/
 *           sortOrder, and any combination of videoPath / pdfPath / textContent
 *  - DELETE /api/community/courses/lessons/[id]   → delete the lesson + its files
 *
 * Ownership: the lesson's module's course must belong to the acting community.
 *
 * MULTI-FORMAT (owner 2026-07-24): the three content columns are INDEPENDENT —
 * a lesson may carry a video and a PDF and text at once. `contentType` is gone
 * from this schema entirely: it is deprecated, and zod strips unknown keys, so a
 * stale client still sending it is simply ignored rather than 400'd. (A request
 * carrying ONLY `contentType` parses to `{}` and correctly 400s "No fields to
 * update".)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { findOwnedLesson, lessonHasContent, resourceSchema } from "@/lib/community/courses";
import { recomputeStepsForAllMembers } from "@/lib/community/roadmap";
import {
  findOwnedOrgResourceIds,
  orgResourceIdsSchema,
  projectAttachedOrgResources,
  replaceLessonOrgResources,
  orgResourceLinksInclude,
} from "@/lib/org/resources";
import { deleteStorageObject } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const patchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10000).nullable().optional(),
    resources: resourceSchema.nullable().optional(),
    // FULL-REPLACE Org Resources library attachments (separate from legacy
    // `resources` JSON of external {label,url} links).
    orgResourceIds: orgResourceIdsSchema.optional(),
    sortOrder: z.number().int().min(0).optional(),
    // Set after the browser PUTs the file to the signed upload URL. Setting one
    // never clears the others — they coexist.
    videoPath: z.string().max(1024).nullable().optional(),
    pdfPath: z.string().max(1024).nullable().optional(),
    textContent: z.string().max(100000).nullable().optional(),
    durationSec: z.number().int().min(0).max(86400).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Whitespace-only text is not content — normalise it to null so `hasText` and
  // every downstream gate agree with what the member would actually see.
  const textContent =
    parsed.data.textContent === undefined
      ? undefined
      : parsed.data.textContent && parsed.data.textContent.trim().length > 0
        ? parsed.data.textContent
        : null;

  // D8, no-regression form: a lesson is ALLOWED to be empty (24 are, in
  // production, and one of the two courses is published — a blanket "must have
  // content" invariant would strand them and break a live course). What is NOT
  // allowed is a mutation that takes a lesson which currently HAS content down
  // to nothing, because that would silently remove it from every member's course
  // tab and unfinishably strand any roadmap step requiring it.
  const next = {
    videoPath: parsed.data.videoPath === undefined ? owned.videoPath : parsed.data.videoPath,
    pdfPath: parsed.data.pdfPath === undefined ? owned.pdfPath : parsed.data.pdfPath,
    textContent: textContent === undefined ? owned.textContent : textContent,
  };
  if (lessonHasContent(owned) && !lessonHasContent(next)) {
    return NextResponse.json(
      {
        error:
          "A lesson must keep at least one of video, PDF or text. Add another format before removing this one.",
        code: "lesson_would_be_empty",
      },
      { status: 400 },
    );
  }

  // Replacing the video or PDF → best-effort delete the old object so we don't
  // orphan it in storage. Runs only AFTER the emptiness check above, so a
  // rejected PATCH never destroys a stored file.
  if (
    parsed.data.videoPath !== undefined &&
    owned.videoPath &&
    owned.videoPath !== parsed.data.videoPath
  ) {
    await deleteStorageObject(owned.videoPath).catch(() => {});
  }
  if (
    parsed.data.pdfPath !== undefined &&
    owned.pdfPath &&
    owned.pdfPath !== parsed.data.pdfPath
  ) {
    await deleteStorageObject(owned.pdfPath).catch(() => {});
  }

  const { orgResourceIds, ...scalarParsed } = parsed.data;

  if (orgResourceIds !== undefined) {
    const ownedResourceIds = await findOwnedOrgResourceIds(orgId!, orgResourceIds);
    if (ownedResourceIds.length !== [...new Set(orgResourceIds)].length) {
      return NextResponse.json(
        { error: "Every attached resource must belong to this organization." },
        { status: 404 },
      );
    }
  }

  const data = {
    ...scalarParsed,
    ...(textContent === undefined ? {} : { textContent }),
    resources: scalarParsed.resources === null ? undefined : scalarParsed.resources,
  };
  // Strip relation-only field so it never hits Prisma update data.
  delete (data as { orgResourceIds?: unknown }).orgResourceIds;

  const lesson = await prisma.lesson.update({ where: { id }, data });

  if (orgResourceIds !== undefined) {
    await replaceLessonOrgResources(id, [...new Set(orgResourceIds)]);
  }

  const links =
    orgResourceIds !== undefined
      ? await prisma.lessonOrgResource.findMany({
          where: { lessonId: id },
          ...orgResourceLinksInclude,
        })
      : undefined;
  const orgResources =
    links !== undefined
      ? await projectAttachedOrgResources(links, { sign: false })
      : undefined;

  return NextResponse.json({
    lesson: {
      ...lesson,
      ...(orgResources !== undefined ? { orgResources } : {}),
    },
  });
}

export const PATCH = withJsonErrorBoundary("community/courses/lessons/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  // Capture the roadmap steps that REQUIRE this lesson BEFORE deleting it — the
  // join rows cascade away with the lesson, so afterwards there is no way to
  // find them. Deleting a lesson never deletes a step (D6): the step survives
  // with one fewer requirement.
  const affectedSteps = await prisma.roadmapStepLesson.findMany({
    where: { lessonId: id },
    select: { stepId: true },
  });
  const affectedStepIds = [...new Set(affectedSteps.map((s) => s.stepId))];

  // Recompute BEFORE the destructive write, treating this lesson as already
  // gone. Members who had already finished everything that REMAINS on those
  // steps would otherwise be stranded forever: their finish events fired in the
  // past and never retry.
  //
  // The ordering is the point. Recomputing AFTER the delete leaves a window
  // where the join rows are gone, the affected step ids exist only in this
  // request's memory, and a thrown recompute strands those members with no way
  // to recover the list. Running first means a failure aborts the whole DELETE
  // with nothing destroyed and the operation simply retryable.
  //
  // The residual risk is the mirror image and it is the better one to hold: if
  // the delete below fails after this succeeded, some members hold a completion
  // for a step whose requirements did not actually shrink. That is a monotonic,
  // leader-intended over-credit that the retried DELETE reconciles — strictly
  // preferable to a silent, permanent under-credit nobody can find.
  //
  // (A step left with ZERO lessons is not mass-completed — it becomes manually
  // checkable instead; see recomputeStepsForAllMembers.)
  await recomputeStepsForAllMembers(affectedStepIds, new Date(), [id]);

  if (owned.videoPath) await deleteStorageObject(owned.videoPath).catch(() => {});
  if (owned.pdfPath) await deleteStorageObject(owned.pdfPath).catch(() => {});
  await prisma.lesson.delete({ where: { id } });

  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("community/courses/lessons/[id] DELETE", deleteHandler);
