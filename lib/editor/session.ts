/**
 * Editor session detection — client-safe pure helpers (NO server imports), so
 * both the /editor layout (client) and the middleware gate can share ONE rule.
 *
 * Editor staff = BrandTeamMember.role "EDITOR" (video editor) or "HEAD_EDITOR"
 * (lead editor who can also assign students to editors). Both use /editor.
 */
/** BrandTeamMember.role value marking a video-editor staff seat. */
export const EDITOR_TEAM_ROLE = "EDITOR" as const;

/** Lead editor — full editor workspace + assign students to editors. */
export const HEAD_EDITOR_TEAM_ROLE = "HEAD_EDITOR" as const;

/** Roles that grant access to the /editor workspace. */
export const EDITOR_STAFF_ROLES = [
  EDITOR_TEAM_ROLE,
  HEAD_EDITOR_TEAM_ROLE,
] as const;

export type EditorStaffRole = (typeof EDITOR_STAFF_ROLES)[number];

/** The editor workspace landing route. */
export const EDITOR_HOME = "/editor" as const;

export interface EditorMembershipClaim {
  role?: string;
  orgType?: string;
}

export interface EditorSessionUser {
  role?: string;
  teamMemberships?: EditorMembershipClaim[];
}

export function isEditorStaffRole(role: string): role is EditorStaffRole {
  return (EDITOR_STAFF_ROLES as readonly string[]).includes(role);
}

/** True when ≥1 team membership is editor staff (EDITOR or HEAD_EDITOR). */
export function hasEditorMembership(
  memberships: readonly EditorMembershipClaim[] | undefined,
): boolean {
  return (memberships ?? []).some((m) => isEditorStaffRole(m.role ?? ""));
}

/** True when ≥1 membership is HEAD_EDITOR. */
export function hasHeadEditorMembership(
  memberships: readonly EditorMembershipClaim[] | undefined,
): boolean {
  return (memberships ?? []).some((m) => m.role === HEAD_EDITOR_TEAM_ROLE);
}

export function sessionIsEditor(user: EditorSessionUser | undefined): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasEditorMembership(user.teamMemberships);
}

export function sessionIsHeadEditor(user: EditorSessionUser | undefined): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasHeadEditorMembership(user.teamMemberships);
}
