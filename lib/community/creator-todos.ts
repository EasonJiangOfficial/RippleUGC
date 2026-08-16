/**
 * Personal per-creator to-do list — the community leader assigns to-dos to ONE
 * member (unlike the shared template Roadmap). Dates are ABSOLUTE with an optional
 * startDate..dueDate range. The creator checks them off themselves.
 *
 * Status reuses the roadmap's calendar-day `stepStatus` (the dueDate is the
 * deadline; startDate is display-only). Server-only (imports prisma); the pure
 * date helpers come from roadmap-dates so client components can format ranges.
 */
import { prisma } from "@/lib/prisma";
import { stepStatus, type StepStatus } from "./roadmap-dates";

export interface CreatorTodoView {
  id: string;
  title: string;
  description: string | null;
  /** ISO date or null (single-day). */
  startDate: string | null;
  /** ISO date — the deadline. */
  dueDate: string;
  completedAt: string | null;
  status: StepStatus;
}

export interface CommunityTodoSummary {
  communityId: string;
  communityName: string;
  total: number;
  done: number;
  /** Up to the next few incomplete to-dos, soonest-due first. */
  upcoming: CreatorTodoView[];
  /** All to-dos in this community (for the community-tab view). */
  todos: CreatorTodoView[];
}

const TODO_SELECT = {
  id: true,
  title: true,
  description: true,
  startDate: true,
  dueDate: true,
  completedAt: true,
} as const;

type TodoRow = {
  id: string;
  title: string;
  description: string | null;
  startDate: Date | null;
  dueDate: Date;
  completedAt: Date | null;
};

function toView(t: TodoRow, now: Date): CreatorTodoView {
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

// Incomplete first (soonest due), then completed (most-recent first). Stable +
// matches what both the leader editor and the member views want to see.
function compareTodos(a: CreatorTodoView, b: CreatorTodoView): number {
  const ad = a.completedAt ? 1 : 0;
  const bd = b.completedAt ? 1 : 0;
  if (ad !== bd) return ad - bd;
  if (!a.completedAt) return a.dueDate.localeCompare(b.dueDate); // incomplete: soonest due first
  return b.completedAt!.localeCompare(a.completedAt!); // done: most recent first
}

/** Leader view of ONE creator's to-dos. The CALLER must verify the creator is a
 *  member of this community (IDOR guard) before calling. */
export async function getCreatorTodosForLeader(
  brandId: string,
  creatorId: string,
  now: Date = new Date(),
): Promise<CreatorTodoView[]> {
  const rows = await prisma.creatorTodo.findMany({
    where: { brandId, creatorId },
    select: TODO_SELECT,
  });
  return rows.map((t) => toView(t, now)).sort(compareTodos);
}

/** Member view of THEIR to-dos in one community (the community tab). Caller
 *  verifies membership. */
export async function getCreatorTodosForMemberInCommunity(
  brandId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<CreatorTodoView[]> {
  return getCreatorTodosForLeader(brandId, memberId, now);
}

/** Every community the member has assigned to-dos in (and is still a member of),
 *  with a compact summary for the dashboard card. Hidden communities (left, or no
 *  to-dos) are omitted. */
export async function getCreatorTodoSummariesForMember(
  memberId: string,
  now: Date = new Date(),
): Promise<CommunityTodoSummary[]> {
  // Only communities the member still belongs to AND that still have the
  // To-Dos + Weekly Goals feature switched on (owner, 2026-08-09 — the org-wide
  // MASTER toggle `User.todosAndWeeklyGoalsEnabled`).
  //
  // Filtered HERE, at the aggregation, rather than in the tab bar: this is what
  // makes "disabled for everyone" real instead of a CSS hide. A disabled org's
  // assigned to-dos are never queried and never serialized, so the member's
  // /api/community/member/todos payload — read by the community To-Dos tab AND
  // by the dashboard to-do cards — simply does not contain them, whatever
  // deep-link or direct fetch produced the request.
  //
  // Per-ORG, deliberately: this member may belong to several orgs and only some
  // of them switched the feature off. One org disabling it must never blank out
  // another org's assigned to-dos, and it never touches the member's OWN
  // personal SelfTodo list (that is not the org's to remove).
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: {
      brandId: true,
      brand: {
        select: {
          name: true,
          brandName: true,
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

  const rows = await prisma.creatorTodo.findMany({
    where: { creatorId: memberId, brandId: { in: brandIds } },
    select: { ...TODO_SELECT, brandId: true },
  });
  if (rows.length === 0) return [];

  const nameByBrand = new Map(
    enabledMemberships.map((m) => [
      m.brandId,
      m.brand.brandName ?? m.brand.name ?? "your community",
    ]),
  );
  const byBrand = new Map<string, CreatorTodoView[]>();
  for (const r of rows) {
    const list = byBrand.get(r.brandId) ?? [];
    list.push(toView(r, now));
    byBrand.set(r.brandId, list);
  }

  const summaries: CommunityTodoSummary[] = [];
  for (const [brandId, list] of byBrand) {
    list.sort(compareTodos);
    const done = list.filter((t) => t.completedAt).length;
    summaries.push({
      communityId: brandId,
      communityName: nameByBrand.get(brandId) ?? "your community",
      total: list.length,
      done,
      upcoming: list.filter((t) => !t.completedAt).slice(0, 3),
      todos: list,
    });
  }
  // Communities with the soonest-due open item first.
  summaries.sort((a, b) => {
    const ad = a.upcoming[0]?.dueDate ?? "9";
    const bd = b.upcoming[0]?.dueDate ?? "9";
    return ad.localeCompare(bd);
  });
  return summaries;
}

/**
 * Creator toggles one of THEIR OWN to-dos done/undone. Ownership-guarded: the
 * `updateMany` only matches when `creatorId === memberId`, so a member can never
 * toggle someone else's. Returns false when no row matched (not found / not owned).
 *
 * ALSO gated on the assigning org's To-Dos + Weekly Goals MASTER toggle (owner,
 * 2026-08-09). Every `CreatorTodo` is org-assigned (`brandId` is required on the
 * model), so when that org switched the feature off this row is out of effect:
 * the `brandId` filter below simply stops matching and the caller 404s, the same
 * "not found" a switched-off feature returns everywhere else. Without this the
 * ONE member write path on this surface would still work by direct POST after
 * the tab was withdrawn — which is exactly the deep-link illusion the setting
 * exists to prevent.
 *
 * Fail OPEN on an org row that cannot be read (the sub-select just yields no
 * disabled ids), matching lib/org/todos-weekly-goals-guard.ts.
 */
export async function setCreatorTodoCompletion(
  todoId: string,
  memberId: string,
  completed: boolean,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await prisma.creatorTodo.updateMany({
    where: {
      id: todoId,
      creatorId: memberId,
      brand: {
        todosAndWeeklyGoalsEnabled: { not: false },
        showMemberDashboardTodos: { not: false },
      },
    },
    data: { completedAt: completed ? now : null },
  });
  return res.count > 0;
}
