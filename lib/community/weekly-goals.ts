/**
 * Weekly goals — personal (creator self-managed) and leader-assigned per org.
 */
import { prisma } from "@/lib/prisma";
import { stepStatus } from "./roadmap-dates";
import type { CreatorTodoView } from "./creator-todos";

const DAY_MS = 86_400_000;

const WEEKLY_GOAL_SELECT = {
  id: true,
  brandId: true,
  title: true,
  description: true,
  weekStartDate: true,
  dueDate: true,
  completedAt: true,
} as const;

type WeeklyGoalRow = {
  id: string;
  brandId: string | null;
  title: string;
  description: string | null;
  weekStartDate: Date;
  dueDate: Date;
  completedAt: Date | null;
};

export function weekStartUtc(d: Date): Date {
  const day = d.getUTCDay();
  const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday),
  );
}

export function weekEndUtc(weekStart: Date): Date {
  return new Date(weekStart.getTime() + 6 * DAY_MS);
}

export type WeeklyGoalView = CreatorTodoView & {
  weekStartDate: string;
  brandId: string | null;
  assigned: boolean;
};

function toView(g: WeeklyGoalRow, now: Date): WeeklyGoalView {
  return {
    id: g.id,
    title: g.title,
    description: g.description,
    startDate: g.weekStartDate.toISOString(),
    dueDate: g.dueDate.toISOString(),
    weekStartDate: g.weekStartDate.toISOString(),
    completedAt: g.completedAt ? g.completedAt.toISOString() : null,
    status: stepStatus(g.dueDate, g.completedAt, now),
    brandId: g.brandId,
    assigned: g.brandId !== null,
  };
}

function compareGoals(a: WeeklyGoalView, b: WeeklyGoalView): number {
  const ad = a.completedAt ? 1 : 0;
  const bd = b.completedAt ? 1 : 0;
  if (ad !== bd) return ad - bd;
  if (!a.completedAt) {
    const weekCmp = b.weekStartDate.localeCompare(a.weekStartDate);
    if (weekCmp !== 0) return weekCmp;
    return a.dueDate.localeCompare(b.dueDate);
  }
  return b.completedAt!.localeCompare(a.completedAt!);
}

export interface WeeklyGoalInput {
  title: string;
  description?: string | null;
  weekStartDate?: string;
}

export interface OrgWeeklyGoalSummary {
  orgId: string;
  orgName: string;
  orgType: "BRAND" | "COMMUNITY";
  total: number;
  done: number;
  upcoming: WeeklyGoalView[];
  goals: WeeklyGoalView[];
}

/** All goals for a creator (personal + assigned). Used by digests/reminders. */
export async function getWeeklyGoalsForCreator(
  creatorId: string,
  now: Date = new Date(),
): Promise<WeeklyGoalView[]> {
  const rows = await prisma.weeklyGoal.findMany({
    where: { creatorId },
    select: WEEKLY_GOAL_SELECT,
  });
  return rows.map((g) => toView(g, now)).sort(compareGoals);
}

/** Creator self-managed goals only. */
export async function getPersonalWeeklyGoalsForCreator(
  creatorId: string,
  now: Date = new Date(),
): Promise<WeeklyGoalView[]> {
  const rows = await prisma.weeklyGoal.findMany({
    where: { creatorId, brandId: null },
    select: WEEKLY_GOAL_SELECT,
  });
  return rows.map((g) => toView(g, now)).sort(compareGoals);
}

export async function getCurrentWeekGoalsForCreator(
  creatorId: string,
  now: Date = new Date(),
): Promise<WeeklyGoalView[]> {
  const start = weekStartUtc(now);
  const rows = await prisma.weeklyGoal.findMany({
    where: { creatorId, weekStartDate: start },
    select: WEEKLY_GOAL_SELECT,
  });
  return rows.map((g) => toView(g, now)).sort(compareGoals);
}

/** Leader view of assigned goals for one creator in an org. */
export async function getAssignedWeeklyGoalsForLeader(
  brandId: string,
  creatorId: string,
  now: Date = new Date(),
): Promise<WeeklyGoalView[]> {
  const rows = await prisma.weeklyGoal.findMany({
    where: { brandId, creatorId },
    select: WEEKLY_GOAL_SELECT,
  });
  return rows.map((g) => toView(g, now)).sort(compareGoals);
}

/** Dashboard summaries grouped by org (current week only). */
export async function getAssignedWeeklyGoalSummariesForMember(
  memberId: string,
  now: Date = new Date(),
): Promise<OrgWeeklyGoalSummary[]> {
  const weekStart = weekStartUtc(now);
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: { brandId: true, brand: { select: { name: true, brandName: true, orgType: true } } },
  });
  if (memberships.length === 0) return [];
  const brandIds = memberships.map((m) => m.brandId);

  const rows = await prisma.weeklyGoal.findMany({
    where: {
      creatorId: memberId,
      brandId: { in: brandIds },
      weekStartDate: weekStart,
    },
    select: WEEKLY_GOAL_SELECT,
  });
  if (rows.length === 0) return [];

  const nameByBrand = new Map(
    memberships.map((m) => [m.brandId, { name: m.brand.brandName ?? m.brand.name ?? "your team", orgType: m.brand.orgType }]),
  );
  const byBrand = new Map<string, WeeklyGoalView[]>();
  for (const r of rows) {
    if (!r.brandId) continue;
    const list = byBrand.get(r.brandId) ?? [];
    list.push(toView(r, now));
    byBrand.set(r.brandId, list);
  }

  const summaries: OrgWeeklyGoalSummary[] = [];
  for (const [orgId, list] of byBrand) {
    list.sort(compareGoals);
    const done = list.filter((g) => g.completedAt).length;
    const meta = nameByBrand.get(orgId);
    summaries.push({
      orgId,
      orgName: meta?.name ?? "your team",
      orgType: meta?.orgType ?? "BRAND",
      total: list.length,
      done,
      upcoming: list.filter((g) => !g.completedAt).slice(0, 3),
      goals: list,
    });
  }
  summaries.sort((a, b) => {
    const ad = a.upcoming[0]?.dueDate ?? "9";
    const bd = b.upcoming[0]?.dueDate ?? "9";
    return ad.localeCompare(bd);
  });
  return summaries;
}

export async function createWeeklyGoal(
  creatorId: string,
  input: WeeklyGoalInput,
  now: Date = new Date(),
): Promise<WeeklyGoalView> {
  const weekStart = input.weekStartDate ? new Date(input.weekStartDate) : weekStartUtc(now);
  const row = await prisma.weeklyGoal.create({
    data: {
      creatorId,
      brandId: null,
      title: input.title,
      description: input.description ?? null,
      weekStartDate: weekStart,
      dueDate: weekEndUtc(weekStart),
    },
    select: WEEKLY_GOAL_SELECT,
  });
  return toView(row, now);
}

export async function createAssignedWeeklyGoal(
  brandId: string,
  creatorId: string,
  input: WeeklyGoalInput,
  now: Date = new Date(),
): Promise<WeeklyGoalView> {
  const weekStart = input.weekStartDate ? new Date(input.weekStartDate) : weekStartUtc(now);
  const last = await prisma.weeklyGoal.findFirst({
    where: { brandId, creatorId, weekStartDate: weekStart },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const row = await prisma.weeklyGoal.create({
    data: {
      brandId,
      creatorId,
      title: input.title,
      description: input.description ?? null,
      weekStartDate: weekStart,
      dueDate: weekEndUtc(weekStart),
      sortOrder: (last?.sortOrder ?? -1) + 1,
    },
    select: WEEKLY_GOAL_SELECT,
  });
  return toView(row, now);
}

export async function updateWeeklyGoal(
  goalId: string,
  ownerId: string,
  fields: Partial<WeeklyGoalInput>,
): Promise<boolean> {
  const data: Record<string, unknown> = {};
  if (fields.title !== undefined) data.title = fields.title;
  if (fields.description !== undefined) data.description = fields.description ?? null;
  if (fields.weekStartDate !== undefined) {
    const weekStart = new Date(fields.weekStartDate);
    data.weekStartDate = weekStart;
    data.dueDate = weekEndUtc(weekStart);
    data.dueReminderSentAt = null;
    data.overdueSentAt = null;
  }
  if (Object.keys(data).length === 0) return false;
  const res = await prisma.weeklyGoal.updateMany({
    where: { id: goalId, creatorId: ownerId, brandId: null },
    data,
  });
  return res.count > 0;
}

export async function updateAssignedWeeklyGoal(
  goalId: string,
  brandId: string,
  creatorId: string,
  fields: Partial<WeeklyGoalInput>,
): Promise<boolean> {
  const data: Record<string, unknown> = {};
  if (fields.title !== undefined) data.title = fields.title;
  if (fields.description !== undefined) data.description = fields.description ?? null;
  if (fields.weekStartDate !== undefined) {
    const weekStart = new Date(fields.weekStartDate);
    data.weekStartDate = weekStart;
    data.dueDate = weekEndUtc(weekStart);
    data.dueReminderSentAt = null;
    data.overdueSentAt = null;
  }
  if (Object.keys(data).length === 0) return false;
  const res = await prisma.weeklyGoal.updateMany({
    where: { id: goalId, brandId, creatorId },
    data,
  });
  return res.count > 0;
}

export async function setWeeklyGoalCompletion(
  goalId: string,
  ownerId: string,
  completed: boolean,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await prisma.weeklyGoal.updateMany({
    where: { id: goalId, creatorId: ownerId },
    data: { completedAt: completed ? now : null },
  });
  return res.count > 0;
}

export async function deleteWeeklyGoal(goalId: string, ownerId: string): Promise<boolean> {
  const res = await prisma.weeklyGoal.deleteMany({
    where: { id: goalId, creatorId: ownerId, brandId: null },
  });
  return res.count > 0;
}

export async function deleteAssignedWeeklyGoal(
  goalId: string,
  brandId: string,
  creatorId: string,
): Promise<boolean> {
  const res = await prisma.weeklyGoal.deleteMany({
    where: { id: goalId, brandId, creatorId },
  });
  return res.count > 0;
}
