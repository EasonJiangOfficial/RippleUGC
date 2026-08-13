/**
 * SERVER-side half of the org-wide To-Dos + Weekly Goals master toggle
 * (`User.todosAndWeeklyGoalsEnabled` — see lib/org/todos-weekly-goals.ts for
 * the shared tab-id half and for WHY this is a master toggle rather than a
 * member block).
 *
 * "Disabled for everyone" has to mean the feature is OUT OF EFFECT, not that a
 * tab is missing: otherwise a deep link or a direct `fetch` defeats the whole
 * setting. This module is the one place the flag is read on the server, so the
 * leader routes, the member payload aggregations, the member write paths, the
 * reminder sweeps, and the Discord digest all agree by construction.
 *
 * FAIL OPEN on a missing org row, deliberately and consistently with every
 * other flag on that row (absent → default ON, see requireCommunityMember's
 * block gate): each caller has ALREADY proven the org exists through its own
 * guard, so a read that returns nothing must never invent a hide the owner
 * never configured.
 *
 * ORDERING RULE for route callers: check this AFTER authorization/membership,
 * exactly like lib/community/opportunities/guard.ts checks
 * `opportunitiesEnabled` after membership — an unauthorized caller must never
 * learn the org's feature-flag state.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR } from "@/lib/org/todos-weekly-goals";

/**
 * Is the combined To-Dos + Weekly Goals feature in effect for this org?
 * Missing row → `true` (fail open, see the module docblock).
 */
export async function isTodosAndWeeklyGoalsEnabledForOrg(
  orgId: string,
): Promise<boolean> {
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { todosAndWeeklyGoalsEnabled: true },
  });
  if (!org) return true;
  return org.todosAndWeeklyGoalsEnabled !== false;
}

/**
 * Route guard: `null` to proceed, or the 404 to short-circuit on. 404 (not 403)
 * for the same reason `opportunities_disabled` is a 404 — a switched-off feature
 * and a non-existent one look identical from outside.
 */
export async function requireTodosAndWeeklyGoalsEnabled(
  orgId: string,
): Promise<NextResponse | null> {
  if (await isTodosAndWeeklyGoalsEnabledForOrg(orgId)) return null;
  return NextResponse.json(
    { error: TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR },
    { status: 404 },
  );
}

/**
 * Bulk form for the CROSS-ORG member aggregations (a creator can belong to
 * several orgs, only some of which switched the feature off): returns the
 * subset of `orgIds` whose feature is still in effect, in ONE query.
 *
 * An id with no `User` row is KEPT, mirroring the fail-open rule above.
 */
export async function filterOrgIdsWithTodosAndWeeklyGoals(
  orgIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(orgIds)];
  if (unique.length === 0) return new Set();
  const rows = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, todosAndWeeklyGoalsEnabled: true },
  });
  const disabled = new Set(
    rows.filter((r) => r.todosAndWeeklyGoalsEnabled === false).map((r) => r.id),
  );
  return new Set(unique.filter((id) => !disabled.has(id)));
}
