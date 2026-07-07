/**
 * VA session detection — client-safe pure helpers (NO server imports), so both
 * the /va layout (client) and any server routing can share ONE rule.
 *
 * A VA is ORG TEAM STAFF: a team membership whose role is "VA" (rooted in
 * BrandTeamMember.role, surfaced on the session as a `teamMemberships` claim
 * entry). This is deliberately independent of the global `User.role` — VA
 * accounts are provisioned as coaching accounts (global role CREATOR) and
 * their VA-ness lives entirely in the org membership.
 *
 * The middleware /va gate (middleware.ts) is the security boundary; these
 * helpers drive client chrome + convenience routing only.
 */

/** BrandTeamMember.role value marking a virtual-assistant staff seat. */
export const VA_TEAM_ROLE = "VA" as const;

/** The VA workspace landing route. */
export const VA_HOME = "/va" as const;

/** Hard cap on creators a single VA manages (enforced at assignment time). */
export const VA_MAX_CREATORS = 3;

/** Minimal membership-claim shape carried on the session/JWT. */
export interface VaMembershipClaim {
  role?: string;
  orgType?: string;
}

/** Minimal session-user shape these helpers read. */
export interface VaSessionUser {
  role?: string;
  teamMemberships?: VaMembershipClaim[];
}

/** True when ≥1 team membership is a VA staff seat. */
export function hasVaMembership(
  memberships: readonly VaMembershipClaim[] | undefined,
): boolean {
  return (memberships ?? []).some((m) => m.role === VA_TEAM_ROLE);
}

/**
 * True when this session is a VA (org team staff confined to /va).
 *
 * A global BRAND-role org account is never a VA (VAs are provisioned as
 * team-staff coaching accounts). Otherwise, any VA-role membership claim marks
 * the session as a VA.
 */
export function sessionIsVa(user: VaSessionUser | undefined): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasVaMembership(user.teamMemberships);
}
