/**
 * Personal SELF-to-dos — a creator's own to-do list. Unlike CreatorTodo (a
 * community leader assigns those to a member and a daily sweep emails managers),
 * a self-todo has no community and no leader: the creator creates, edits, checks
 * off, and deletes it themselves, and it never emails anyone. Kept in a separate
 * table + module so the leader-todo schema, queries, RLS, and reminder fan-out
 * stay completely untouched.
 *
 * The view shape mirrors CreatorTodoView so the dashboard/tab UI can render
 * assigned and personal to-dos with one component. Server-only (imports prisma);
 * the pure date helpers come from roadmap-dates.
 */
import { prisma } from "@/lib/prisma";
import { stepStatus } from "./roadmap-dates";
import type { CreatorTodoView } from "./creator-todos";

const SELF_TODO_SELECT = {
  id: true,
  title: true,
  description: true,
  startDate: true,
  dueDate: true,
  completedAt: true,
} as const;

type SelfTodoRow = {
  id: string;
  title: string;
  description: string | null;
  startDate: Date | null;
  dueDate: Date;
  completedAt: Date | null;
};

function toView(t: SelfTodoRow, now: Date): CreatorTodoView {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    startDate: t.startDate ? t.startDate.toISOString() : null,
    dueDate: t.dueDate.toISOString(),
    completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    status: stepStatus(t.dueDate, t.completedAt, now),
  };
}

// Incomplete first (soonest due), then completed (most-recent first) — identical
// ordering to the leader to-do list so both sections read the same way.
function compareTodos(a: CreatorTodoView, b: CreatorTodoView): number {
  const ad = a.completedAt ? 1 : 0;
  const bd = b.completedAt ? 1 : 0;
  if (ad !== bd) return ad - bd;
  if (!a.completedAt) return a.dueDate.localeCompare(b.dueDate);
  return b.completedAt!.localeCompare(a.completedAt!);
}

export interface SelfTodoInput {
  title: string;
  description?: string | null;
  /** ISO date or null (single-day). */
  startDate?: string | null;
  /** ISO date — the deadline. */
  dueDate: string;
}

/** Every personal to-do the creator owns, sorted for display. */
export async function getSelfTodosForCreator(
  creatorId: string,
  now: Date = new Date(),
): Promise<CreatorTodoView[]> {
  const rows = await prisma.selfTodo.findMany({
    where: { creatorId },
    select: SELF_TODO_SELECT,
  });
  return rows.map((t) => toView(t, now)).sort(compareTodos);
}

/** Create a personal to-do owned by `creatorId`. The caller validates input. */
export async function createSelfTodo(
  creatorId: string,
  input: SelfTodoInput,
  now: Date = new Date(),
): Promise<CreatorTodoView> {
  const row = await prisma.selfTodo.create({
    data: {
      creatorId,
      title: input.title,
      description: input.description ?? null,
      startDate: input.startDate ? new Date(input.startDate) : null,
      dueDate: new Date(input.dueDate),
    },
    select: SELF_TODO_SELECT,
  });
  return toView(row, now);
}

/**
 * Edit one of the creator's OWN to-dos. Ownership-guarded: the `updateMany` only
 * matches when `creatorId === ownerId`, so a member can never edit another's.
 * Returns false when no row matched (not found / not owned).
 */
export async function updateSelfTodo(
  todoId: string,
  ownerId: string,
  fields: Partial<SelfTodoInput>,
): Promise<boolean> {
  const data: {
    title?: string;
    description?: string | null;
    startDate?: Date | null;
    dueDate?: Date;
  } = {};
  if (fields.title !== undefined) data.title = fields.title;
  if (fields.description !== undefined) data.description = fields.description ?? null;
  if (fields.startDate !== undefined)
    data.startDate = fields.startDate ? new Date(fields.startDate) : null;
  if (fields.dueDate !== undefined) data.dueDate = new Date(fields.dueDate);
  if (Object.keys(data).length === 0) return false;

  const res = await prisma.selfTodo.updateMany({
    where: { id: todoId, creatorId: ownerId },
    data,
  });
  return res.count > 0;
}

/**
 * Creator toggles one of THEIR OWN to-dos done/undone. Ownership-guarded like
 * updateSelfTodo. Returns false when no row matched.
 */
export async function setSelfTodoCompletion(
  todoId: string,
  ownerId: string,
  completed: boolean,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await prisma.selfTodo.updateMany({
    where: { id: todoId, creatorId: ownerId },
    data: { completedAt: completed ? now : null },
  });
  return res.count > 0;
}

/** Delete one of the creator's OWN to-dos. Ownership-guarded. */
export async function deleteSelfTodo(todoId: string, ownerId: string): Promise<boolean> {
  const res = await prisma.selfTodo.deleteMany({
    where: { id: todoId, creatorId: ownerId },
  });
  return res.count > 0;
}
