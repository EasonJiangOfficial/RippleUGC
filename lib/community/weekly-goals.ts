/**
 * Weekly goals — personal (creator self-managed) and leader-assigned per org.
 */
import type { Prisma } from "@prisma/client";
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
  completedByUserId: true,
} as const;

type WeeklyGoalRow = {
  id: string;
  brandId: string | null;
  title: string;
  description: string | null;
  weekStartDate: Date;
  dueDate: Date;
  completedAt: Date | null;
  completedByUserId?: string | null;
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
  /** null = the creator completed it themselves; non-null = a leader did, on their behalf. */
  completedByUserId: string | null;
  /** Resolved display name for {@link completedByUserId} — see {@link attachCompletedByNames}. Null until resolved. */
  completedByName: string | null;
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
    completedByUserId: g.completedByUserId ?? null,
    completedByName: null,
  };
}

/**
 * Resolves {@link WeeklyGoalView.completedByName} for every goal that carries
 * a `completedByUserId`, in ONE batched query (not per-goal) — mirrors
 * `completedByName` resolution in lib/community/roadmap.ts for the identical
 * roadmap-step attribution. Mutates and returns the same array.
 */
async function attachCompletedByNames(goals: WeeklyGoalView[]): Promise<WeeklyGoalView[]> {
  const ids = [...new Set(goals.map((g) => g.completedByUserId).filter((id): id is string => !!id))];
  if (ids.length === 0) return goals;
  const completers = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  const nameById = new Map(completers.map((c) => [c.id, c.name]));
  for (const g of goals) {
    if (g.completedByUserId) g.completedByName = nameById.get(g.completedByUserId) ?? null;
  }
  return goals;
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

/** Student surfaces: the most urgent open goal first, whatever week it started in. */
function compareByUrgency(a: WeeklyGoalView, b: WeeklyGoalView): number {
  const ad = a.completedAt ? 1 : 0;
  const bd = b.completedAt ? 1 : 0;
  if (ad !== bd) return ad - bd;
  if (!a.completedAt) {
    return a.dueDate.localeCompare(b.dueDate)
      || b.weekStartDate.localeCompare(a.weekStartDate)
      || a.title.localeCompare(b.title);
  }
  return b.completedAt!.localeCompare(a.completedAt!);
}

/**
 * New week + deadline for a week move: keeps the goal's deadline offset from
 * its week start (a default goal stays on Sunday). Null when no row matches.
 */
async function movedWeekDates(
  where: Prisma.WeeklyGoalWhereInput,
  weekStartDate: string,
): Promise<{ weekStartDate: Date; dueDate: Date } | null> {
  const row = await prisma.weeklyGoal.findFirst({
    where,
    select: { weekStartDate: true, dueDate: true },
  });
  if (!row) return null;
  const weekStart = new Date(weekStartDate);
  const offset = row.dueDate.getTime() - row.weekStartDate.getTime();
  return { weekStartDate: weekStart, dueDate: new Date(weekStart.getTime() + offset) };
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

/**
 * The ORG-WIDE To-Dos + Weekly Goals MASTER toggle, expressed as a `WeeklyGoal`
 * where-fragment (owner, 2026-08-09 — `User.todosAndWeeklyGoalsEnabled`).
 *
 * A goal is in effect when EITHER it is the creator's own personal goal
 * (`brandId = null` — cross-org, theirs, and never an org's to remove) OR the
 * org that assigned it still has the feature switched on. `{ not: false }`
 * rather than `true` so a NULL/absent column reads as enabled, matching the
 * fail-open rule in lib/org/todos-weekly-goals-guard.ts.
 *
 * Applied at the QUERY, not in the UI: a disabled org's assigned goals are
 * never selected and never serialized, so the member payload, the dashboard
 * cards, the reminder sweeps and the manager digest all stop seeing them at
 * once, and no deep link or direct fetch can reach them.
 */
function inEffectGoalWhere() {
  return {
    OR: [
      { brandId: null },
      { brand: { todosAndWeeklyGoalsEnabled: { not: false } } },
    ],
  };
}

/** All goals for a creator (personal + assigned). Used by digests/reminders. */
export async function getWeeklyGoalsForCreator(
  creatorId: string,
  now: Date = new Date(),
): Promise<WeeklyGoalView[]> {
  const rows = await prisma.weeklyGoal.findMany({
    where: { creatorId, ...inEffectGoalWhere() },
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
    where: { creatorId, weekStartDate: start, ...inEffectGoalWhere() },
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
  return attachCompletedByNames(rows.map((g) => toView(g, now)).sort(compareGoals));
}

/**
 * Dashboard summaries grouped by org for goals spanning this week.
 * Include earlier starts until their deadline. For Monday–Sunday rows (all the
 * UI writes), this selects the same rows as before. Non-Monday starts, possible
 * only through direct API calls, were never selected before and now appear in
 * the weeks they span.
 */
export async function getAssignedWeeklyGoalSummariesForMember(
  memberId: string,
  now: Date = new Date(),
): Promise<OrgWeeklyGoalSummary[]> {
  const weekStart = weekStartUtc(now);
  // Only orgs the member still belongs to AND that still have the To-Dos +
  // Weekly Goals feature switched on (owner, 2026-08-09). Filtered per-ORG at
  // the aggregation, not in the tab bar: one org disabling the feature must not
  // blank out another org's assigned goals, and a disabled org's rows are never
  // queried, so they cannot reach the browser through any path.
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: {
      brandId: true,
      brand: {
        select: {
          name: true,
          brandName: true,
          orgType: true,
          todosAndWeeklyGoalsEnabled: true,
          showMemberDashboardTodos: true,
        },
      },
    },
  });
  const enabledMemberships = memberships.filter(
    (m) =>
      m.brand.todosAndWeeklyGoalsEnabled !== false &&
      m.brand.showMemberDashboardTodos !== false,
  );
  if (enabledMemberships.length === 0) return [];
  const brandIds = enabledMemberships.map((m) => m.brandId);

  const rows = await prisma.weeklyGoal.findMany({
    where: {
      creatorId: memberId,
      brandId: { in: brandIds },
      weekStartDate: { lte: weekStart },
      dueDate: { gte: weekStart },
    },
    select: WEEKLY_GOAL_SELECT,
  });
  if (rows.length === 0) return [];
  const viewById = new Map(
    (await attachCompletedByNames(rows.map((r) => toView(r, now)))).map((v) => [v.id, v]),
  );

  const nameByBrand = new Map(
    enabledMemberships.map((m) => [
      m.brandId,
      {
        name: m.brand.brandName ?? m.brand.name ?? "your team",
        orgType: m.brand.orgType,
      },
    ]),
  );
  const byBrand = new Map<string, WeeklyGoalView[]>();
  for (const r of rows) {
    if (!r.brandId) continue;
    const list = byBrand.get(r.brandId) ?? [];
    list.push(viewById.get(r.id)!);
    byBrand.set(r.brandId, list);
  }

  const summaries: OrgWeeklyGoalSummary[] = [];
  for (const [orgId, list] of byBrand) {
    list.sort(compareByUrgency);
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
  input: WeeklyGoalInput & { dueDate?: string },
  now: Date = new Date(),
): Promise<WeeklyGoalView> {
  const weekStart = input.weekStartDate ? new Date(input.weekStartDate) : weekStartUtc(now);
  const dueDate = input.dueDate !== undefined
    ? new Date(`${input.dueDate}T00:00:00.000Z`)
    : weekEndUtc(weekStart);
  if (dueDate < weekStart) {
    throw new RangeError("The goal deadline cannot be before its week start.");
  }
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
      dueDate,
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
  const where = { id: goalId, creatorId: ownerId, brandId: null };
  if (fields.weekStartDate !== undefined) {
    const moved = await movedWeekDates(where, fields.weekStartDate);
    if (!moved) return false;
    data.weekStartDate = moved.weekStartDate;
    data.dueDate = moved.dueDate;
    data.dueReminderSentAt = null;
    data.overdueSentAt = null;
    data.halfwayPingSentAt = null;
    data.dayBeforePingSentAt = null;
  }
  if (Object.keys(data).length === 0) return false;
  const res = await prisma.weeklyGoal.updateMany({ where, data });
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
  const where = { id: goalId, brandId, creatorId };
  if (fields.weekStartDate !== undefined) {
    const moved = await movedWeekDates(where, fields.weekStartDate);
    if (!moved) return false;
    data.weekStartDate = moved.weekStartDate;
    data.dueDate = moved.dueDate;
    data.dueReminderSentAt = null;
    data.overdueSentAt = null;
    data.halfwayPingSentAt = null;
    data.dayBeforePingSentAt = null;
  }
  if (Object.keys(data).length === 0) return false;
  const res = await prisma.weeklyGoal.updateMany({ where, data });
  return res.count > 0;
}

/**
 * Creator marks one of THEIR OWN goals complete/incomplete.
 *
 * Gated on {@link inEffectGoalWhere}: a PERSONAL goal (`brandId = null`) is
 * always writable — an org toggle must never reach into a creator's own list —
 * while an ASSIGNED goal stops matching once its org switched the feature off,
 * so the route 404s exactly as it does for a goal that does not exist. This is
 * the ONE member write path for assigned goals; without the filter the tab
 * could be withdrawn and a direct PATCH would still land.
 *
 * Always writes `completedByUserId: null` — a SELF-completion, by definition,
 * is never leader-attributed. This is also what clears a stale leader
 * attribution when the creator re-checks a goal a leader had marked done, or
 * unchecks one entirely.
 */
export async function setWeeklyGoalCompletion(
  goalId: string,
  ownerId: string,
  completed: boolean,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await prisma.weeklyGoal.updateMany({
    where: { id: goalId, creatorId: ownerId, ...inEffectGoalWhere() },
    data: { completedAt: completed ? now : null, completedByUserId: null },
  });
  return res.count > 0;
}

/**
 * LEADER marks an ASSIGNED goal complete/incomplete for the target creator —
 * the leader-mutation twin of {@link setWeeklyGoalCompletion}. Owner: "I
 * should be able to change the completion status of all these weekly goals
 * ... on the team side, not only creator side."
 *
 * `brandId: orgId` (never null) scopes this to goals THIS org assigned —
 * mirrors `updateAssignedWeeklyGoal`/`deleteAssignedWeeklyGoal` exactly, so a
 * personal goal (brandId null) or one assigned by a DIFFERENT org can never
 * match, and the caller's own `requireOrgMember` tenancy check (the calling
 * route) is what makes a stepId+memberId pair from another org 404 rather
 * than silently no-op. `inEffectGoalWhere` still applies (an org that
 * switched the feature off cannot reach into rows it can no longer serve).
 *
 * Writes `completedByUserId: actingUserId` on completion (the attribution
 * signal a coaching product needs — self- vs coach-completion), and clears it
 * to null on un-completion (there is no "who un-did it" concept to preserve).
 */
export async function setWeeklyGoalCompletionForLeader(
  goalId: string,
  orgId: string,
  creatorId: string,
  completed: boolean,
  actingUserId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await prisma.weeklyGoal.updateMany({
    where: { id: goalId, brandId: orgId, creatorId, ...inEffectGoalWhere() },
    data: {
      completedAt: completed ? now : null,
      completedByUserId: completed ? actingUserId : null,
    },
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
