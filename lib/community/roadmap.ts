/**
 * Community Roadmap data layer.
 *
 * ONE shared roadmap per community. Each step has a `dueDayOffset` (days from the
 * member's join date). A step's due date is DERIVED per member (joinedAt +
 * offset) — never stored — so it's always correct even if the leader edits the
 * offset. Lesson-linked steps auto-complete when the member watches the lesson.
 * See docs/plans/community-courses-roadmap.md.
 */
import { prisma } from "@/lib/prisma";
import { recordRoadmapCompletion, RoadmapFieldValidationError } from "./roadmap-completion";
import {
  dueDateFor,
  stepStatus,
  startOffsetOf,
  stepAbsDueOffset,
  stepAbsStartOffset,
} from "./roadmap-dates";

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

/** Roadmap + ordered steps + week titles for the leader builder. Ordered by the
 *  week, then the within-week deadline, then sortOrder. */
export async function getRoadmapForLeader(brandId: string) {
  const roadmap = await getOrCreateRoadmap(brandId);
  const [steps, weeks] = await Promise.all([
    prisma.roadmapStep.findMany({
      where: { roadmapId: roadmap.id },
      orderBy: [{ week: "asc" }, { dueDayOffset: "asc" }, { sortOrder: "asc" }],
      include: {
        lesson: { select: { id: true, title: true } },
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
      },
    }),
    prisma.roadmapWeek.findMany({
      where: { roadmapId: roadmap.id },
      select: { weekNumber: true, title: true },
    }),
  ]);
  return { roadmap, steps, weeks };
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

/** A step's owning community + kind + roadmap-published state — for member check. */
export function getStepForMember(stepId: string) {
  return prisma.roadmapStep.findUnique({
    where: { id: stepId },
    select: { kind: true, roadmap: { select: { brandId: true, published: true } } },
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
      orderBy: [{ week: "asc" }, { dueDayOffset: "asc" }, { sortOrder: "asc" }],
      include: {
        // videoPath is used server-side only (to sign a first-frame preview);
        // it is stripped from the returned lesson object below.
        lesson: {
          select: {
            id: true,
            title: true,
            moduleId: true,
            contentType: true,
            videoPath: true,
          },
        },
        // A MODULE step's attached module + its published lessons. We select the
        // course's `published` flag so we can gate the projection below: a member
        // NEVER sees a module whose course is unpublished. No storage paths are
        // selected — the member click-throughs to the course tab to actually watch.
        module: {
          select: {
            id: true,
            title: true,
            course: { select: { published: true } },
            lessons: {
              orderBy: { sortOrder: "asc" },
              select: { id: true, title: true, contentType: true },
            },
          },
        },
        progress: { where: { userId: memberId }, select: { completedAt: true } },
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
      },
    }),
    prisma.roadmapWeek.findMany({
      where: { roadmapId: roadmap.id },
      select: { weekNumber: true, title: true },
    }),
  ]);
  const weekTitle = new Map(weeks.map((w) => [w.weekNumber, w.title]));

  // Sign a short-lived first-frame preview per LESSON step that links a VIDEO
  // lesson, so the roadmap row can render a thumbnail + deep-link. Best-effort +
  // parallel; a signing failure (or a non-video / deleted lesson) falls back to
  // an icon tile. Keyed by stepId (two steps may link the same lesson). The
  // storage module (AWS SDK) is imported lazily so it's only pulled in when
  // there's actually a video to sign.
  const videoSteps = steps.filter((s) => s.kind === "LESSON" && s.lesson?.videoPath);
  const thumbByStep = new Map<string, string | null>();
  if (videoSteps.length > 0) {
    const { createSignedDownloadUrl } = await import("@/lib/storage");
    const signedThumbs = await Promise.all(
      videoSteps.map(async (s) => {
        const url = await createSignedDownloadUrl(
          s.lesson!.videoPath as string,
        ).catch(() => null);
        return [s.id, url] as const;
      }),
    );
    for (const [id, url] of signedThumbs) thumbByStep.set(id, url);
  }

  return {
    title: roadmap.title,
    steps: steps.map((s) => {
      const completedAt = s.progress[0]?.completedAt ?? null;
      // Due date is the member's join + the ABSOLUTE offset derived from the
      // step's week + within-week deadline day. A single-day step has no start.
      const due = dueDateFor(joinedAt, stepAbsDueOffset(s));
      const isRange = startOffsetOf(s) !== s.dueDayOffset;
      // Enriched, path-stripped lesson: title + contentType + a signed video
      // first-frame thumbnail (null when no video or signing failed) + hasVideo.
      const lesson = s.lesson
        ? {
            id: s.lesson.id,
            title: s.lesson.title,
            moduleId: s.lesson.moduleId,
            contentType: s.lesson.contentType,
            hasVideo: !!s.lesson.videoPath,
            thumbnailUrl: s.lesson.videoPath
              ? thumbByStep.get(s.id) ?? null
              : null,
          }
        : null;
      // A MODULE step resolves to its module + published lesson list — but ONLY
      // when the module's course is PUBLISHED (members never see draft content).
      // An unpublished / deleted module falls back to null (plain step text),
      // mirroring the deleted-lesson fallback. No storage paths are ever exposed.
      const stepModule =
        s.module && s.module.course.published
          ? {
              id: s.module.id,
              title: s.module.title,
              lessons: s.module.lessons.map((l) => ({
                id: l.id,
                title: l.title,
                contentType: l.contentType,
              })),
            }
          : null;
      return {
        id: s.id,
        kind: s.kind,
        title: s.title,
        description: s.description,
        week: s.week,
        weekTitle: weekTitle.get(s.week) ?? null,
        startDayOffset: s.startDayOffset,
        dueDayOffset: s.dueDayOffset,
        startDate: isRange
          ? dueDateFor(joinedAt, stepAbsStartOffset(s)).toISOString()
          : null,
        dueDate: due.toISOString(),
        completedAt: completedAt ? completedAt.toISOString() : null,
        status: stepStatus(due, completedAt, now),
        lesson,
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
      };
    }),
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
      orderBy: [{ week: "asc" }, { dueDayOffset: "asc" }, { sortOrder: "asc" }],
      select: { id: true, title: true, kind: true, week: true, dueDayOffset: true },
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

    // Order EXACTLY as MemberRoadmapView renders (week → within-week deadline →
    // start) so the dashboard trail and the member-view trail always agree.
    const orderedSteps = [...view.steps].sort(
      (a, b) =>
        a.week - b.week ||
        a.dueDayOffset - b.dueDayOffset ||
        startOffsetOf(a) - startOffsetOf(b),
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
 * Mark every LESSON-linked roadmap step for `lessonId` complete for this member.
 * Funnels through the shared `recordRoadmapCompletion` service (the SAME path a
 * manual TODO check uses) so completion is write-once, published-gated, and fires
 * the instant manager + client emails exactly once. Returns the ids NEWLY
 * completed by this call.
 */
export async function autoCompleteLessonStepsForMember(
  memberId: string,
  lessonId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const steps = await prisma.roadmapStep.findMany({
    where: { kind: "LESSON", lessonId },
    select: { id: true },
  });
  const newlyCompleted: string[] = [];
  for (const step of steps) {
    try {
      const { newlyCompleted: done } = await recordRoadmapCompletion(
        step.id,
        memberId,
        now,
      );
      if (done) newlyCompleted.push(step.id);
    } catch (err) {
      // Defensive only — LESSON steps can never carry fields (enforced at the
      // CRUD boundary), so recordRoadmapCompletion's field gate is always a
      // no-op here and this should be unreachable. But if that invariant is
      // ever violated, a refusal must not crash the whole watch-progress loop
      // (one unsatisfiable step shouldn't block every other lesson step from
      // auto-completing for this member).
      if (err instanceof RoadmapFieldValidationError) continue;
      throw err;
    }
  }
  return newlyCompleted;
}
