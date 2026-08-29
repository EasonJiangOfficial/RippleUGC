/**
 * Update / delete a lesson (leader only).
 *  - PATCH  /api/community/courses/lessons/[id]   → title/description/resources/
 *           sortOrder, and any combination of videoPath / pdfPath / textContent
 *  - DELETE /api/community/courses/lessons/[id]   → delete the lesson + its files
 *
 * Ownership: the lesson's module's course must belong to the acting community.
 *
 * TRANSCODING (2026-08-02): attaching a NEW `videoPath` here is what enqueues a
 * server-side transcode to a web-sane rendition, and what invalidates the
 * previous video's rendition (row column + S3 object). This route is the single
 * convergence point of both upload paths, so it is the only hook needed.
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
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { findOwnedLesson, lessonHasContent, resourceSchema } from "@/lib/community/courses";
import { recomputeStepsForAllMembers } from "@/lib/community/roadmap";
import {
  findOwnedOrgResourceIds,
  orgResourceIdsSchema,
  projectAttachedOrgResources,
  orgResourceLinksInclude,
} from "@/lib/org/resources";
import { deleteStorageObject } from "@/lib/storage";
import { isLessonUploadPath, lessonUploadPrefix } from "@/lib/community/lesson-upload-limits";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  lessonRenditionPath,
  shouldEnqueueLessonTranscode,
} from "@/lib/community/lesson-transcode";
import { enqueueLessonTranscode } from "@/lib/queue";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { navFeatureKeyForCourseKind } from "@/lib/community/course-kind";

/**
 * May THIS lesson's handlers destroy this stored key?
 *
 * The writers are guarded now, but the two delete paths in this file act on
 * keys read off the ROW, and a row is not a promise. A row written before the
 * PATCH guard landed, restored from a backup, or produced by some future writer
 * that forgets, can name an object this lesson never owned — and every org
 * shares one bucket, so obeying it would mean deleting someone else's object
 * with no way back. Refusing is strictly safer than obeying: the worst case is
 * an orphan that bills, which is money; the alternative is another org's data,
 * which is gone.
 *
 * The PREFIX, not `isLessonUploadPath`: the transcoded web rendition is a
 * legitimate key that deliberately does not match that predicate's
 * `<uuid>.<ext>` shape (see `lessonRenditionPath`) while living under the same
 * prefix. The prefix is the invariant every legitimate key of this lesson
 * shares, and no foreign key can.
 */
function isOwnLessonStorageKey(path: string, orgId: string, lessonId: string): boolean {
  return path.startsWith(lessonUploadPrefix(orgId, lessonId));
}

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
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.module.course.kind));
  if (disabled) return disabled;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // ─── THE KEY OWNERSHIP CHECK ───────────────────────────────────────────────
  // `videoPath` / `pdfPath` arrive as free-form strings from the client, and
  // everything downstream treats whatever lands in these columns as an S3 key
  // this org is entitled to: `play/route.ts` SIGNS it for every member, and the
  // stale-path sweep at the bottom of this handler DELETES it. Every org shares
  // one bucket, so an unvalidated key here was a cross-tenant read AND an
  // unrecoverable cross-tenant delete, available to any community leader.
  //
  // THIS IS THE SAME CHECK THE THREE MULTIPART ROUTES ALREADY MAKE (sign,
  // complete, abort). PATCH is the fourth door onto the same write and it was
  // the one without a lock: a guard that only some writers call is not a guard.
  // Any future route that puts a storage key on a row must call this too —
  // `__tests__/security/storage-key-writers-guard.test.ts` fails if one does
  // not.
  //
  // Same 403 / "Invalid upload path" shape as those routes on purpose: a
  // differing status or message is itself information an attacker can probe.
  // `null` is not a path — it is "clear this slot" — and is checked separately
  // above by the emptiness gate.
  for (const candidate of [parsed.data.videoPath, parsed.data.pdfPath]) {
    if (candidate != null && !isLessonUploadPath(candidate, orgId!, id)) {
      return NextResponse.json({ error: "Invalid upload path" }, { status: 403 });
    }
  }

  // Whitespace-only text is not content — normalise it to null so `hasText` and
  // every downstream gate agree with what the member would actually see.
  const textContent =
    parsed.data.textContent === undefined
      ? undefined
      : parsed.data.textContent && parsed.data.textContent.trim().length > 0
        ? parsed.data.textContent
        : null;

  // Full-replace Org Resources attachments — IDOR/ownership guard. This MUST
  // run before BOTH the D8 emptiness check below and the storage deletes
  // further down: a stale or cross-tenant resource id 404s here, before this
  // request destroys anything or writes anything (defect 1 fix, 2026-07-29 —
  // this guard used to run AFTER the video/pdf deletes, so a rejected PATCH
  // could still permanently orphan the lesson's previous file). A stale id is
  // also reachable non-maliciously: a resource deleted from the library
  // between the picker loading and the leader saving.
  let requestedOrgResourceIds: string[] | undefined;
  if (parsed.data.orgResourceIds !== undefined) {
    const requested = [...new Set(parsed.data.orgResourceIds)];
    const ownedResourceIds = await findOwnedOrgResourceIds(orgId!, requested);
    if (ownedResourceIds.length !== requested.length) {
      return NextResponse.json(
        { error: "Every attached resource must belong to this organization." },
        { status: 404 },
      );
    }
    requestedOrgResourceIds = requested;
  }

  // D8, no-regression form: a lesson is ALLOWED to be empty (24 are, in
  // production, and one of the two courses is published — a blanket "must have
  // content" invariant would strand them and break a live course). What is NOT
  // allowed is a mutation that takes a lesson which currently HAS content down
  // to nothing, because that would silently remove it from every member's course
  // tab and unfinishably strand any roadmap step requiring it. An attached Org
  // Resources library item counts as content too (defect 3 fix, 2026-07-29 —
  // see `lessonHasContent` in lib/community/courses.ts), so "next" below uses
  // the VALIDATED attachment count from the guard above (or the lesson's
  // current attachment count, when this PATCH doesn't touch attachments at
  // all) — never the raw, unvalidated request body.
  const nextOrgResourceCount =
    requestedOrgResourceIds !== undefined
      ? requestedOrgResourceIds.length
      : owned._count.orgResources;
  const next = {
    videoPath: parsed.data.videoPath === undefined ? owned.videoPath : parsed.data.videoPath,
    pdfPath: parsed.data.pdfPath === undefined ? owned.pdfPath : parsed.data.pdfPath,
    textContent: textContent === undefined ? owned.textContent : textContent,
    hasOrgResources: nextOrgResourceCount > 0,
  };
  if (
    lessonHasContent({ ...owned, hasOrgResources: owned._count.orgResources > 0 }) &&
    !lessonHasContent(next)
  ) {
    return NextResponse.json(
      {
        error:
          "A lesson must keep at least one of video, PDF, text or an attached resource. Add another before removing this one.",
        code: "lesson_would_be_empty",
      },
      { status: 400 },
    );
  }

  // Replacing the video or PDF → the OLD object becomes garbage and we want it
  // gone. Only PLAN that here; the deletes themselves happen after the commit
  // below.
  //
  // They used to run right here, before the write transaction — which put the
  // one IRREVERSIBLE step of this handler OUTSIDE the atomic unit and made the
  // "nothing partially applies" claim false in the worst direction (defect B1,
  // 2026-07-30). Concretely: a lesson points at `old.mp4`; a valid PATCH asks
  // for `new.mp4` plus resource R; `old.mp4` is deleted; R is concurrently
  // removed from the library so the attachment upsert fails its FK; the
  // transaction rolls back and the caller gets a 500 — but the lesson row still
  // says `old.mp4` and those bytes no longer exist anywhere. Retrying cannot
  // recover them. Deferring past the commit inverts the residual to the benign
  // direction: at worst an orphaned object nobody references.
  const staleStoragePaths: string[] = [];
  if (
    parsed.data.videoPath !== undefined &&
    owned.videoPath &&
    owned.videoPath !== parsed.data.videoPath
  ) {
    staleStoragePaths.push(owned.videoPath);
    // The old video's WEB RENDITION is garbage for exactly the same reason, and
    // it is named DERIVABLY (`lessonRenditionPath`) rather than read off the
    // row on purpose: a transcode job that lands between this handler's read of
    // `owned` and its write would leave a rendition the row-read never saw, and
    // that object would then bill forever with nothing referencing it. Deriving
    // the key from the OLD video path catches it either way. A delete of a
    // rendition that was never produced is a no-op 204 from S3.
    staleStoragePaths.push(lessonRenditionPath(owned.videoPath));
  }
  if (
    parsed.data.pdfPath !== undefined &&
    owned.pdfPath &&
    owned.pdfPath !== parsed.data.pdfPath
  ) {
    staleStoragePaths.push(owned.pdfPath);
  }

  // ─── Lesson video transcoding ──────────────────────────────────────────────
  // THIS is the hook, and it is here rather than in the upload routes because
  // this PATCH is the single point BOTH upload paths converge on: the single
  // presigned PUT and the multipart create/sign/complete flow each end with the
  // browser PATCHing the finished key onto the lesson. `.../multipart/complete`
  // deliberately does not write `videoPath` (see its docblock), so hooking
  // there would enqueue a job for a video the lesson does not yet have — and
  // would miss the small-file path entirely.
  //
  // A video is only "new" when the path actually changed; re-saving a lesson
  // with the same video must not re-transcode it (idempotency layer one).
  const attachesNewVideo = shouldEnqueueLessonTranscode({
    nextVideoPath: parsed.data.videoPath,
    currentVideoPath: owned.videoPath,
  });
  // Whenever the video slot is touched at all, the OLD rendition stops being a
  // valid answer for this lesson. Clearing the column in the SAME transaction as
  // the video swap is what guarantees a student can never be handed the
  // previous video's footage: playback keys off this column alone.
  const videoSlotTouched =
    parsed.data.videoPath !== undefined &&
    parsed.data.videoPath !== owned.videoPath;

  const { orgResourceIds: _orgResourceIds, ...scalarParsed } = parsed.data;
  const data = {
    ...scalarParsed,
    ...(textContent === undefined ? {} : { textContent }),
    resources: scalarParsed.resources === null ? undefined : scalarParsed.resources,
    ...(videoSlotTouched
      ? {
          videoRenditionPath: null,
          // PENDING for a new video, back to NULL ("never considered") when the
          // video is being REMOVED — a lesson with no video has no transcode.
          videoTranscodeStatus: attachesNewVideo
            ? ("PENDING" as const)
            : null,
        }
      : {}),
  };

  // Everything from here on WRITES. Fold the scalar lesson update and the
  // org-resource join reconcile into ONE literal `$transaction` array (defect
  // 2 fix, 2026-07-29) so a mid-PATCH failure can never partially apply — the
  // reproduced bug was the lesson rename committing while the join reconcile
  // that followed it failed, leaving the client seeing a 500 for a write that
  // had actually landed. Mirrors the shape in
  // app/api/community/roadmap/steps/[id]/route.ts (see its "literal
  // `$transaction` array" comment). The join statements are rebuilt inline
  // rather than calling `replaceLessonOrgResources` (lib/org/resources.ts,
  // owned by a different agent's branch) because that helper opens its OWN
  // `$transaction` internally — nesting it here would not compose into one
  // atomic write.
  //
  // The removal is expressed as a SET PREDICATE the database evaluates inside
  // the transaction — "every join for this lesson that is not in the requested
  // set" — rather than as a client-side diff of a snapshot (defect B7,
  // 2026-07-30). The old shape pre-read `lessonOrgResource` OUTSIDE the
  // transaction and deleted exactly the ids that read returned, so a join
  // inserted between the read and the commit was in NEITHER set: a "full
  // replace" quietly left the lesson carrying an attachment the leader never
  // selected, and the fresh read below then echoed it back as if it had been
  // requested. `notIn` closes that with one fewer round trip; there is no
  // snapshot left to go stale.
  const lessonUpdateOp = prisma.lesson.update({ where: { id }, data });
  const results = await prisma.$transaction([
    lessonUpdateOp,
    ...(requestedOrgResourceIds !== undefined
      ? [
          prisma.lessonOrgResource.deleteMany({
            where: {
              lessonId: id,
              // An empty request means "detach everything" — spelled out rather
              // than relying on how `notIn: []` happens to compile.
              ...(requestedOrgResourceIds.length > 0
                ? { resourceId: { notIn: requestedOrgResourceIds } }
                : {}),
            },
          }),
        ]
      : []),
    // Upsert, not create: re-sending an already-linked resource must RENUMBER
    // it, not collide with the [lessonId, resourceId] unique index.
    ...(requestedOrgResourceIds ?? []).map((resourceId, i) =>
      prisma.lessonOrgResource.upsert({
        where: { lessonId_resourceId: { lessonId: id, resourceId } },
        update: { sortOrder: i },
        create: { lessonId: id, resourceId, sortOrder: i },
      }),
    ),
  ]);
  const lesson = results[0] as Awaited<typeof lessonUpdateOp>;

  // COMMITTED. Only now is it safe to destroy the replaced objects — see the
  // `staleStoragePaths` comment above. Best-effort: a dead S3 must not fail a
  // PATCH that already landed, so a failure here leaves an orphan (logged by
  // nothing worse than the object's own absence of references) rather than a
  // row pointing at bytes that are gone.
  //
  // Filtered by `isOwnLessonStorageKey`: these came off the ROW, not the
  // request, and a poisoned row must not turn a perfectly legitimate save into
  // a delete of someone else's object. See that helper's docblock.
  for (const path of staleStoragePaths) {
    if (!isOwnLessonStorageKey(path, orgId!, id)) continue;
    await deleteStorageObject(path).catch(() => {});
  }

  // COMMITTED, so the row now says PENDING and points at the new video — only
  // now is it meaningful to ask a worker to transcode it. Enqueuing BEFORE the
  // commit could hand the worker a lesson whose `videoPath` still holds the old
  // key, and its conditional adopt would (correctly) discard the result.
  //
  // Fire-and-forget and bounded: `enqueueLessonTranscode` never throws and
  // never waits more than a second, because a Redis outage must not fail a
  // leader's lesson save. The cost of a dropped enqueue is that the row sits at
  // PENDING and the lesson serves its original — i.e. exactly today's
  // behaviour — and scripts/enqueue-lesson-transcodes.ts re-enqueues it.
  //
  // The boolean is NOT discarded. `false` means Redis never confirmed the job,
  // and the DB cannot tell you that: a dropped enqueue and a queued-but-not-yet
  // -picked-up job leave the row at exactly the same `PENDING`. Without this
  // line the only symptom is a lesson that stays PENDING forever with nothing
  // to correlate it to. Logged, never thrown — the PATCH already committed and
  // the save is what the leader asked for.
  if (attachesNewVideo && parsed.data.videoPath) {
    const queued = await enqueueLessonTranscode({
      lessonId: id,
      videoPath: parsed.data.videoPath,
    });
    if (!queued) {
      console.warn(
        `[lesson-transcode] enqueue UNCONFIRMED for lesson ${id} (${parsed.data.videoPath}) — the lesson saved and plays from its original, but no worker may ever transcode it; scripts/enqueue-lesson-transcodes.ts is the recovery path`,
      );
    }
  }

  // Fresh read, post-commit (reads don't need to be inside the write
  // transaction) — only when this PATCH actually touched attachments.
  const links =
    requestedOrgResourceIds !== undefined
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

export const PATCH = routeHandler("community/courses/lessons/[id] PATCH", patchHandler);

async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const { id } = await params;

  const owned = await findOwnedLesson(orgId!, id);
  if (!owned) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  // The nav key FOLLOWS THE ROW'S KIND, and so this guard has to run AFTER
  // the ownership lookup that tells us the kind. Recorded calls is a Course
  // twin with its own nav row and its own toggle: hard-coding "course" here
  // both left Recorded calls open when it was switched off, and locked
  // Recorded calls out when Course was switched off.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(owned.module.course.kind));
  if (disabled) return disabled;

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

  // Both slots are gated on `isOwnLessonStorageKey` for the same reason as the
  // PATCH sweep above: deleting a lesson may only ever destroy objects that
  // lesson provably owns. A key the row names but this lesson's prefix does not
  // cover belongs to somebody else — leave it, and let the row go.
  if (owned.videoPath && isOwnLessonStorageKey(owned.videoPath, orgId!, id)) {
    await deleteStorageObject(owned.videoPath).catch(() => {});
    // …and its web rendition. Derived from the source key rather than read off
    // the row for the same reason as the PATCH path above: an in-flight
    // transcode that lands between the read and this delete would otherwise
    // leave an object nothing references and nothing ever reaps.
    await deleteStorageObject(lessonRenditionPath(owned.videoPath)).catch(
      () => {},
    );
  }
  if (owned.pdfPath && isOwnLessonStorageKey(owned.pdfPath, orgId!, id)) {
    await deleteStorageObject(owned.pdfPath).catch(() => {});
  }
  await prisma.lesson.delete({ where: { id } });

  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("community/courses/lessons/[id] DELETE", deleteHandler);
