/**
 * To-Dos + Weekly Goals — the ONE shared definition of which tab ids the
 * org-wide MASTER toggle `User.todosAndWeeklyGoalsEnabled` covers, and the ONE
 * predicate every surface filters its tab list through.
 *
 * ── WHAT THIS REPLACED ──────────────────────────────────────────────────────
 * On 2026-08-08 the owner asked to "remove/hide weekly todos and weekly goals
 * for now" and that shipped as a hardcoded constant
 * (`lib/community/hidden-tabs.ts`, `HIDE_TODOS_AND_WEEKLY_GOALS = true`). On
 * 2026-08-09 he corrected it: *"it should be an option in settings to hide it
 * for students on their auto poster not get rid of it from coaching side ... or
 * brand side ... by default it should be on, you should be able to disable it
 * for everyone in settings"* — and, on timing, *"dont flip until the entire
 * feature is done"*. So the hardcoded switch is DELETED and this setting takes
 * its place in the same change; the two mechanisms are never alive at once.
 *
 * ── WHY A MASTER TOGGLE AND NOT A MEMBER BLOCK ──────────────────────────────
 * The repo has three neighbouring shapes and only one of them fits:
 *   lib/org/hideable-nav-items.ts  VISIBILITY-ONLY — the URL still works. "Off
 *                                  for everyone" would be a UI illusion any
 *                                  deep link defeats. Rejected.
 *   lib/org/member-blocks.ts       per-block, MEMBER-facing only, withheld at
 *                                  the server. It structurally cannot reach the
 *                                  LEADER creator-detail tabs, and the owner
 *                                  explicitly wanted those covered too
 *                                  ("you can remove it from community and brand
 *                                  side too"). Rejected — though its own
 *                                  docblock's reason for excluding
 *                                  todos/weekly-goals ("a toggle for a tab
 *                                  nobody can see controls nothing") is what
 *                                  this change retires.
 *   User.roadmapEnabled /          MASTER: the nav entry goes AND the feature
 *   alertsEnabled /                goes out of effect server-side, on every
 *   opportunitiesEnabled           lens. This is that shape. Chosen.
 *
 * ── ONE TOGGLE, NOT TWO ─────────────────────────────────────────────────────
 * The owner named the two features together both times, the switch this
 * replaces covered both with one constant, and `User.showMemberDashboardTodos`
 * is already the same combined pair per the 2026-07-17 directive ("To-dos and
 * Weekly goals are never split from each other"). Splitting later is cheap on
 * the UI side (a second Toggle) but costs a second column plus a second
 * migration, and every call site below would have to learn WHICH id it is
 * holding instead of asking this one predicate.
 *
 * Deliberately client-safe: no imports, so every "use client" surface can read
 * it without dragging Prisma into the browser bundle. The SERVER-side half of
 * the gate (the org read + the 404) lives in lib/org/todos-weekly-goals-guard.ts,
 * which is server-only.
 */

/**
 * The tab ids this ONE setting covers. The member tab bar, the member sidebar
 * deep links, and the leader member-ops card all use these SAME ids, which is
 * what lets one flag cover every surface.
 */
export const TODOS_AND_WEEKLY_GOALS_TAB_IDS = ["todos", "weekly-goals"] as const;

export type TodosAndWeeklyGoalsTabId =
  (typeof TODOS_AND_WEEKLY_GOALS_TAB_IDS)[number];

/** True when `tabId` is one of the two tabs this setting governs. */
export function isTodosOrWeeklyGoalsTab(tabId: string): boolean {
  return (TODOS_AND_WEEKLY_GOALS_TAB_IDS as readonly string[]).includes(tabId);
}

/**
 * THE predicate every surface filters through: true when `tabId` must be
 * WITHHELD for an org whose `todosAndWeeklyGoalsEnabled` is `enabled`.
 *
 * Surfaces call this instead of re-listing the ids, so the setting can never
 * half-apply — the same discipline the constant this replaces enforced, now
 * parameterised by the org flag instead of hardcoded.
 *
 * `enabled` is FAIL-OPEN at every call site (a missing/unresolved flag reads as
 * `true`), matching roadmapEnabled's convention across the Sidebar and the tab
 * bar: never flash-hide a feature because a read has not landed yet.
 */
export function isTodosAndWeeklyGoalsTabHidden(
  tabId: string,
  enabled: boolean,
): boolean {
  return !enabled && isTodosOrWeeklyGoalsTab(tabId);
}

/**
 * The 404 body every server-side refusal uses. Same shape as the Opportunities
 * master toggle's `opportunities_disabled`: to a caller, a switched-off feature
 * and a non-existent one are the same thing.
 */
export const TODOS_AND_WEEKLY_GOALS_DISABLED_ERROR =
  "todos_and_weekly_goals_disabled";
