/**
 * Student / member community nav — the ONE allowlist.
 *
 * #1320 hardcoded Course / Opportunities / Resources and hid the dashboard.
 * Members must always be able to open the community dashboard. Member blocks
 * hide widgets on that page; they do not drop the page or its nav link.
 *
 * Member dashboard card (existing keys, not Sidebar Items):
 *  - showMemberDashboardRoadmap → Roadmap tab
 *  - showMemberDashboardTodos → To-Dos + Weekly Goals tabs
 *  - showMemberCommunityAnalytics → widgets on the dashboard (not the tab)
 *
 * Features masters still AND with those flags. Course / Opportunities /
 * Resources keep their existing gates. Sidebar Items (hiddenNavItems) is
 * creator-only and is never read here.
 *
 * Client-safe: no imports. CommunityMemberTabs and CreatorProgramNav both
 * read this list so a tab can never exist in one place and not the other.
 */

export const STUDENT_NAV_TAB_IDS = [
  "dashboard",
  "course",
  "recorded-calls",
  "roadmap",
  "opportunities",
  "todos",
  "weekly-goals",
  "resources",
] as const;

export type StudentNavTabId = (typeof STUDENT_NAV_TAB_IDS)[number];

/** Retired roster tab — never a student target. Dashboard is the page. */
export const HIDDEN_STUDENT_NAV_TAB_IDS = ["members"] as const;

export function isStudentNavTab(tabId: string): tabId is StudentNavTabId {
  return (STUDENT_NAV_TAB_IDS as readonly string[]).includes(tabId);
}

export function isHiddenStudentNavTab(tabId: string): boolean {
  return (HIDDEN_STUDENT_NAV_TAB_IDS as readonly string[]).includes(tabId);
}

export interface StudentNavFlags {
  courseEnabled?: boolean;
  recordedCallsEnabled?: boolean;
  opportunitiesEnabled?: boolean;
  roadmapEnabled?: boolean;
  todosAndWeeklyGoalsEnabled?: boolean;
  showMemberDashboardRoadmap?: boolean;
  showMemberDashboardTodos?: boolean;
  dashboardEnabled?: boolean;
  resourcesEnabled?: boolean;
}

/**
 * The tabs a student actually sees after org flags.
 *
 *  - Dashboard — fail OPEN. Hidden when the Dashboard member block is off.
 *  - Course — fail OPEN. Hidden only when the Course member block is off.
 *  - Roadmap — Member dashboard + Features master, both fail OPEN.
 *  - Opportunities — fail OPEN. Hidden only when the Features master is
 *    explicitly false. Missing / null / undefined = shown.
 *  - To-Dos / Weekly Goals — Member dashboard + Features master, fail OPEN.
 *  - Resources — fail OPEN. Hidden when the Resources member block is off.
 */
export function visibleStudentNavTabs(
  flags: StudentNavFlags = {},
): StudentNavTabId[] {
  const dashboardOn = flags.dashboardEnabled !== false;
  const courseOn = flags.courseEnabled !== false;
  const recordedCallsOn = flags.recordedCallsEnabled !== false;
  const opportunitiesOn = flags.opportunitiesEnabled !== false;
  const roadmapOn = flags.roadmapEnabled !== false;
  const todosOn = flags.todosAndWeeklyGoalsEnabled !== false;
  const resourcesOn = flags.resourcesEnabled !== false;

  return STUDENT_NAV_TAB_IDS.filter((id) => {
    if (id === "dashboard") return dashboardOn;
    if (id === "course") return courseOn;
    if (id === "recorded-calls") return recordedCallsOn;
    if (id === "roadmap") return roadmapOn;
    if (id === "opportunities") return opportunitiesOn;
    if (id === "todos" || id === "weekly-goals") return todosOn;
    if (id === "resources") return resourcesOn;
    return false;
  });
}
