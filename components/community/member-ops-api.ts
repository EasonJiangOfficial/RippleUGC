/**
 * The org-scoped API prefix the leader "member ops" cards fetch from.
 *
 * The four cards behind {@link CreatorMemberOpsCard} (roadmap progress,
 * personal to-dos, weekly goals, personal info/notes) are rendered on BOTH the
 * community leader's creator-detail page AND the brand leader's — the two
 * pages are otherwise near-identical twins, and the owner's standing rule is
 * that a feature present on one side should be present on the other unless it
 * is genuinely side-specific (money is brand-only; membership/opportunities is
 * community-only — leader member-ops is neither).
 *
 * Each side has its OWN route family under its OWN auth guard
 * (`requireCommunityLeader` vs `requireBrandSession`), so the cards take the
 * prefix explicitly rather than defaulting: a missing prop must be a type
 * error, never a silent cross-org fetch from the wrong surface.
 */
export type MemberOpsApiPrefix =
  | "/api/community/creators"
  | "/api/brand/creators";

/**
 * The org SETTINGS endpoint that belongs to a given member-ops lens.
 *
 * Derived from the prefix rather than passed as a second prop so the two can
 * never disagree: a card mounted with the brand routes always reads the BRAND
 * org's settings. Used by CreatorMemberOpsCard to resolve the org-wide To-Dos +
 * Weekly Goals master toggle (`User.todosAndWeeklyGoalsEnabled`) — the SAME two
 * endpoints components/layout/Sidebar.tsx already reads its org feature flags
 * from, and both are readable by any leader/team member of the org.
 */
export const MEMBER_OPS_SETTINGS_ENDPOINT: Record<MemberOpsApiPrefix, string> = {
  "/api/community/creators": "/api/community/settings",
  "/api/brand/creators": "/api/brand/settings",
};
