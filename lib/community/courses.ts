/**
 * Community Courses data layer.
 *
 * Course → Module → Lesson, scoped to a COMMUNITY org by `brandId`. Every
 * mutation a leader makes is ownership-checked by chaining the where clause up
 * to the owning community (a leader of community A can never touch community B's
 * content), so the route handlers stay thin. Member-facing reads only ever see
 * PUBLISHED courses. See docs/plans/community-courses-roadmap.md.
 *
 * MULTI-FORMAT LESSONS (owner 2026-07-24)
 * ---------------------------------------
 * A lesson is no longer ONE of video/PDF/text. It may carry ANY COMBINATION of
 * the three — all three, two, or one. `Lesson.contentType` is DEPRECATED and is
 * neither read nor written anywhere in the application any more; presence is
 * derived from the content columns via `lessonHasContent()` and projected as
 * hasVideo/hasPdf/hasText.
 *
 * EXPLICIT COMPLETION (owner 2026-07-24)
 * --------------------------------------
 * Watch progress no longer completes anything. The member presses Finish, and
 * `LessonProgress.watchedAt` records that press. When a lesson has a video AT
 * ALL, the Finish affordance is gated on the video reaching its END — see
 * `canFinishLesson()`, which is the SINGLE server-side implementation of that
 * rule (the member course tree and the finish route both call it, so the UI can
 * never be the only thing enforcing it).
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import {
  orgResourceLinksInclude,
  projectAttachedOrgResources,
} from "@/lib/org/resources";
import {
  skipLessonVideoFinishGate,
  type CourseKind,
} from "@/lib/community/course-kind";

/** Lesson resource links ([{label, url}]) — shared by the lesson create/update routes. */
export const resourceSchema = z
  .array(z.object({ label: z.string().min(1).max(120), url: z.string().url().max(2048) }))
  .max(20);

/**
 * Slack for a video counting as "reached the end", in seconds.
 *
 * Needed because the two numbers being compared come from different places and
 * neither is exact: `durationSec` is rounded from the browser's
 * `HTMLMediaElement.duration` at upload time, while the playhead arrives via
 * `timeupdate` pings that stop a fraction of a second short of the true end.
 * Without slack a member who genuinely watched the whole video could never
 * finish it.
 */
export const VIDEO_END_TOLERANCE_SEC = 2;

/** The raw content columns that decide whether a lesson has anything in it. */
export interface LessonContentColumns {
  videoPath: string | null;
  pdfPath: string | null;
  textContent: string | null;
  /**
   * Whether the lesson has at least one Org Resources library attachment.
   * OPTIONAL and defaults to falsy — added 2026-07-29 (defect 3) so a lesson
   * whose ONLY content is a library-resource attachment counts as having
   * content, same as video/PDF/text. A leader who attaches a resource has
   * unambiguously put something in the lesson for members to see; treating
   * that as "empty" made it silently invisible in the member course tab, the
   * builder's `isEmpty` flag, and the roadmap's linkable-lesson set. Callers
   * that don't track attachments (or that only ever query truly
   * attachment-free rows) can omit this field entirely — omitted/false is
   * identical to the pre-2026-07-29 behavior.
   */
  hasOrgResources?: boolean;
}

/** Derived, deprecation-free description of what a lesson actually contains. */
export interface LessonContentFlags {
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
}

/** What a lesson contains, derived from storage — never from `contentType`. */
export function lessonContentFlags(lesson: LessonContentColumns): LessonContentFlags {
  return {
    hasVideo: !!lesson.videoPath,
    hasPdf: !!lesson.pdfPath,
    // Whitespace-only text is NOT content — otherwise a stray newline would let
    // an otherwise-empty lesson pass every "has content" gate below.
    hasText: !!lesson.textContent && lesson.textContent.trim().length > 0,
  };
}

/**
 * D8 choke point: does this lesson have ANY content at all?
 *
 * This ONE predicate is the whole server-side enforcement of "a lesson must have
 * at least one content type", applied at three call sites rather than as a
 * blanket invariant:
 *   1. `getPublishedCoursesForMember` — an empty lesson is never member-visible.
 *   2. the roadmap step create/update routes — an empty lesson can never be
 *      LINKED to a roadmap step (it would be unfinishable, stranding the step).
 *   3. `PATCH /api/community/courses/lessons/[id]` — a mutation may never take a
 *      lesson that HAS content down to zero content (no-regression rule).
 *
 * Deliberately NOT enforced as a create-time or publish-time invariant: 25 of the
 * 36 lessons in production are empty today (re-counted 2026-07-26) and one of the
 * two courses is published, so a blanket rejection (or a publish-time block) would
 * strand real rows and break a live course. A lesson is allowed to be empty; it is
 * simply invisible and unlinkable until the leader puts something in it.
 *
 * An attached Org Resources library item ALSO counts as content (2026-07-29,
 * defect 3) — see `LessonContentColumns.hasOrgResources`. A lesson a leader
 * built around nothing but a library PDF/video/link is exactly as real as one
 * built around an uploaded video, and must be visible/finishable/linkable the
 * same way.
 */
export function lessonHasContent(lesson: LessonContentColumns): boolean {
  const f = lessonContentFlags(lesson);
  return f.hasVideo || f.hasPdf || f.hasText || !!lesson.hasOrgResources;
}

/** A member's stored state for one lesson (the subset the finish gate needs). */
export interface LessonProgressState {
  finished: boolean;
  lastPositionSec: number;
  maxPositionSec: number;
  /** When the row was last written — the anchor for the wall-clock rule below.
   *  Absent/null means "no row yet" (this is the member's first ping). */
  updatedAt?: Date | null;
}

export const EMPTY_LESSON_PROGRESS: LessonProgressState = {
  finished: false,
  lastPositionSec: 0,
  maxPositionSec: 0,
  updatedAt: null,
};

/**
 * How much faster than real time the playhead may legitimately advance.
 *
 * Players offer speed controls (2x is the common maximum), and pings arrive with
 * network jitter, so the playhead genuinely CAN outrun the wall clock. 2.5x
 * covers 2x playback with headroom without handing out a large free allowance.
 */
export const MAX_PLAYBACK_RATE = 2.5;

/**
 * How far the high-water mark may jump on the member's VERY FIRST ping, when
 * there is no prior timestamp to measure elapsed time against. Small enough that
 * a single fabricated ping can't unlock anything but the shortest clip.
 *
 * COUPLED TO THE PLAYER'S FIRST PING — do not read this constant in isolation.
 * Whatever playhead the first ping reports is clamped to this value, and the
 * difference is banked NOWHERE: from then on the mark only recovers
 * (MAX_PLAYBACK_RATE - 1) = 1.5 seconds of the shortfall per second of 1x
 * playback. So if the player's first ping arrives at playhead P, the member is
 * P - 10 seconds behind and needs (P - 10) / 1.5 further seconds of video to
 * catch up. A player that withheld its first ping until playhead 15 (the
 * throttle interval) therefore made every video roughly 13-18 seconds long
 * UNFINISHABLE on a first watch, no matter how honestly it was watched — the
 * video ended before the deficit cleared. Fixed on the client, which now sends
 * an unthrottled ANCHOR ping the moment playback starts
 * (components/community/MemberCourseView.tsx). The server rule is unchanged and
 * deliberately so: there is no evidence here that the first P seconds elapsed,
 * and inventing some would hand back the fabricated-playhead bypass this whole
 * mechanism exists to close.
 *
 * If the player's ping cadence is ever changed, re-check that boundary — the
 * ping-schedule tests in
 * app/api/community/courses/lessons/[id]/__tests__/finish-gate-bypass.test.ts
 * pin it.
 */
export const INITIAL_MAX_POSITION_SEC = 10;

/**
 * The furthest `maxPositionSec` may legally reach on this write.
 *
 * WHY THIS EXISTS: the playhead is reported by the browser, so it is entirely
 * client-asserted. Without this, one `POST .../progress {positionSec: 86400}`
 * followed by one `POST .../finish` would finish any video instantly — the
 * finish route's gate would be consulting evidence the same untrusted client
 * wrote a request earlier. Anchoring the advance to the SERVER clock means
 * reaching the end of an N-second video takes at least N / MAX_PLAYBACK_RATE
 * seconds of real time, regardless of what the client claims.
 *
 * Note what this does NOT do: it cannot tell watching from waiting. A caller
 * willing to sit through N / 2.5 seconds and then ping can still mark a video
 * finished without playing it. That is inherent — the server observes timestamps,
 * not eyeballs — and closing it further would need DRM-grade measures the owner
 * did not ask for. The honest claim is "you must wait it out", not "you must
 * watch it". See the header of the progress route.
 *
 * Deliberately NO carve-out for forward seeking: skipping ahead is precisely the
 * behaviour the owner's rule exists to prevent.
 */
export function allowedMaxPosition(
  progress: LessonProgressState,
  durationSec: number | null,
  now: Date = new Date(),
): number {
  // A video can never require more than its own length (+ the rounding
  // tolerance), so bound every branch by that — it also stops an absurd claim
  // like 86400 from being stored on a 100-second lesson.
  const ceiling =
    durationSec && durationSec > 0
      ? durationSec + VIDEO_END_TOLERANCE_SEC
      : Number.POSITIVE_INFINITY;

  if (!progress.updatedAt) {
    return Math.min(INITIAL_MAX_POSITION_SEC, ceiling);
  }
  const elapsedSec = Math.max(0, (now.getTime() - progress.updatedAt.getTime()) / 1000);
  // Rate-based only — NO per-ping additive slack. An additive bonus would
  // accumulate: a burst of N cheap pings would mint N times the allowance and
  // hand back the very bypass this function exists to close. The 2.5x multiplier
  // IS the jitter allowance.
  return Math.min(progress.maxPositionSec + elapsedSec * MAX_PLAYBACK_RATE, ceiling);
}

/**
 * D2: may this member press Finish on this lesson yet?
 *
 * THE RULE: **if the lesson has a video at all, the video gate governs** —
 * regardless of what else the lesson also contains. A lesson with only a PDF
 * and/or text is finishable immediately. This is the strictest reading and the
 * only one that can't be gamed by adding a text block to skip the video.
 *
 * Already-finished always returns true: the gate must never RETRACT a completion
 * (see D3 — every pre-existing `watchedAt` row stays finished forever, even
 * though those rows have `maxPositionSec = 0` after the backfill).
 *
 * WHAT THIS ACTUALLY ENFORCES — read this before trusting it. The function is
 * pure: it judges `maxPositionSec`, which is written by the progress route from
 * a CLIENT-SUPPLIED playhead. It is therefore not tamper-proof, and this
 * function alone proves nothing about whether a video was watched. What makes
 * the gate meaningful is `allowedMaxPosition` above, which stops that number
 * advancing faster than the server's own clock — so finishing an N-second video
 * takes at least N / MAX_PLAYBACK_RATE seconds of real time. A caller willing to
 * wait that long can still finish without watching. Treat the guarantee as
 * "cannot be skipped instantly", NOT "cannot be faked".
 *
 * ⛔ NO DURATION ⇒ NOT FINISHABLE (onboarding-07, 2026-09-06). This branch used
 * to fall back to `maxPositionSec > 0` — "at least one non-zero playhead ping",
 * argued as weak-but-better-than-nothing. It is not better than nothing: it is a
 * gate that reports itself as ON and asks for ONE request. Measured on lane
 * `ripplev2_qa_onboarding` with the step lesson's `durationSec` set to NULL, a
 * single POST `{"positionSec":1}` followed by POST finish returned
 * `{"finished":true}` on a mandatory step video of any length. The owner's rule
 * of 2026-09-04 is *"Make it mandatory for them to watch it … If it just reaches
 * the end then you can just complete the video"*, and a lesson with no
 * denominator cannot answer "did it reach the end". The honest answer to a
 * question the server cannot ask is no.
 *
 * The old docblock's own defence of the fallback — an upload whose browser never
 * reported a duration "would otherwise be permanently unfinishable" — is the
 * real cost, and it is paid in two places, both with a remedy that is NOT a
 * creator waiting forever:
 *   · community courses — the leader owns the lesson and can set the duration
 *     (`PATCH /api/community/courses/lessons/[id]`, `durationSec` is in its
 *     schema). A lesson whose duration the browser could not read is usually one
 *     the browser cannot play either (HEVC), so "unfinishable" and "unplayable"
 *     are the same row, and the fix is the same fix;
 *   · the creator roadmap — a wall there locks the whole product, so it is
 *     closed one level up instead: `pruneUnresolvableLessons`
 *     (lib/creator/onboarding-roadmap.ts) drops an unmeasurable lesson BEFORE
 *     the build, exactly as it drops a deleted one, so the step never asserts
 *     `required: true` for a video this function can only refuse.
 *
 * The producer that made this reachable in bulk — `scripts/attach-onboarding-videos.mts`
 * writing `probeDurationSec()`'s null unconditionally, including over a good
 * value on a re-run — already refuses instead.
 */
export function canFinishLesson(
  lesson: LessonContentColumns & { durationSec: number | null },
  progress: LessonProgressState = EMPTY_LESSON_PROGRESS,
): boolean {
  if (progress.finished) return true;
  if (!lessonHasContent(lesson)) return false;

  const { hasVideo } = lessonContentFlags(lesson);
  if (!hasVideo) return true; // PDF, text and/or an attached resource only → finishable immediately

  // No denominator ⇒ the end cannot be proven ⇒ no finish. See the docblock.
  if (!lesson.durationSec || lesson.durationSec <= 0) return false;
  return progress.maxPositionSec >= lesson.durationSec - VIDEO_END_TOLERANCE_SEC;
}

/**
 * THE canonical display order for modules and lessons — every read path uses
 * these, so "what the leader drags" and "what the member sees" cannot drift.
 *
 * `sortOrder` alone is NOT deterministic. It defaults to 0, and production rows
 * predate the reorder feature entirely, so ties are the NORM rather than an edge
 * case: every module/lesson created before `nextModuleSortOrder` /
 * `nextLessonSortOrder` existed shares sortOrder 0. Postgres is free to return
 * tied rows in any order, and it does — the same course could render in a
 * different order on two consecutive loads, and a drag computed against one of
 * those renderings would persist an order the leader never saw.
 *
 * The trailing keys make the order total. `id` is a cuid, which is monotonic in
 * creation time, so a tie falls back to creation order — the same thing the
 * append-to-the-end create path would have produced. `CourseModule` has no
 * `createdAt` column (Lesson does), which is exactly why modules tie-break on
 * `id` alone; adding one would need a migration and buys nothing over the cuid.
 *
 * Mirrors `roadmap.ts`'s `[{ week }, { sortOrder }, { id }]`.
 */
export const MODULE_ORDER_BY = [{ sortOrder: "asc" }, { id: "asc" }] satisfies {
  sortOrder?: "asc";
  id?: "asc";
}[];

export const LESSON_ORDER_BY = [
  { sortOrder: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies { sortOrder?: "asc"; createdAt?: "asc"; id?: "asc" }[];

/** Lesson fields safe to return to a leader (NEVER the raw videoPath to members). */
const LESSON_SELECT = {
  id: true,
  title: true,
  description: true,
  videoPath: true,
  pdfPath: true,
  textContent: true,
  durationSec: true,
  resources: true,
  sortOrder: true,
} as const;

/**
 * Full course tree for the leader builder (includes unpublished).
 *
 * The leader DOES see the raw storage paths (they own the content) plus the
 * derived hasVideo/hasPdf/hasText flags, so the builder can render one
 * independent slot per format instead of a mutually-exclusive type switch.
 */
export async function getCoursesForLeader(
  brandId: string,
  kind: CourseKind = "COURSE",
) {
  const courses = await prisma.course.findMany({
    where: { brandId, kind },
    orderBy: { createdAt: "asc" },
    include: {
      modules: {
        orderBy: MODULE_ORDER_BY,
        include: {
          lessons: {
            orderBy: LESSON_ORDER_BY,
            select: {
              ...LESSON_SELECT,
              orgResources: orgResourceLinksInclude,
            },
          },
        },
      },
    },
  });

  return Promise.all(
    courses.map(async (c) => ({
      ...c,
      modules: await Promise.all(
        c.modules.map(async (m) => ({
          ...m,
          lessons: await Promise.all(
            m.lessons.map(async (l) => {
              const { orgResources: links, ...rest } = l;
              return {
                ...rest,
                ...lessonContentFlags(rest),
                // Surfaced so the builder can warn that this lesson is invisible to
                // members and unlinkable from the roadmap until it gets content.
                // An attached library resource counts as content (defect 3) — a
                // lesson built around nothing but a picker attachment is not empty.
                isEmpty: !lessonHasContent({ ...rest, hasOrgResources: links.length > 0 }),
                orgResources: await projectAttachedOrgResources(links, { sign: false }),
              };
            }),
          ),
        })),
      ),
    })),
  );
}

/**
 * Published course tree for a MEMBER (Whop-style viewer). Strips the raw storage
 * paths — members get signed URLs instead — and exposes, per lesson:
 *   - `hasVideo` / `hasPdf` / `hasText` — ALL independently true-able, so the
 *     viewer renders every format the lesson carries rather than switching,
 *   - `textContent` (inline body when the lesson has one),
 *   - `videoUrl` / `pdfUrl` (short-lived signed URLs, signed INDEPENDENTLY),
 *   - `finished` / `canFinish` / `lastPositionSec` / `maxPositionSec` — the
 *     explicit-completion state for this viewer.
 *
 * EMPTY LESSONS ARE OMITTED (D8): a lesson with no video, no PDF, no text and no
 * attached Org Resources library item is never member-visible. 24 such rows
 * exist in production; showing them would render dead entries a member could
 * never finish.
 *
 * Signing is best-effort + parallel; a failure just yields a null URL (the view
 * falls back to an icon tile / the /play route). `viewerId` is optional so an
 * unauthenticated/anonymous preview still renders (no progress flags).
 */
export async function getPublishedCoursesForMember(
  brandId: string,
  viewerId?: string,
  kind: CourseKind = "COURSE",
) {
  const courses = await prisma.course.findMany({
    where: { brandId, published: true, kind },
    orderBy: { createdAt: "asc" },
    include: {
      modules: {
        orderBy: MODULE_ORDER_BY,
        include: {
          lessons: {
            orderBy: LESSON_ORDER_BY,
            select: {
              id: true,
              title: true,
              description: true,
              durationSec: true,
              resources: true,
              sortOrder: true,
              videoPath: true,
              pdfPath: true,
              textContent: true,
              orgResources: orgResourceLinksInclude,
            },
          },
        },
      },
    },
  });

  // D8: drop empty lessons before anything else, so they are neither signed,
  // nor counted, nor returned. An attached Org Resources library item counts
  // as content (defect 3) — otherwise a lesson whose only content is a
  // library attachment would silently vanish from the course tab even though
  // the leader visibly attached something to it.
  const visible = courses.map((c) => ({
    ...c,
    modules: c.modules.map((m) => ({
      ...m,
      lessons: m.lessons.filter((l) =>
        lessonHasContent({ ...l, hasOrgResources: (l.orgResources ?? []).length > 0 }),
      ),
    })),
  }));

  const allLessons = visible.flatMap((c) => c.modules.flatMap((m) => m.lessons));

  // This viewer's explicit-completion + playhead state, keyed by lesson.
  const progressById = new Map<string, LessonProgressState>();
  if (viewerId && allLessons.length > 0) {
    const rows = await prisma.lessonProgress.findMany({
      where: { userId: viewerId, lessonId: { in: allLessons.map((l) => l.id) } },
      select: {
        lessonId: true,
        watchedAt: true,
        lastPositionSec: true,
        maxPositionSec: true,
      },
    });
    for (const p of rows) {
      progressById.set(p.lessonId, {
        finished: !!p.watchedAt,
        lastPositionSec: p.lastPositionSec,
        maxPositionSec: p.maxPositionSec,
      });
    }
  }

  // Sign one short-lived URL PER STORED ASSET — keyed by (lessonId, kind), not
  // by lessonId. Keying by lesson alone was correct only while a lesson could
  // hold at most one asset; now that video and PDF can coexist on the SAME
  // lesson, a lesson-only key would hand the member the VIDEO's signed URL as
  // its `pdfUrl`. Best-effort + parallel; a failure falls back to a null URL.
  const signTargets = allLessons.flatMap((l) => [
    ...(l.videoPath ? [{ key: `${l.id}:video`, path: l.videoPath }] : []),
    ...(l.pdfPath ? [{ key: `${l.id}:pdf`, path: l.pdfPath }] : []),
  ]);
  const signedEntries = await Promise.all(
    signTargets.map(async (t) => {
      const url = await createSignedDownloadUrl(t.path).catch(() => null);
      return [t.key, url] as const;
    }),
  );
  const signedByKey = new Map(signedEntries);

  return Promise.all(
    visible.map(async (c) => ({
    ...c,
    modules: await Promise.all(
      c.modules.map(async (m) => ({
      ...m,
      // Strip the raw storage paths; expose only signed URLs + the independent
      // content flags the member view needs.
      lessons: await Promise.all(
        m.lessons.map(async ({ videoPath, pdfPath, orgResources: orgLinks = [], ...l }) => {
          const flags = lessonContentFlags({ videoPath, pdfPath, textContent: l.textContent });
          const progress = progressById.get(l.id) ?? EMPTY_LESSON_PROGRESS;
          return {
            ...l,
            ...flags,
            videoUrl: videoPath ? signedByKey.get(`${l.id}:video`) ?? null : null,
            pdfUrl: pdfPath ? signedByKey.get(`${l.id}:pdf`) ?? null : null,
            finished: progress.finished,
            lastPositionSec: progress.lastPositionSec,
            maxPositionSec: progress.maxPositionSec,
            canFinish: skipLessonVideoFinishGate(c.kind)
              ? lessonHasContent({
                  videoPath,
                  pdfPath,
                  textContent: l.textContent,
                  hasOrgResources: orgLinks.length > 0,
                })
              : canFinishLesson(
                  {
                    videoPath,
                    pdfPath,
                    textContent: l.textContent,
                    durationSec: l.durationSec,
                    hasOrgResources: orgLinks.length > 0,
                  },
                  progress,
                ),
            orgResources: await projectAttachedOrgResources(orgLinks, { sign: true }),
          };
        }),
      ),
    })),
    ),
  })),
  );
}

/**
 * Course owned by this community, or null.
 *
 * `kind` IS PART OF THE OWNERSHIP ANSWER, not an extra. Course and Recorded
 * calls share these rows but gate on DIFFERENT nav keys, so every route that
 * resolves a row by id has to know which twin it just resolved before it can
 * pick the right key. Selecting it here is what stops each route guessing
 * "course" — see navFeatureKeyForCourseKind.
 */
export function findOwnedCourse(brandId: string, courseId: string) {
  return prisma.course.findFirst({
    where: { id: courseId, brandId },
    select: { id: true, kind: true },
  });
}

/** Module whose course belongs to this community, or null. Carries the course `kind` (see findOwnedCourse). */
export function findOwnedModule(brandId: string, moduleId: string) {
  return prisma.courseModule.findFirst({
    where: { id: moduleId, course: { brandId } },
    select: { id: true, courseId: true, course: { select: { kind: true } } },
  });
}

/**
 * Lesson whose module's course belongs to this community, or null.
 *
 * Includes the Org Resources attachment COUNT (not the links themselves —
 * callers doing the D8 check only need to know whether it's non-zero) so the
 * lesson PATCH route's emptiness guard can tell whether the lesson currently
 * has any attachment at all, alongside video/pdf/text.
 */
export function findOwnedLesson(brandId: string, lessonId: string) {
  return prisma.lesson.findFirst({
    where: { id: lessonId, module: { course: { brandId } } },
    select: {
      id: true,
      videoPath: true,
      pdfPath: true,
      textContent: true,
      _count: { select: { orgResources: true } },
      // The course `kind` rides along for the same reason findOwnedCourse
      // selects it: the caller cannot pick its nav-feature key without it.
      module: { select: { course: { select: { kind: true } } } },
    },
  });
}

/**
 * The subset of `lessonIds` a roadmap step may legally require: owned by this
 * community, currently has content, AND in a PUBLISHED course. The IDOR guard,
 * the D8 linkability gate and the publish gate in ONE round trip, used by the
 * roadmap step create/update routes.
 *
 * Returns the ids that PASS. Callers compare against what they asked for and
 * reject the difference, so a cross-tenant id, an empty lesson and a draft-course
 * lesson are all refused identically (no existence oracle across communities,
 * and no oracle for which of another org's courses are published).
 *
 * WHY THE PUBLISH GATE IS AT LINK TIME (the deliberate choice). A lesson in an
 * unpublished course cannot be finished by anyone — the finish route 404s on an
 * unpublished course — so requiring one would leave the step at "0 of 1" for
 * every member, permanently and silently, with nothing the MEMBER could ever do
 * about it. The alternative (accept the link, then quietly drop unpublished
 * lessons from the required set) was rejected because it breaks the owner's
 * actual request: "I can link it to a course lesson that I want people to
 * complete." A requirement that silently doesn't count is worse than a link that
 * is refused up front with a reason.
 *
 * The cost is a real workflow constraint — publish the course before building
 * roadmap steps against it — which is a single toggle and a clear error message.
 *
 * This does NOT cover a course that is unpublished AFTER the link is made. That
 * case leaves the step uncompletable until the leader republishes or unlinks;
 * it is the leader's own reversible action, it mirrors how a MODULE step behaves
 * when its course is unpublished, and the member view marks such a lesson
 * `available: false` with no signed URL.
 */
export async function findLinkableLessons(
  brandId: string,
  lessonIds: string[],
): Promise<string[]> {
  if (lessonIds.length === 0) return [];
  const rows = await prisma.lesson.findMany({
    where: {
      id: { in: lessonIds },
      module: { course: { brandId, published: true, kind: "COURSE" } },
    },
    select: {
      id: true,
      videoPath: true,
      pdfPath: true,
      textContent: true,
      _count: { select: { orgResources: true } },
    },
  });
  return rows
    .filter((l) => lessonHasContent({ ...l, hasOrgResources: l._count.orgResources > 0 }))
    .map((l) => l.id);
}

/**
 * Lesson + its owning community + course-published state — for member playback,
 * watch-position pings, and the explicit finish gate.
 *
 * `hasOrgResources` is derived HERE, not left to the caller. `lessonHasContent`
 * was already the single shared predicate, but the finish route was evaluating
 * it against a row whose select carried no attachment information at all — so
 * `hasOrgResources` read `undefined` ⇒ falsy ⇒ "empty lesson" ⇒ 404, while
 * `getPublishedCoursesForMember` (which DOES include the links) had already
 * projected the very same lesson with `canFinish: true`. An attachment-only
 * lesson therefore showed an enabled Finish button that could never succeed,
 * permanently stranding any roadmap step that required it. Returning the flag
 * from the query is what stops the two sides drifting again: there is no field
 * a caller can forget to select. (2026-07-30, cross-model review B6.)
 */
export async function getLessonForPlayback(lessonId: string) {
  const row = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      videoPath: true,
      // The web rendition (1080p/30fps/H.264/faststart) produced by the
      // lesson-transcode worker. The play route prefers it and falls back to
      // `videoPath` — see resolveLessonVideoPlayback in
      // lib/community/lesson-transcode.ts.
      videoRenditionPath: true,
      pdfPath: true,
      textContent: true,
      durationSec: true,
      _count: { select: { orgResources: true } },
      module: {
        select: {
          course: { select: { brandId: true, published: true, kind: true } },
        },
      },
    },
  });
  if (!row) return null;
  const { _count, ...rest } = row;
  return { ...rest, hasOrgResources: _count.orgResources > 0 };
}

/** This member's stored state for one lesson (absent row ⇒ untouched). */
export async function getLessonProgressState(
  lessonId: string,
  userId: string,
): Promise<LessonProgressState> {
  const row = await prisma.lessonProgress.findUnique({
    where: { lessonId_userId: { lessonId, userId } },
    select: {
      watchedAt: true,
      lastPositionSec: true,
      maxPositionSec: true,
      // The anchor the wall-clock rule measures elapsed time from.
      updatedAt: true,
    },
  });
  if (!row) return EMPTY_LESSON_PROGRESS;
  return {
    finished: !!row.watchedAt,
    lastPositionSec: row.lastPositionSec,
    maxPositionSec: row.maxPositionSec,
    updatedAt: row.updatedAt,
  };
}

/** Next sortOrder for a new module within a course (append to the end). */
export async function nextModuleSortOrder(courseId: string): Promise<number> {
  const last = await prisma.courseModule.findFirst({
    where: { courseId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}

/** Next sortOrder for a new lesson within a module (append to the end). */
export async function nextLessonSortOrder(moduleId: string): Promise<number> {
  const last = await prisma.lesson.findFirst({
    where: { moduleId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}

export type CourseReorderResult =
  | { ok: true }
  /** The payload was not EXACTLY the container's child set (missing/extra/duplicate). */
  | { ok: false; reason: "incomplete_order"; expected: number; received: number }
  /** A row in the payload was deleted between the read and the write. Same remedy
   *  as above — reload and resend — but distinguished for debugging. */
  | { ok: false; reason: "stale_order"; expected: number; received: number };

/**
 * Apply a COMPLETE new order to a set of sibling rows, atomically.
 *
 * Shared by the module and lesson reorders because the correctness argument is
 * identical and belongs in ONE place — it is the same argument
 * `reorderRoadmapSteps` makes:
 *
 *  - The payload must list EVERY sibling exactly once. That is what makes
 *    CONCURRENCY deterministic: each request rewrites `sortOrder` on all N rows
 *    in one transaction, so two leaders reordering the same module can only
 *    resolve to one of the two submitted orders IN FULL — the later commit wins
 *    outright. A partial list (or N per-item PATCHes) could interleave into an
 *    order neither leader asked for, so a partial payload is REJECTED, never
 *    merged. This is also why duplicate/gapped `sortOrder` cannot be produced by
 *    a race: nobody ever writes a single row's order in isolation.
 *  - The resulting numbering is dense and gap-free (0..n-1), which incidentally
 *    NORMALISES the sortOrder-0 ties that every pre-feature row carries. One drag
 *    permanently cleans the container. Nothing depends on density, though —
 *    deletes reopen gaps and the read path stays correct regardless (see
 *    MODULE_ORDER_BY / LESSON_ORDER_BY).
 *  - Updates are issued in a STABLE order (sorted by id, not by payload
 *    position) so two concurrent reorders take the same row locks in the same
 *    sequence and cannot deadlock each other.
 *
 * `existingIds` must ALREADY be ownership-scoped by the caller — this function
 * does no authorisation of its own.
 */
async function applyDenseOrder(
  existingIds: string[],
  requestedIds: string[],
  update: (id: string, sortOrder: number) => Prisma.PrismaPromise<unknown>,
): Promise<CourseReorderResult> {
  const existing = new Set(existingIds);
  const seen = new Set<string>();
  for (const id of requestedIds) {
    // Unknown id (another community's row, or a deleted one) or a duplicate ⇒
    // the payload is not a permutation of this container. Same rejection either
    // way, so this can't be used to probe another community's ids.
    if (!existing.has(id) || seen.has(id)) {
      return {
        ok: false,
        reason: "incomplete_order",
        expected: existing.size,
        received: requestedIds.length,
      };
    }
    seen.add(id);
  }
  if (seen.size !== existing.size) {
    return {
      ok: false,
      reason: "incomplete_order",
      expected: existing.size,
      received: requestedIds.length,
    };
  }

  // Position comes from the payload; the WRITE order is by id (deadlock-free).
  const sortOrderById = new Map(requestedIds.map((id, i) => [id, i]));
  const ids = [...sortOrderById.keys()].sort();
  try {
    await prisma.$transaction(ids.map((id) => update(id, sortOrderById.get(id)!)));
  } catch (err) {
    // A row deleted between the read above and this write makes one `update`
    // match nothing → Prisma P2025. That is a STALE payload, not a server
    // fault: the whole transaction rolled back, nothing changed, and the
    // client's remedy is to reload and resend.
    if (isRecordNotFound(err)) {
      return {
        ok: false,
        reason: "stale_order",
        expected: existing.size,
        received: requestedIds.length,
      };
    }
    throw err;
  }
  return { ok: true };
}

/**
 * Reorder a course's modules. `courseId` must already be ownership-checked by
 * the caller (`findOwnedCourse`); the module set is then read from that course,
 * so an id belonging to another community is simply not in the set and is
 * rejected by the completeness check.
 */
export async function reorderCourseModules(
  courseId: string,
  moduleIds: string[],
): Promise<CourseReorderResult> {
  const existing = await prisma.courseModule.findMany({
    where: { courseId },
    select: { id: true },
  });
  return applyDenseOrder(
    existing.map((m) => m.id),
    moduleIds,
    (id, sortOrder) => prisma.courseModule.update({ where: { id }, data: { sortOrder } }),
  );
}

/**
 * Reorder a module's lessons. `moduleId` must already be ownership-checked by
 * the caller (`findOwnedModule`).
 *
 * Scoped to ONE module deliberately: this reorders lessons WITHIN a module and
 * can never re-parent one. Moving a lesson to a different module is a different
 * operation (it changes `moduleId`, and with it roadmap-step linkage and member
 * progress semantics) and is not offered here.
 */
export async function reorderModuleLessons(
  moduleId: string,
  lessonIds: string[],
): Promise<CourseReorderResult> {
  const existing = await prisma.lesson.findMany({
    where: { moduleId },
    select: { id: true },
  });
  return applyDenseOrder(
    existing.map((l) => l.id),
    lessonIds,
    (id, sortOrder) => prisma.lesson.update({ where: { id }, data: { sortOrder } }),
  );
}

/** Prisma's "record required but not found" code, without importing the runtime. */
function isRecordNotFound(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2025"
  );
}
