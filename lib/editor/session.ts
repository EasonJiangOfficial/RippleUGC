/**
 * Editor session detection — client-safe pure helpers (NO server imports), so
 * both the /editor layout (client) and the middleware gate can share ONE rule.
 *
 * An EDITOR is ORG TEAM STAFF: a team membership whose role is "EDITOR" (rooted
 * in BrandTeamMember.role, surfaced on the session as a `teamMemberships` claim
 * entry). This is deliberately independent of the global `User.role` — editor
 * accounts are provisioned as coaching accounts (global role CREATOR) and their
 * editor-ness lives entirely in the org membership. Mirrors lib/va/session.ts.
 *
 * The middleware /editor gate (middleware.ts) is the security boundary; these
 * helpers drive client chrome + convenience routing only.
 */

/** BrandTeamMember.role value marking a video-editor staff seat. */
export const EDITOR_TEAM_ROLE = "EDITOR" as const;

/** The editor workspace landing route. */
export const EDITOR_HOME = "/editor" as const;

/** Minimal membership-claim shape carried on the session/JWT. */
export interface EditorMembershipClaim {
  role?: string;
  orgType?: string;
}

/** Minimal session-user shape these helpers read. */
export interface EditorSessionUser {
  role?: string;
  teamMemberships?: EditorMembershipClaim[];
}

/** True when ≥1 team membership is an EDITOR staff seat. */
export function hasEditorMembership(
  memberships: readonly EditorMembershipClaim[] | undefined,
): boolean {
  return (memberships ?? []).some((m) => m.role === EDITOR_TEAM_ROLE);
}

/**
 * True when this session is an editor (org team staff confined to /editor).
 *
 * A global BRAND-role org account is never an editor (editors are provisioned
 * as team-staff coaching accounts). Otherwise, any EDITOR-role membership claim
 * marks the session as an editor.
 */
export function sessionIsEditor(user: EditorSessionUser | undefined): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasEditorMembership(user.teamMemberships);
}
