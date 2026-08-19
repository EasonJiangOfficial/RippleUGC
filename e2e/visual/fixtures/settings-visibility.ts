/**
 * Fixture for the Settings -> "What people see" harness. Plain object, shaped
 * like the GET /api/community/settings payload the two cards read. Never a
 * live query.
 *
 * `hiddenNavItems` deliberately carries real `staff:<role>:*` keys: they are
 * exactly what a Save-after-a-failed-load used to wipe, and they are what the
 * Team members tab must still show selected after a SUCCESSFUL load.
 *
 * `showMemberDashboardRoadmap: false` is deliberately present too. It is a
 * legacy CREATOR-era value (the Creators tab wrote it until #1331 re-pointed
 * that toggle to `roadmapEnabled`), so the Team members tab must NOT show
 * Roadmap switched off for manager/editor/VA on account of it.
 */
export const SETTINGS_VISIBILITY_FIXTURE = {
  hiddenNavItems: ["staff:va:roadmap", "staff:editor:card:analytics"],
  hiddenMemberBlocks: ["course"],
  roadmapEnabled: true,
  todosAndWeeklyGoalsEnabled: true,
  opportunitiesEnabled: true,
  alertsEnabled: true,
  showMemberDashboardRoadmap: false,
  showMemberDashboardTodos: true,
  showMemberCommunityAnalytics: true,
} as const;
