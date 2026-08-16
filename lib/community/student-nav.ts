/**
 * Student community nav — the ONE allowlist.
 *
 * Owner, 2026-08-14 / 2026-08-16: students see Course, Opportunities, and
 * Resources. Not Members, not community stats, not a creator-card grid, not
 * rankings. Roadmap / To-Dos / Weekly Goals stay on the LEADER member-ops
 * card and behind their own master toggles; they are not student tabs.
 *
 * Client-safe: no imports. CommunityMemberTabs and CreatorProgramNav both
 * read this list so a tab can never exist in one place and not the other.
 */

export const STUDENT_NAV_TAB_IDS = [
  "course",
  "opportunities",
  "resources",
] as const;

export type StudentNavTabId = (typeof STUDENT_NAV_TAB_IDS)[number];

/** Tabs a student must never see, even as a deep-link target. */
export const HIDDEN_STUDENT_NAV_TAB_IDS = [
  "members",
  "roadmap",
  "todos",
  "weekly-goals",
] as const;

export function isStudentNavTab(tabId: string): tabId is StudentNavTabId {
  return (STUDENT_NAV_TAB_IDS as readonly string[]).includes(tabId);
}

export function isHiddenStudentNavTab(tabId: string): boolean {
  return (HIDDEN_STUDENT_NAV_TAB_IDS as readonly string[]).includes(tabId);
}

/**
 * The tabs a student actually sees after org flags.
 *
 *  - Course — fail OPEN (absent / true → shown). Hidden only when the
 *    Course member block is off.
 *  - Opportunities — fail CLOSED (must be explicitly on). Same as the
 *    Opportunities master toggle on CommunityMemberTabs.
 *  - Resources — always shown. GET-only on the member surface.
 */
export function visibleStudentNavTabs(flags: {
  courseEnabled?: boolean;
  opportunitiesEnabled?: boolean;
}): StudentNavTabId[] {
  return STUDENT_NAV_TAB_IDS.filter((id) => {
    if (id === "course") return flags.courseEnabled !== false;
    if (id === "opportunities") return flags.opportunitiesEnabled === true;
    return true;
  });
}
