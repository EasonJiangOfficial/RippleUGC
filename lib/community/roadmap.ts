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

export type StepStatus = "done" | "overdue" | "due" | "upcoming";

/** Due date for a step = the member's join date + dueDayOffset whole days. */
export function dueDateFor(joinedAt: Date, dueDayOffset: number): Date {
  return new Date(joinedAt.getTime() + dueDayOffset * 24 * 60 * 60 * 1000);
}

/** Calendar-day status of a step given its due date + completion. */
export function stepStatus(
  due: Date,
  completedAt: Date | null,
  now: Date,
): StepStatus {
  if (completedAt) return "done";
  const dueDay = Math.floor(due.getTime() / 86400000);
  const nowDay = Math.floor(now.getTime() / 86400000);
  if (dueDay < nowDay) return "overdue";
  if (dueDay === nowDay) return "due";
  return "upcoming";
}

/** Week label derived from the day offset (days 0–6 = Week 1, 7–13 = Week 2…). */
export function weekIndexFor(dueDayOffset: number): number {
  return Math.floor(Math.max(0, dueDayOffset) / 7) + 1;
}

/** The community's roadmap (creating an empty one on first access). */
export async function getOrCreateRoadmap(brandId: string) {
  const existing = await prisma.roadmap.findUnique({ where: { brandId } });
  if (existing) return existing;
  return prisma.roadmap.create({ data: { brandId } });
}

/** Roadmap + ordered steps for the leader builder (incl. linked lesson titles). */
export async function getRoadmapForLeader(brandId: string) {
  const roadmap = await getOrCreateRoadmap(brandId);
  const steps = await prisma.roadmapStep.findMany({
    where: { roadmapId: roadmap.id },
    orderBy: [{ dueDayOffset: "asc" }, { sortOrder: "asc" }],
    include: { lesson: { select: { id: true, title: true } } },
  });
  return { roadmap, steps };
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
 * roadmap exists.
 */
export async function getMemberRoadmapView(
  brandId: string,
  memberId: string,
  joinedAt: Date,
  now: Date = new Date(),
) {
  const roadmap = await prisma.roadmap.findUnique({
    where: { brandId },
    select: { id: true, title: true, published: true },
  });
  if (!roadmap || !roadmap.published) return null;

  const steps = await prisma.roadmapStep.findMany({
    where: { roadmapId: roadmap.id },
    orderBy: [{ dueDayOffset: "asc" }, { sortOrder: "asc" }],
    include: {
      lesson: { select: { id: true, title: true, moduleId: true } },
      progress: { where: { userId: memberId }, select: { completedAt: true } },
    },
  });

  return {
    title: roadmap.title,
    steps: steps.map((s) => {
      const completedAt = s.progress[0]?.completedAt ?? null;
      const due = dueDateFor(joinedAt, s.dueDayOffset);
      return {
        id: s.id,
        kind: s.kind,
        title: s.title,
        description: s.description,
        dueDayOffset: s.dueDayOffset,
        week: weekIndexFor(s.dueDayOffset),
        dueDate: due.toISOString(),
        completedAt: completedAt ? completedAt.toISOString() : null,
        status: stepStatus(due, completedAt, now),
        lesson: s.lesson,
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
      orderBy: [{ dueDayOffset: "asc" }, { sortOrder: "asc" }],
      select: { id: true, title: true, kind: true, dueDayOffset: true },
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
      const status = stepStatus(dueDateFor(m.joinedAt, s.dueDayOffset), completedAt, now);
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
 * Mark every LESSON-linked roadmap step for `lessonId` complete for this member
 * (idempotent). Returns the ids of steps NEWLY completed (so the caller can fire
 * the leader completion notification exactly once). Single source of truth for
 * completion — both the watch-ping and a manual check funnel through a
 * completedAt transition.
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
    const existing = await prisma.roadmapStepProgress.findUnique({
      where: { stepId_userId: { stepId: step.id, userId: memberId } },
      select: { completedAt: true },
    });
    if (existing?.completedAt) continue; // already done — never re-fire
    await prisma.roadmapStepProgress.upsert({
      where: { stepId_userId: { stepId: step.id, userId: memberId } },
      update: { completedAt: now },
      create: { stepId: step.id, userId: memberId, completedAt: now },
    });
    newlyCompleted.push(step.id);
  }
  return newlyCompleted;
}
