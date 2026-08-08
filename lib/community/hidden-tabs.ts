/**
 * TEMPORARY, OWNER-REQUESTED HIDE (2026-08-08): "remove/hide weekly todos and
 * weekly goals for now".
 *
 * This is a HIDE, not a delete. Nothing about the features is removed:
 * `MemberTodoView` / `MemberWeeklyGoalsView` (member lens),
 * `CreatorTodoEditor` / `CreatorWeeklyGoalEditor` (leader lens), every
 * `/api/**\/todos` + `/api/**\/weekly-goals` route, the reminder worker, and all
 * of their tests still exist and still run. Only the TAB ENTRIES that lead to
 * them are withheld.
 *
 * ONE SWITCH for every surface that lists those tabs:
 *  - components/community/CommunityMemberTabs.tsx  — the member tab bar
 *    (/community-view/[communityId]); a `?tab=todos` / `?tab=weekly-goals`
 *    deep-link resets to Members through the SAME "not a visible tab" path the
 *    disabled Opportunities tab already uses.
 *  - components/layout/CreatorProgramNav.tsx       — the member sidebar's
 *    per-community deep links (same tab ids).
 *  - components/community/CreatorMemberOpsCard.tsx — the LEADER creator-detail
 *    member-ops card, mounted on BOTH the community and brand lenses (owner's
 *    standing overlap rule: a change to one side applies to the other when both
 *    show the same thing).
 *
 * TO RE-ENABLE: flip `HIDE_TODOS_AND_WEEKLY_GOALS` to `false`. That single line
 * restores all four surfaces (member tab bar, member sidebar, and both leader
 * creator-detail cards) — see
 * `components/community/__tests__/temporarily-hidden-tabs.test.tsx`, which
 * renders every one of them with the switch off and pins that the tabs come
 * back.
 *
 * Deliberately client-safe: no imports, so every "use client" component above
 * can read it without dragging Prisma into the browser bundle.
 */

/** The temporary owner hide. Flip to `false` to bring both tabs back everywhere. */
export const HIDE_TODOS_AND_WEEKLY_GOALS = true;

/**
 * The tab ids the switch above withholds. The member tab bar, the member
 * sidebar deep links, and the leader member-ops card all use these SAME ids,
 * which is what lets one constant cover every surface.
 */
export const TEMPORARILY_HIDDEN_TAB_IDS = ["todos", "weekly-goals"] as const;

/**
 * True when `tabId` is currently withheld by {@link HIDE_TODOS_AND_WEEKLY_GOALS}.
 * Every surface filters its own tab list through this ONE predicate rather than
 * re-listing the ids, so re-enabling can never half-apply.
 */
export function isTemporarilyHiddenTab(tabId: string): boolean {
  return (
    HIDE_TODOS_AND_WEEKLY_GOALS &&
    (TEMPORARILY_HIDDEN_TAB_IDS as readonly string[]).includes(tabId)
  );
}
