/**
 * Personal WEEKLY goals — a creator's own week-scoped targets.
 */
import { prisma } from "@/lib/prisma";
import { stepStatus } from "./roadmap-dates";
import type { CreatorTodoView } from "./creator-todos";

const DAY_MS = 86_400_000;

const WEEKLY_GOAL_SELECT = {
  id: true,
  title: true,
  description: true,
  weekStartDate: true,
  dueDate: true,
  completedAt: true,
} as const;

type WeeklyGoalRow = {
  id: string;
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

function toView(g: WeeklyGoalRow, now: Date): CreatorTodoView & { weekStartDate: string } {
  return {
    id: g.id,
    title: g.title,
    description: g.description,
    startDate: g.weekStartDate.toISOString(),
    dueDate: g.dueDate.toISOString(),
    weekStartDate: g.weekStartDate.toISOString(),
    completedAt: g.completedAt ? g.completedAt.toISOString() : null,
    status: stepStatus(g.dueDate, g.completedAt, now),
  };
}

function compareGoals(
  a: CreatorTodoView & { weekStartDate: string },
  b: CreatorTodoView & { weekStartDate: string },
): number {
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

export type WeeklyGoalView = ReturnType<typeof toView>;

export interface WeeklyGoalInput {
  title: string;
  description?: string | null;
  weekStartDate?: string;
}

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

export async function createWeeklyGoal(
  creatorId: string,
  input: WeeklyGoalInput,
  now: Date = new Date(),
): Promise<WeeklyGoalView> {
  const weekStart = input.weekStartDate ? new Date(input.weekStartDate) : weekStartUtc(now);
  const row = await prisma.weeklyGoal.create({
    data: {
      creatorId,
      title: input.title,
      description: input.description ?? null,
      weekStartDate: weekStart,
      dueDate: weekEndUtc(weekStart),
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
    where: { id: goalId, creatorId: ownerId },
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
    where: { id: goalId, creatorId: ownerId },
  });
  return res.count > 0;
}
