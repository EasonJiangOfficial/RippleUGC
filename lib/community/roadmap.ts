/**
 * Community Roadmap data layer.
 *
 * ONE shared roadmap per community. Each step has a `dueDayOffset` (days from the
 * member's join date). A step's due date is DERIVED per member (joinedAt +
 * offset) — never stored — so it's always correct even if the leader edits the
 * offset. See docs/plans/community-courses-roadmap.md.
 *
 * MANUAL ORDERING (owner 2026-07-24)
 * ----------------------------------
 * Display order is `[week ASC, sortOrder ASC]`. It used to be
 * `[week, dueDayOffset, sortOrder]`, which made drag-to-reorder impossible: any
 * drag across a due-day boundary was silently undone by `dueDayOffset` on the
 * next read. `dueDayOffset` keeps its one real job — the DEADLINE that drives
 * due dates, reminders and status — and `sortOrder` is now the authoritative
 * manual order, rewritten wholesale by `reorderRoadmapSteps`. The 2026-07-24
 * migration renumbered every existing step into its then-current visible order,
 * so the switch was invisible on deploy.
 *
 * MULTI-LESSON STEPS (owner 2026-07-24)
 * -------------------------------------
 * A LESSON step requires N lessons via the `RoadmapStepLesson` join table, and
 * completes only when ALL of them are finished. The old `RoadmapStep.lessonId`
 * scalar column this superseded has been DROPPED (#71 PR 1/2) — it was never
 * read or written here even before removal. Lessons no longer auto-complete
 * from watch progress — the member presses Finish, and that is what feeds
 * `recomputeLessonStepsForMember`.
 *
 * LESSON-LINKED TODO/MODULE STEPS (owner 2026-07-25, #79)
 * --------------------------------------------------------
 * A TODO/MODULE step may now ALSO link lessons via the same join table, but
 * the meaning is different from a LESSON step — this is the crux of #79:
 *   - LESSON: completion is DERIVED. Finishing the last linked lesson
 *     auto-completes the step (recomputeLessonStepsForMember /
 *     recomputeStepsForAllMembers below).
 *   - TODO/MODULE: completion stays MANUAL (the member ticks the step, and
 *     submits any `fields`). Linked lessons are a gating PREREQUISITE — the
 *     member-facing check route (app/api/community/roadmap/steps/[id]/check)
 *     refuses the tick until every one is finished — but finishing the last
 *     one must NEVER auto-complete the step. The two recompute functions
 *     below stay hard-scoped to `kind: "LESSON"` specifically so they can
 *     never reach a TODO/MODULE step; do not widen that scoping.
 */
import { prisma } from "@/lib/prisma";
import {
  orgResourceLinksInclude,
  projectAttachedOrgResources,
} from "@/lib/org/resources";
import { lessonContentFlags, lessonHasContent } from "./courses";
import { recordRoadmapCompletion, RoadmapFieldValidationError } from "./roadmap-completion";
import {
  dueDateFor,
  stepStatus,
  startOffsetOf,
  stepAbsDueOffset,
  stepAbsStartOffset,
} from "./roadmap-dates";

/**
 * A linked lesson only counts toward a step once its COURSE IS PUBLISHED.
 *
 * `findLinkableLessons` already refuses to CREATE a link into a draft course,
 * so in the normal flow every link satisfies this. It still has to be applied on
 * read, because a leader can unpublish a course AFTER the link was made — and a
 * member-facing surface must never sign a URL for, or silently depend on,
 * unpublished content. Used by every member-facing read and by both recompute
 * paths so "what the member sees" and "what completion requires" can never drift
 * apart.
 */
const PUBLISHED_LESSON_LINK = {
  lesson: { module: { course: { published: true } } },
} as const;

/**
 * Which of `lessonIds` has `memberId` marked FINISHED (the Course tab's Finish
 * button, `LessonProgress.watchedAt`). ONE query for any number of ids — the
 * shared shape behind `getMemberRoadmapView`'s per-step "2 of 3 lessons"
 * counters AND the member check route's TODO/MODULE prerequisite gate
 * (app/api/community/roadmap/steps/[id]/check/route.ts), so neither caller
 * N+1s. Skips the query entirely for an empty list rather than issuing a
 * `lessonId IN ()` no-op.
 */
export async function finishedLessonIdsFor(
  memberId: string,
  lessonIds: string[],
): Promise<Set<string>> {
  if (lessonIds.length === 0) return new Set();
  const rows = await prisma.lessonProgress.findMany({
    where: { userId: memberId, lessonId: { in: lessonIds }, watchedAt: { not: null } },
    select: { lessonId: true },
  });
  return new Set(rows.map((r) => r.lessonId));
}

// Re-export the pure date/window helpers so server callers keep importing them
// from "@/lib/community/roadmap"; "use client" code imports them straight from
// ./roadmap-dates (which has no prisma import).
export {
  dueDateFor,
  stepStatus,
  startOffsetOf,
  formatDayRange,
  canonicalStartOffset,
  absDayOffset,
  stepAbsDueOffset,
  stepAbsStartOffset,
  DAYS_PER_WEEK,
  type StepStatus,
} from "./roadmap-dates";

/** The community's roadmap (creating an empty one on first access). */
export async function getOrCreateRoadmap(brandId: string) {
  const existing = await prisma.roadmap.findUnique({ where: { brandId } });
  if (existing) return existing;
  return prisma.roadmap.create({ data: { brandId } });
}

/**
 * Roadmap + ordered steps + week titles for the leader builder.
 *
 * Ordered by week, then the MANUAL `sortOrder` — the exact order the drag
 * handles produce, and the same order the member sees.
 */
export async function getRoadmapForLeader(brandId: string) {
  const roadmap = await getOrCreateRoadmap(brandId);
  const [steps, weeks] = await Promise.all([
    prisma.roadmapStep.findMany({
      where: { roadmapId: roadmap.id },
      orderBy: [{ week: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
      include: {
        // Multi-lesson links (the deprecated scalar `lesson` relation has been
        // dropped — see the module docblock). Content columns are selected
        // only to derive the format flags below — they are stripped from the
        // projection.
        lessons: {
          orderBy: { sortOrder: "asc" },
          select: {
            sortOrder: true,
            lesson: {
              select: {
                id: true,
                title: true,
                videoPath: true,
                pdfPath: true,
                textContent: true,
              },
            },
          },
        },
        module: { select: { id: true, title: true } },
        fields: {
          orderBy: { sortOrder: "asc" },
          select: {
            id: true,
            label: true,
            type: true,
            required: true,
            mapping: true,
            sortOrder: true,
          },
        },
        orgResources: orgResourceLinksInclude,
      },
    }),
    prisma.roadmapWeek.findMany({
      where: { roadmapId: roadmap.id },
      select: { weekNumber: true, title: true },
    }),
  ]);

  return {
    roadmap,
    steps: await Promise.all(
      steps.map(async (s) => {
        const { orgResources: orgLinks, ...rest } = s;
        return {
          ...rest,
          lessons: s.lessons.map((link) => ({
            id: link.lesson.id,
            title: link.lesson.title,
            sortOrder: link.sortOrder,
            ...lessonContentFlags(link.lesson),
          })),
          orgResources: await projectAttachedOrgResources(orgLinks, { sign: false }),
        };
      }),
    ),
    weeks,
  };
}

/** Set (or clear) a week's title for this community's roadmap. Upsert keyed on
 *  (roadmapId, weekNumber). A null/empty title removes the custom label. */
export async function setRoadmapWeekTitle(
  brandId: string,
  weekNumber: number,
  title: string | null,
) {
  const roadmap = await getOrCreateRoadmap(brandId);
  const clean = title?.trim() ? title.trim() : null;
  await prisma.roadmapWeek.upsert({
    where: { roadmapId_weekNumber: { roadmapId: roadmap.id, weekNumber } },
    update: { title: clean },
    create: { roadmapId: roadmap.id, weekNumber, title: clean },
  });
}

/** A step whose roadmap belongs to this community, or null. */
export function findOwnedStep(brandId: string, stepId: string) {
  return prisma.roadmapStep.findFirst({
    where: { id: stepId, roadmap: { brandId } },
    select: { id: true, kind: true },
  });
}

/**
 * A step's owning community + kind + roadmap-published state — for member check.
 *
 * `lessons` is what lets the check route decide whether a LESSON step is
 * member-checkable: normally it is NOT (it completes off finished lessons), but
 * a LESSON step whose linked-lesson set has become EMPTY has no derivable
 * completion source at all and would otherwise be stuck forever — so it falls
 * back to being manually checkable. See the D5 empty-set rule on
 * `recomputeStepsForAllMembers`.
 *
 * TODO/MODULE (#79): the SAME `lessons` list is reused for the prerequisite
 * gate — the check route 409s a manual tick until every one of them is
 * finished. The D5 empty-set rule inherits automatically: zero linked
 * (published) lessons ⇒ no gate, checkable exactly like a plain TODO.
 *
 * `fields` (id + required only) is what the LEADER check-off route
 * (lib/community/roadmap-leader-check.ts) uses to decide whether it needs to
 * forward the member's already-stored field answers — the member's own check
 * route ignores this projection entirely (it gets fieldResponses from the
 * request body instead).
 */
export function getStepForMember(stepId: string) {
  return prisma.roadmapStep.findUnique({
    where: { id: stepId },
    select: {
      kind: true,
      roadmap: { select: { brandId: true, published: true } },
      // Scoped to PUBLISHED courses so this count matches EXACTLY what the
      // member view lists and what the recompute paths require. Counting raw
      // join rows instead would 409 a manual check on a step whose only lessons
      // live in a course the leader has since unpublished — i.e. the stranding
      // this rule exists to prevent.
      lessons: { where: PUBLISHED_LESSON_LINK, select: { lessonId: true } },
      fields: { select: { id: true, required: true } },
    },
  });
}

/** Next sortOrder for a new step (tie-breaker within a due day). */
export async function nextStepSortOrder(roadmapId: string): Promise<number> {
  const last = await prisma.roadmapStep.findFirst({
    where: { roadmapId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}

/**
 * The member's view of the PUBLISHED roadmap: each step with its derived due
 * date, week, completion state, and status. Returns null when no published
 * roadmap exists OR the org's Roadmap MASTER toggle (Settings → Features,
 * User.roadmapEnabled) is off — disabling Roadmap hides it from creators too,
 * WITHOUT touching `published` (so re-enabling instantly restores exactly
 * what was there, no republish step needed).
 */
export async function getMemberRoadmapView(
  brandId: string,
  memberId: string,
  joinedAt: Date,
  now: Date = new Date(),
) {
  const [org, roadmap] = await Promise.all([
    prisma.user.findUnique({
      where: { id: brandId },
      select: { roadmapEnabled: true },
    }),
    prisma.roadmap.findUnique({
      where: { brandId },
      select: { id: true, title: true, published: true },
    }),
  ]);
  if (!org?.roadmapEnabled) return null;
  if (!roadmap || !roadmap.published) return null;

  const [steps, weeks] = await Promise.all([
    prisma.roadmapStep.findMany({
      where: { roadmapId: roadmap.id },
      orderBy: [{ week: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
      include: {
        // The lessons this step LINKS. On a LESSON step, all of them must be
        // finished for the step to complete (derived); on TODO/MODULE they're
        // an optional manual-completion prerequisite (#79) — same shape,
        // different meaning, see the module docblock. Scoped to PUBLISHED
        // courses: a member must never be handed a signed thumbnail for draft
        // content, nor be told to finish a lesson the finish route would 404.
        // Storage columns are used server-side only — to sign a first-frame
        // preview and to derive the format flags — and are stripped from the
        // projection.
        lessons: {
          where: PUBLISHED_LESSON_LINK,
          orderBy: { sortOrder: "asc" },
          select: {
            lesson: {
              select: {
                id: true,
                title: true,
                moduleId: true,
                videoPath: true,
                pdfPath: true,
                textContent: true,
              },
            },
          },
        },
        // A MODULE step's attached module + its published lessons. We select the
        // course's `published` flag so we can gate the projection below: a member
        // NEVER sees a module whose course is unpublished. No storage paths are
        // exposed — the member click-throughs to the course tab to actually watch.
        module: {
          select: {
            id: true,
            title: true,
            course: { select: { published: true } },
            lessons: {
              orderBy: { sortOrder: "asc" },
              select: {
                id: true,
                title: true,
                videoPath: true,
                pdfPath: true,
                textContent: true,
              },
            },
          },
        },
        progress: {
          where: { userId: memberId },
          select: { completedAt: true, completedByUserId: true },
        },
        // The member's OWN field definitions + their OWN responses only —
        // never another member's (responses filtered by userId, same scope
        // as `progress` above).
        fields: {
          orderBy: { sortOrder: "asc" },
          select: {
            id: true,
            label: true,
            type: true,
            required: true,
            responses: { where: { userId: memberId }, select: { value: true } },
          },
        },
        orgResources: orgResourceLinksInclude,
      },
    }),
    prisma.roadmapWeek.findMany({
      where: { roadmapId: roadmap.id },
      select: { weekNumber: true, title: true },
    }),
  ]);
  const weekTitle = new Map(weeks.map((w) => [w.weekNumber, w.title]));

  // Which of the linked lessons has THIS member finished? One query for every
  // step's links combined — LESSON (drives auto-complete elsewhere) AND
  // TODO/MODULE (drives the "2 of 3 lessons" prerequisite progress + the
  // check route's gate) alike (#79). Not kind-filtered: any step with links
  // needs its members' finish state.
  const requiredLessonIds = [
    ...new Set(steps.flatMap((s) => s.lessons.map((l) => l.lesson.id))),
  ];
  const finishedLessonIds = await finishedLessonIdsFor(memberId, requiredLessonIds);

  // Who completed each step, when it wasn't the member themselves — resolved
  // in ONE batched query (not per-step) for whatever leaders show up across
  // this member's whole roadmap. Almost always 0 or 1 names in practice.
  const completedByIds = [
    ...new Set(
      steps
        .map((s) => s.progress[0]?.completedByUserId)
        .filter((id): id is string => !!id),
    ),
  ];
  const completedByName = new Map<string, string | null>();
  if (completedByIds.length > 0) {
    const completers = await prisma.user.findMany({
      where: { id: { in: completedByIds } },
      select: { id: true, name: true },
    });
    for (const c of completers) completedByName.set(c.id, c.name);
  }

  // Sign a short-lived first-frame preview per linked VIDEO lesson, so each
  // roadmap row can render a thumbnail + deep-link. Best-effort + parallel; a
  // signing failure (or a non-video lesson) falls back to an icon tile. Keyed by
  // LESSON id, not step id: the signed URL depends only on the storage path, so
  // two steps requiring the same lesson share one signing round trip. The
  // storage module (AWS SDK) is imported lazily so it's only pulled in when
  // there's actually a video to sign. Not kind-filtered (#79) — TODO/MODULE
  // steps render the same per-lesson thumbnail/checklist as LESSON steps.
  const videoLessons = [
    ...new Map(
      steps
        .flatMap((s) => s.lessons.map((l) => l.lesson))
        .filter((l) => !!l.videoPath)
        .map((l) => [l.id, l.videoPath as string] as const),
    ),
  ];
  const thumbByLesson = new Map<string, string | null>();
  if (videoLessons.length > 0) {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const signedThumbs = await Promise.all(
      videoLessons.map(async ([lessonId, path]) => {
        const url = await createSignedDownloadUrl(path).catch(() => null);
        return [lessonId, url] as const;
      }),
    );
    for (const [id, url] of signedThumbs) thumbByLesson.set(id, url);
  }

  return {
    title: roadmap.title,
    steps: await Promise.all(
      steps.map(async (s) => {
      const completedAt = s.progress[0]?.completedAt ?? null;
      // ATTRIBUTION only — null means the member completed it themselves.
      const completedByUserId = s.progress[0]?.completedByUserId ?? null;
      // Due date is the member's join + the ABSOLUTE offset derived from the
      // step's week + within-week deadline day. A single-day step has no start.
      const due = dueDateFor(joinedAt, stepAbsDueOffset(s));
      const isRange = startOffsetOf(s) !== s.dueDayOffset;
      // Every lesson this step REQUIRES, path-stripped: title + independent
      // format flags + a signed video first-frame thumbnail (null when there's
      // no video or signing failed) + whether THIS member has finished it.
      const lessons = s.lessons.map((link) => {
        const l = link.lesson;
        return {
          id: l.id,
          title: l.title,
          moduleId: l.moduleId,
          ...lessonContentFlags(l),
          thumbnailUrl: l.videoPath ? thumbByLesson.get(l.id) ?? null : null,
          finished: finishedLessonIds.has(l.id),
        };
      });
      // Partial progress, so the member sees "2 of 3 lessons" rather than a
      // step that simply refuses to complete. A step with NO linked lessons
      // reports 0 of 0 and is manually checkable — never stuck (D5). On
      // TODO/MODULE (#79) this same counter drives the prerequisite gate's
      // "2 of 3 lessons" readout — it no longer means "always 0" there.
      const lessonsTotal = lessons.length;
      const lessonsFinished = lessons.filter((l) => l.finished).length;
      // A MODULE step resolves to its module + published lesson list — but ONLY
      // when the module's course is PUBLISHED (members never see draft content).
      // An unpublished / deleted module falls back to null (plain step text),
      // mirroring the deleted-lesson fallback. No storage paths are ever exposed.
      const stepModule =
        s.module && s.module.course.published
          ? {
              id: s.module.id,
              title: s.module.title,
              // D8 applies HERE TOO. `getPublishedCoursesForMember` drops empty
              // lessons from the course tab, and this list has to agree: without
              // the filter a member sees, on the roadmap, a lesson that is
              // invisible in the Course tab, with every format flag false, whose
              // /play and /finish both 404. 24 such lessons exist in production,
              // so any MODULE step over a module containing one hits this.
              lessons: s.module.lessons
                .filter((l) => lessonHasContent(l))
                .map((l) => ({
                  id: l.id,
                  title: l.title,
                  ...lessonContentFlags(l),
                })),
            }
          : null;
      return {
        id: s.id,
        kind: s.kind,
        title: s.title,
        description: s.description,
        week: s.week,
        // The manual drag order within the week. Exposed so every client sorts
        // the trail EXACTLY as the server does — see getMemberRoadmapSummaries.
        sortOrder: s.sortOrder,
        weekTitle: weekTitle.get(s.week) ?? null,
        startDayOffset: s.startDayOffset,
        dueDayOffset: s.dueDayOffset,
        startDate: isRange
          ? dueDateFor(joinedAt, stepAbsStartOffset(s)).toISOString()
          : null,
        dueDate: due.toISOString(),
        completedAt: completedAt ? completedAt.toISOString() : null,
        // null when self-completed (or not yet done) — see the field's schema comment.
        completedByUserId,
        completedByName: completedByUserId
          ? (completedByName.get(completedByUserId) ?? null)
          : null,
        status: stepStatus(due, completedAt, now),
        lessons,
        lessonsTotal,
        lessonsFinished,
        module: stepModule,
        // The member's own saved value only (never another member's — scoped
        // at the query above), null when not yet answered.
        fields: s.fields.map((f) => ({
          id: f.id,
          label: f.label,
          type: f.type,
          required: f.required,
          value: f.responses[0]?.value ?? null,
        })),
        orgResources: await projectAttachedOrgResources(s.orgResources, { sign: true }),
      };
    }),
    ),
  };
}

/**
 * Leader progress dashboard: every member × the published roadmap's steps, with
 * each step's per-member status (computed from THAT member's join date) and a
 * per-member rollup. Returns null when there's no published roadmap.
 */
export async function getLeaderRoadmapProgress(
  brandId: string,
  now: Date = new Date(),
) {
  const roadmap = await prisma.roadmap.findUnique({
    where: { brandId },
    select: { id: true, title: true, published: true },
  });
  if (!roadmap) return null;

  const [steps, members] = await Promise.all([
    prisma.roadmapStep.findMany({
      where: { roadmapId: roadmap.id },
      orderBy: [{ week: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
      select: {
        id: true,
        title: true,
        kind: true,
        week: true,
        sortOrder: true,
        dueDayOffset: true,
      },
    }),
    prisma.brandMembership.findMany({
      where: { brandId },
      select: { creatorId: true, joinedAt: true, creator: { select: { name: true } } },
    }),
  ]);

  const progressRows = await prisma.roadmapStepProgress.findMany({
    where: { stepId: { in: steps.map((s) => s.id) }, userId: { in: members.map((m) => m.creatorId) } },
    select: { stepId: true, userId: true, completedAt: true },
  });
  const progress = new Map(progressRows.map((p) => [`${p.stepId}:${p.userId}`, p.completedAt]));

  const memberRows = members.map((m) => {
    const counts = { done: 0, overdue: 0, due: 0, upcoming: 0 };
    const cells = steps.map((s) => {
      const completedAt = progress.get(`${s.id}:${m.creatorId}`) ?? null;
      // Deadline = the member's join + the step's ABSOLUTE offset (week + day).
      const status = stepStatus(dueDateFor(m.joinedAt, stepAbsDueOffset(s)), completedAt, now);
      counts[status]++;
      return { stepId: s.id, status };
    });
    return {
      memberId: m.creatorId,
      name: m.creator.name,
      counts,
      pct: steps.length ? Math.round((counts.done / steps.length) * 100) : 0,
      cells,
    };
  });

  return { roadmap: { title: roadmap.title, published: roadmap.published }, steps, members: memberRows };
}

/**
 * ONE member's roadmap progress, from the LEADER's view (for the creator-detail
 * page). IDOR-guarded: returns null unless `memberId` is a CURRENT member of
 * `brandId` (Codex). Also null for an unpublished roadmap (members can't see a
 * draft, so there's no progress to show). Reuses getMemberRoadmapView so the
 * leader sees exactly what the member sees, scoped to the member's own joinedAt.
 */
export async function getMemberRoadmapProgressForLeader(
  brandId: string,
  memberId: string,
  now: Date = new Date(),
) {
  const membership = await prisma.brandMembership.findFirst({
    where: { brandId, creatorId: memberId },
    select: { joinedAt: true, creator: { select: { name: true } } },
  });
  if (!membership) return null; // IDOR guard — not a member of THIS community

  const view = await getMemberRoadmapView(brandId, memberId, membership.joinedAt, now);
  if (!view) return null; // no PUBLISHED roadmap

  const total = view.steps.length;
  const done = view.steps.filter((s) => s.completedAt).length;
  const overdue = view.steps.filter((s) => s.status === "overdue").length;
  return {
    memberName: membership.creator.name,
    title: view.title,
    steps: view.steps,
    total,
    done,
    overdue,
    pct: total ? Math.round((done / total) * 100) : 0,
  };
}

/**
 * Aggregate roadmap overview for the leader dashboard: overall completion + a
 * "who's behind" list. Returns null when there's no PUBLISHED roadmap — Codex:
 * getLeaderRoadmapProgress returns drafts, so gate on `published` here.
 */
export async function getCommunityRoadmapOverview(
  brandId: string,
  now: Date = new Date(),
) {
  const progress = await getLeaderRoadmapProgress(brandId, now);
  if (!progress || !progress.roadmap.published) return null;

  const members = progress.members;
  const memberCount = members.length;
  const totalCells = memberCount * progress.steps.length;
  const doneCells = members.reduce((a, m) => a + m.counts.done, 0);
  const overallPct = totalCells ? Math.round((doneCells / totalCells) * 100) : 0;
  const behind = members
    .filter((m) => m.counts.overdue > 0)
    .sort((a, b) => b.counts.overdue - a.counts.overdue)
    .map((m) => ({
      memberId: m.memberId,
      name: m.name,
      overdue: m.counts.overdue,
      pct: m.pct,
    }));
  return {
    title: progress.roadmap.title,
    memberCount,
    stepCount: progress.steps.length,
    overallPct,
    onTrack: memberCount - behind.length,
    behindCount: behind.length,
    behind,
  };
}

/**
 * Every community the creator belongs to that has a PUBLISHED roadmap, with a
 * compact progress summary for the creator-dashboard "next-up" card. Returns []
 * when the creator is in no community with a published roadmap.
 */
export async function getMemberRoadmapSummaries(
  userId: string,
  now: Date = new Date(),
) {
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: userId },
    select: { brandId: true, joinedAt: true },
  });
  if (memberships.length === 0) return [];

  const summaries = [];
  for (const m of memberships) {
    const view = await getMemberRoadmapView(m.brandId, userId, m.joinedAt, now);
    if (!view || view.steps.length === 0) continue; // no published roadmap

    // Order EXACTLY as MemberRoadmapView renders (week → the leader's MANUAL
    // drag order) so the dashboard trail and the member-view trail always agree.
    // `getMemberRoadmapView` already returns them in this order; the explicit
    // re-sort keeps this function correct independently of that guarantee.
    const orderedSteps = [...view.steps].sort(
      // `id` is the final tie-break, matching the server's own ORDER BY: two
      // steps CAN share [week, sortOrder] (a create race between two leaders),
      // and without it their relative order would flip between reads.
      (a, b) =>
        a.week - b.week || a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const total = orderedSteps.length;
    const done = orderedSteps.filter((s) => s.completedAt).length;
    // Next up: the first ≤3 not-done steps in display order.
    const nextSteps = orderedSteps
      .filter((s) => !s.completedAt)
      .slice(0, 3)
      .map((s) => ({
        id: s.id,
        title: s.title,
        kind: s.kind,
        status: s.status,
        week: s.week,
        weekTitle: s.weekTitle,
        startDate: s.startDate,
        dueDate: s.dueDate,
      }));
    const brand = await prisma.user.findUnique({
      where: { id: m.brandId },
      select: { brandName: true, name: true },
    });

    summaries.push({
      communityId: m.brandId,
      communityName: brand?.brandName ?? brand?.name ?? "Community",
      title: view.title,
      total,
      done,
      pct: total ? Math.round((done / total) * 100) : 0,
      // Compact node list for the journey track (status per step, in order).
      trail: orderedSteps.map((s) => ({
        status: s.status,
        completed: !!s.completedAt,
      })),
      nextSteps,
    });
  }
  return summaries;
}

/**
 * Complete a step for a member, tolerating the (unreachable) field refusal.
 *
 * Defensive only — LESSON steps can never carry fields (enforced at the CRUD
 * boundary), so recordRoadmapCompletion's field gate is always a no-op here.
 * But if that invariant is ever violated, a refusal must not crash the whole
 * recompute loop: one unsatisfiable step shouldn't block every OTHER step from
 * completing for this member. A genuine (non-field) error still propagates.
 */
async function completeStepTolerantly(
  stepId: string,
  memberId: string,
  now: Date,
): Promise<boolean> {
  try {
    const { newlyCompleted } = await recordRoadmapCompletion(stepId, memberId, now);
    return newlyCompleted;
  } catch (err) {
    if (err instanceof RoadmapFieldValidationError) return false;
    throw err;
  }
}

/**
 * D5: recompute every LESSON step that requires `lessonId`, for ONE member, and
 * complete the ones whose requirements are now fully met.
 *
 * Called when the member presses Finish on a lesson. A step completes only when
 * **ALL N** of its linked lessons are finished — finishing the first of three
 * moves the counter to "1 of 3" and completes nothing. Funnels through the
 * shared `recordRoadmapCompletion` service (the SAME path a manual TODO check
 * uses) so completion is write-once, published-gated, and fires the instant
 * manager + client emails exactly once.
 *
 * MONOTONIC BY DESIGN: this can only ever COMPLETE a step, never un-complete
 * one. If a leader later adds a fourth lesson to a step a member already
 * finished, that member keeps their completion — `completedAt` is the stable
 * completion event this codebase's emails and reminders are keyed to, and
 * letting a leader's edit retroactively revoke earned progress would be both
 * user-hostile and email-noisy. New requirements apply to whoever hasn't
 * finished yet.
 *
 * Returns the ids NEWLY completed by this call.
 */
export async function recomputeLessonStepsForMember(
  memberId: string,
  lessonId: string,
  now: Date = new Date(),
): Promise<string[]> {
  // `kind: "LESSON"` MUST STAY here (#79) — this is the auto-complete
  // machinery. A TODO/MODULE step can link the same lesson now, but its
  // completion is MANUAL; widening this filter would auto-complete a
  // TODO/MODULE step the instant its last prerequisite lesson is finished,
  // destroying the asymmetry the whole feature rests on. Do not "fix" this
  // as an inconsistency with the widened read-side queries above.
  const steps = await prisma.roadmapStep.findMany({
    where: { kind: "LESSON", lessons: { some: { lessonId } } },
    // Required set = the PUBLISHED-course links only, matching exactly what the
    // member view lists and what the check route counts.
    select: {
      id: true,
      lessons: { where: PUBLISHED_LESSON_LINK, select: { lessonId: true } },
    },
  });
  if (steps.length === 0) return [];

  // One query for every requirement across every affected step.
  const required = [...new Set(steps.flatMap((s) => s.lessons.map((l) => l.lessonId)))];
  const finishedRows = await prisma.lessonProgress.findMany({
    where: { userId: memberId, lessonId: { in: required }, watchedAt: { not: null } },
    select: { lessonId: true },
  });
  const finished = new Set(finishedRows.map((r) => r.lessonId));

  const newlyCompleted: string[] = [];
  for (const step of steps) {
    // `some` matched, so this is never empty here — but check anyway rather
    // than let a future caller complete a zero-requirement step by vacuous truth.
    if (step.lessons.length === 0) continue;
    if (!step.lessons.every((l) => finished.has(l.lessonId))) continue;
    if (await completeStepTolerantly(step.id, memberId, now)) {
      newlyCompleted.push(step.id);
    }
  }
  return newlyCompleted;
}

/**
 * D5: recompute the given steps for EVERY member, whenever the leader changed
 * which lessons a step requires.
 *
 * MUST be called on every requirement change, in BOTH directions — not just on
 * shrink:
 *   - SHRINK (unlink, lesson delete): every member who had already finished what
 *     REMAINS would otherwise be stranded. Their finish events fired in the past
 *     and never retry.
 *   - GROWTH, and step CREATE (the 0 → N case): a leader who builds the roadmap
 *     AFTER members have worked through the published course is the normal
 *     workflow here, so a brand-new step can be born already satisfied. Without
 *     this it shows "1 of 1" with `completedAt` null forever: pressing Finish
 *     again returns early (already finished), a manual tick 409s, and a no-op
 *     PATCH changes nothing. Growth only *usually* can't complete anything —
 *     when every ADDED lesson was already finished, it can.
 *
 * `excludeLessonIds` computes the requirement set as it WILL be after a lesson
 * is deleted, so the caller can recompute BEFORE the destructive write rather
 * than after it (see the DELETE lesson route).
 *
 * THE EMPTY-SET RULE: a step whose linked-lesson set becomes EMPTY is NOT
 * mass-completed here. Auto-completing it for everyone would fire a burst of
 * completion emails to the whole community off a leader's cleanup edit, and
 * would silently mark work done that nobody did. Instead it becomes MANUALLY
 * CHECKABLE — the member-facing check route lifts its usual "LESSON steps
 * complete automatically" 409 for a step with zero links (see getStepForMember).
 * So "0 of 0" reads as *"tick this yourself"*, never as incomplete-forever, and
 * the leader can equally relink a lesson or delete the step.
 *
 * Returns the number of (step, member) pairs newly completed.
 */
export async function recomputeStepsForAllMembers(
  stepIds: string[],
  now: Date = new Date(),
  excludeLessonIds: string[] = [],
): Promise<number> {
  if (stepIds.length === 0) return 0;

  // `kind: "LESSON"` MUST STAY here (#79), same reason as
  // recomputeLessonStepsForMember above — this is the auto-complete
  // machinery, and a TODO/MODULE step's completion must always stay MANUAL
  // even though it may share this same join table now. Widening this to
  // cover TODO/MODULE would auto-complete them from a leader's lessonIds
  // PATCH, which is exactly the bug #79 forbids.
  const steps = await prisma.roadmapStep.findMany({
    where: { id: { in: stepIds }, kind: "LESSON" },
    select: {
      id: true,
      roadmap: { select: { brandId: true } },
      lessons: { where: PUBLISHED_LESSON_LINK, select: { lessonId: true } },
    },
  });

  const excluded = new Set(excludeLessonIds);
  let completions = 0;
  for (const step of steps) {
    const required = step.lessons
      .map((l) => l.lessonId)
      .filter((id) => !excluded.has(id));
    if (required.length === 0) continue; // empty-set rule — manually checkable

    // Everyone who has finished ANY of the requirements, with how many.
    const rows = await prisma.lessonProgress.findMany({
      where: { lessonId: { in: required }, watchedAt: { not: null } },
      select: { userId: true, lessonId: true },
    });
    const byUser = new Map<string, Set<string>>();
    for (const r of rows) {
      const set = byUser.get(r.userId) ?? new Set<string>();
      set.add(r.lessonId);
      byUser.set(r.userId, set);
    }
    const candidates = [...byUser.entries()]
      .filter(([, done]) => required.every((id) => done.has(id)))
      .map(([userId]) => userId);
    if (candidates.length === 0) continue;

    // Scope to CURRENT members of the step's own community: a past member (or
    // someone who watched while in another org) must never gain progress rows
    // on this roadmap.
    const members = await prisma.brandMembership.findMany({
      where: { brandId: step.roadmap.brandId, creatorId: { in: candidates } },
      select: { creatorId: true },
    });
    for (const m of members) {
      if (await completeStepTolerantly(step.id, m.creatorId, now)) completions++;
    }
  }
  return completions;
}

/** One entry of a full reorder payload. `week` is optional — omit it for a pure
 *  within-week drag; set it to move the step to another week in the same write. */
export interface RoadmapStepOrderItem {
  id: string;
  week?: number;
}

export type ReorderResult =
  | { ok: true; movedWeekStepIds: string[] }
  /** The payload was not EXACTLY the roadmap's step set (missing/extra/duplicate). */
  | { ok: false; reason: "incomplete_order"; expected: number; received: number }
  /** A step in the payload was deleted between the read and the write. Same
   *  remedy as above — reload and resend — but distinguished for debugging. */
  | { ok: false; reason: "stale_order"; expected: number; received: number };

/**
 * D7: atomically apply a COMPLETE new order to a community's roadmap steps.
 *
 * The payload must list EVERY step in the roadmap exactly once. That is what
 * makes concurrency deterministic: each request rewrites `sortOrder` on all N
 * rows inside one transaction, so two racing reorders can only ever resolve to
 * one of the two submitted orders in full — the later commit wins outright.
 * Accepting a partial list would allow two interleaved writes to produce an
 * order neither client asked for, so a partial payload is REJECTED rather than
 * merged.
 *
 * The resulting numbering is dense and gap-free (0..n-1), roadmap-wide. A
 * globally increasing sequence restricted to any single week is still correctly
 * ordered, so `[week ASC, sortOrder ASC]` renders exactly the submitted order.
 *
 * Row updates are issued in a STABLE order (sorted by step id, not by payload
 * position) so two concurrent reorders take the same row locks in the same
 * sequence and cannot deadlock each other.
 */
export async function reorderRoadmapSteps(
  brandId: string,
  items: RoadmapStepOrderItem[],
): Promise<ReorderResult> {
  const roadmap = await getOrCreateRoadmap(brandId);
  const existing = await prisma.roadmapStep.findMany({
    where: { roadmapId: roadmap.id },
    select: { id: true, week: true },
  });

  const existingById = new Map(existing.map((s) => [s.id, s]));
  const seen = new Set<string>();
  for (const item of items) {
    // Unknown id (another org's step, or a deleted one) or a duplicate ⇒ the
    // payload is not a permutation of this roadmap. Same rejection either way,
    // so this can't be used to probe another community's step ids.
    if (!existingById.has(item.id) || seen.has(item.id)) {
      return {
        ok: false,
        reason: "incomplete_order",
        expected: existing.length,
        received: items.length,
      };
    }
    seen.add(item.id);
  }
  if (seen.size !== existing.length) {
    return {
      ok: false,
      reason: "incomplete_order",
      expected: existing.length,
      received: items.length,
    };
  }

  // Position is taken from the payload; the WRITE order is by id (deadlock-free).
  const sortOrderById = new Map(items.map((item, i) => [item.id, i]));
  const movedWeekStepIds = items
    .filter((item) => item.week !== undefined && item.week !== existingById.get(item.id)!.week)
    .map((item) => item.id);
  const weekById = new Map(
    items.filter((i) => i.week !== undefined).map((i) => [i.id, i.week as number]),
  );

  const ids = [...sortOrderById.keys()].sort();
  try {
    await prisma.$transaction([
      ...ids.map((id) =>
        prisma.roadmapStep.update({
          where: { id },
          data: {
            sortOrder: sortOrderById.get(id)!,
            ...(weekById.has(id) ? { week: weekById.get(id)! } : {}),
          },
        }),
      ),
      // A step that changed WEEK changed its absolute due date, so the reminder
      // bookkeeping must be re-evaluated against the new one — exactly what the
      // step PATCH route does when `week` moves. completedAt is preserved.
      ...(movedWeekStepIds.length > 0
        ? [
            prisma.roadmapStepProgress.updateMany({
              where: { stepId: { in: movedWeekStepIds } },
              data: { dueReminderSentAt: null, overdueSentAt: null },
            }),
          ]
        : []),
    ]);
  } catch (err) {
    // A step deleted between the findMany above and this write makes one
    // `update` match nothing → Prisma P2025. That is a STALE payload, not a
    // server fault: the whole transaction rolled back, nothing changed, and the
    // client's remedy is to reload and resend. Letting it escape would surface
    // as a 500 through the route's error boundary and tell the leader their
    // roadmap is broken when it simply moved underneath them.
    if (isRecordNotFound(err)) {
      return {
        ok: false,
        reason: "stale_order",
        expected: existing.length,
        received: items.length,
      };
    }
    throw err;
  }

  return { ok: true, movedWeekStepIds };
}

/** Prisma's "record required but not found" code, without importing the runtime. */
function isRecordNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2025"
  );
}
