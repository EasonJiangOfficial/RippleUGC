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

/**
 * DEFAULT cap on creators a single VA manages, and the fallback when a VA has no
 * VaProfile row. The effective cap is now per-VA (VaProfile.maxCreators) —
 * resolve it with `resolveVaMaxCreators`, which falls back to this constant.
 */
export const VA_MAX_CREATORS = 3;

/**
 * The effective per-VA creator cap: the VA's own `VaProfile.maxCreators` when a
 * profile row exists, else the default `VA_MAX_CREATORS`. Pure + client-safe —
 * every server capacity gate loads the profile INSIDE its transaction and passes
 * it here, so the cap compared against the in-tx count is always the VA's own.
 */
export function resolveVaMaxCreators(
  profile: { maxCreators: number } | null | undefined,
): number {
  return profile?.maxCreators ?? VA_MAX_CREATORS;
}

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
