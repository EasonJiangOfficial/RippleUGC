/**
 * Workspace-routing rules for team memberships (coaching accounts).
 *
 * THE home-workspace rule — applied EVERYWHERE a session's org workspace is
 * chosen (the /login landing, AppLayout's coach reroute, the Sidebar's coach
 * nav + workspace links, and the /brand + /community layout guards), and
 * mirrored server-side by lib/brand-auth.ts / lib/community/auth.ts:
 *
 *   1. A membership counts toward a workspace ONLY when its `orgType` claim
 *      is present and matches. A membership claim with a MISSING `orgType`
 *      (JWT minted before the claim existed) counts for NOTHING — fail
 *      closed (Bugbot: a stale token must not open the brand workspace).
 *      Claims refresh on every sign-in and via the ~5-min role re-check in
 *      lib/auth.ts, so the fallout is a few minutes on the creator
 *      dashboard, never a wrong-workspace grant.
 *   2. BRAND wins over COMMUNITY when memberships span both org kinds —
 *      deterministic regardless of claim-array order (Bugbot:
 *      `teamMemberships[0]` depended on arbitrary DB row order).
 *
 * Client-safe: pure functions, no server imports — same contract as
 * lib/community/constants.ts (import directly, never via a barrel).
 */
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** Org sub-type discriminator for a standard brand org (prisma `OrgType`). */
export const BRAND_ORG_TYPE = "BRAND" as const;

/** The membership claim shape carried on the session/JWT. */
export interface WorkspaceMembership {
  orgType?: string;
  // Team-membership claims surfaced on the session carry the BrandTeamMember
  // role (VA / EDITOR / MANAGER / …). hasBrandMembership only reads orgType,
  // but the same claim shape flows into the editor/VA session guards
  // (sessionIsVa / sessionIsEditor read `role`) via AccountHomeUser, so the
  // type declares it (optional — a bare BRAND-org claim may omit it).
  role?: string;
}

export type WorkspaceKind = typeof BRAND_ORG_TYPE | typeof COMMUNITY_ORG_TYPE;

/** Minimal session-user shape the workspace guards read. */
export interface WorkspaceSessionUser {
  role?: string;
  orgType?: string;
  teamMemberships?: WorkspaceMembership[];
  // Dual-account creator opt-in (lib/auth.ts claim). Present on every session
  // (default false); only `true` unlocks the creator switch below.
  isCreatorEnabled?: boolean;
}

/** Landing route for the creator context (the switch target). */
export const CREATOR_WORKSPACE_HOME = "/dashboard" as const;

/** True when ≥1 membership verifiably belongs to a BRAND org (fail closed). */
export function hasBrandMembership(
  memberships: readonly WorkspaceMembership[],
): boolean {
  return memberships.some((m) => m.orgType === BRAND_ORG_TYPE);
}

/** True when ≥1 membership verifiably belongs to a COMMUNITY org. */
export function hasCommunityMembership(
  memberships: readonly WorkspaceMembership[],
): boolean {
  return memberships.some((m) => m.orgType === COMMUNITY_ORG_TYPE);
}

/**
 * The deterministic home workspace for a set of membership claims:
 * BRAND if any brand-org membership exists, else COMMUNITY if any
 * community-org membership exists, else null (no verifiable org —
 * including the stale-claims case where every `orgType` is missing).
 */
export function resolveHomeWorkspace(
  memberships: readonly WorkspaceMembership[],
): WorkspaceKind | null {
  if (hasBrandMembership(memberships)) return BRAND_ORG_TYPE;
  if (hasCommunityMembership(memberships)) return COMMUNITY_ORG_TYPE;
  return null;
}

/** Dashboard landing path for a workspace kind. */
export function workspaceDashboard(
  kind: WorkspaceKind,
): "/brand/dashboard" | "/community/dashboard" {
  return kind === COMMUNITY_ORG_TYPE
    ? "/community/dashboard"
    : "/brand/dashboard";
}

/**
 * True when this session may use the /brand/* workspace.
 *
 * BRAND-role org accounts qualify unless their org is a COMMUNITY (the
 * session layer always materialises `orgType`, defaulting to BRAND, so the
 * owner check is equivalent to an explicit BRAND match). TEAM MEMBERS
 * qualify only via a membership whose `orgType` claim IS "BRAND" — a
 * missing claim grants nothing (fail closed; see module header).
 */
export function sessionHasBrandAccess(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") {
    return user.orgType !== COMMUNITY_ORG_TYPE;
  }
  return hasBrandMembership(user.teamMemberships ?? []);
}

/**
 * True when this session should see the "Creator" workspace-switch entry: an
 * ORG-side session — a brand OR community org OWNER, or a verifiable BRAND-org
 * OR COMMUNITY-org team member — that has opted INTO a creator account. Both
 * halves are required — the flag alone on a pure creator is a no-op (they
 * already live in the creator app), and org access alone (no opt-in) must never
 * surface the switch. Community was folded in alongside brand (round-3 dual
 * accounts): a flagged community leader/member gets the same creator switch a
 * flagged brand leader/member does; fail-closed posture is inherited from
 * sessionHasBrandAccess / sessionHasCommunityAccess (a missing `orgType`
 * membership claim grants nothing). Pure + client-safe so the sidebar and its
 * tests share ONE rule.
 */
export function sessionCanSwitchToCreator(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  return (
    user.isCreatorEnabled === true &&
    (sessionHasBrandAccess(user) || sessionHasCommunityAccess(user))
  );
}

/**
 * True when this session is a brand TEAM MEMBER seat (manager / editor / VA), as
 * opposed to the org OWNER or a plain standalone creator.
 *
 * This is the eligibility rail for the staff-side "Enable creator account"
 * affordance (WorkspaceSidebar): a team member with a verifiable BRAND-org
 * membership qualifies. Both exclusions are load-bearing —
 *   - the org OWNER (role "BRAND") opts in via the settings CreatorAccountCard,
 *     NOT the staff sidebar (a delegated seat must never flip the owner's flag),
 *   - a plain standalone creator has NO membership, so the affordance would be
 *     meaningless (they are already a creator).
 * A missing `orgType` claim grants nothing (fail closed; see module header) —
 * the JWT refreshes on sign-in and the ~5-min role re-check.
 *
 * NOTE: this is opt-in ELIGIBILITY only, not access. Whether the flag actually
 * unlocks anything is enforced by the middleware (the role=BRAND creator wall +
 * the editor/VA confinement allowlist), never by this pure UI predicate.
 */
export function sessionIsBrandTeamMember(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasBrandMembership(user.teamMemberships ?? []);
}

/** Membership roles that may create a creator account (case-exact; mirrors the
 * server gate in lib/creator/creator-account-gate.ts). */
const CREATOR_ENABLE_MEMBER_ROLES: ReadonlySet<string> = new Set([
  "MANAGER",
  "OWNER",
]);

/**
 * True when this session may CREATE a creator account (dual-account opt-in): the
 * org OWNER (role "BRAND", both brand and community orgs) OR a delegated seat
 * whose membership role is MANAGER or OWNER on a verifiable org.
 *
 * This is the role rail the owner directive added: EDITOR / HEAD_EDITOR / VA (or
 * any unknown role) must NEVER see or reach the "Enable creator account"
 * affordance — only managers and owners may. It mirrors the server authority
 * (POST /api/user/enable-creator → canCreateCreatorAccount) so the UI shows the
 * affordance exactly when the endpoint would accept it.
 *
 * Fail closed on a stale (missing-orgType) membership claim — a MANAGER seat
 * whose claim predates orgType grants nothing here until the JWT refreshes (the
 * server gate, keyed on live BrandTeamMember rows, remains the real authority).
 * Pure + client-safe so the sidebar and its tests share ONE rule.
 */
export function sessionIsOrgManagerOrOwner(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  // Org owner — the org's own account (role "BRAND"), for BOTH org types.
  if (user.role === "BRAND") return true;
  // A delegated seat qualifies ONLY as MANAGER or OWNER on a verifiable org.
  return (user.teamMemberships ?? []).some(
    (m) =>
      (m.orgType === BRAND_ORG_TYPE || m.orgType === COMMUNITY_ORG_TYPE) &&
      m.role != null &&
      CREATOR_ENABLE_MEMBER_ROLES.has(m.role),
  );
}

/**
 * True when this session is a COMMUNITY TEAM MEMBER seat (editor / VA / manager
 * on a community's staff), as opposed to the community OWNER or a plain
 * standalone creator. The community mirror of {@link sessionIsBrandTeamMember}
 * (round-3 dual accounts).
 *
 * This is the community half of the staff-side "Enable creator account"
 * eligibility rail (WorkspaceSidebar): a team member with a verifiable
 * COMMUNITY-org membership qualifies. Both exclusions are load-bearing, exactly
 * as on the brand side —
 *   - the community OWNER (role "BRAND") opts in via the settings
 *     CreatorAccountCard (on the unified /settings page, feature #71), NOT the
 *     staff sidebar,
 *   - a plain standalone creator has NO membership, so the affordance would be
 *     meaningless.
 * A missing `orgType` claim grants nothing (fail closed; see module header).
 *
 * NOTE: opt-in ELIGIBILITY only, not access — the middleware creator wall +
 * editor/VA confinement still enforce what the flag actually unlocks.
 */
export function sessionIsCommunityTeamMember(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return false;
  return hasCommunityMembership(user.teamMemberships ?? []);
}

/**
 * True when this session may use the /community/* workspace: the community
 * org account itself (BRAND role + COMMUNITY orgType) or a team member with
 * ≥1 verifiable COMMUNITY-org membership. Server-side,
 * `requireCommunityLeader` resolves the SAME membership set (it filters
 * BrandTeamMember rows by the org's `orgType`), so any session admitted
 * here can also use the community APIs.
 */
export function sessionHasCommunityAccess(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") {
    return user.orgType === COMMUNITY_ORG_TYPE;
  }
  return hasCommunityMembership(user.teamMemberships ?? []);
}

/**
 * True when ≥1 membership is an OWNER seat verifiably belonging to a `kind`
 * org. Fail-closed on a missing `orgType` claim (an OWNER seat with no orgType
 * grants nothing) — same posture as {@link hasBrandMembership}. The org OWNER's
 * own session (role BRAND) always carries a synthetic OWNER membership for its
 * org (lib/auth.ts), so ownership can be read off the membership set uniformly
 * for both the org's own record AND a delegated OWNER seat on a SEPARATE org.
 */
function ownsOrgOfKind(
  memberships: readonly WorkspaceMembership[],
  kind: WorkspaceKind,
): boolean {
  return memberships.some((m) => m.role === "OWNER" && m.orgType === kind);
}

/**
 * True when this session OWNS a brand org — the visibility key for the brand
 * settings group (feature #71 dual-account fix). Ownership, NOT primary role:
 *   - the org's own record (role BRAND, non-COMMUNITY orgType), OR
 *   - a creator-primary session (role !== BRAND) holding an OWNER seat on a
 *     BRAND org (a true dual account — separate creator identity + owned org).
 * A NON-owner staff seat (VA / EDITOR / MANAGER) never qualifies — its
 * membership `role` is not "OWNER" — which is exactly the confinement the old
 * `role === "BRAND" &&` gate on /settings enforced, now expressed as ownership.
 * Fail-closed on a stale (missing-orgType) OWNER claim.
 */
export function sessionOwnsBrandOrg(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return user.orgType !== COMMUNITY_ORG_TYPE;
  return ownsOrgOfKind(user.teamMemberships ?? [], BRAND_ORG_TYPE);
}

/**
 * True when this session OWNS a community org — the community mirror of
 * {@link sessionOwnsBrandOrg}: the community org's own record (role BRAND +
 * COMMUNITY orgType) OR a creator-primary session holding an OWNER seat on a
 * COMMUNITY org. Non-owner community staff (VA / EDITOR / MANAGER) never
 * qualify. Fail-closed on a stale (missing-orgType) OWNER claim.
 */
export function sessionOwnsCommunityOrg(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return user.orgType === COMMUNITY_ORG_TYPE;
  return ownsOrgOfKind(user.teamMemberships ?? [], COMMUNITY_ORG_TYPE);
}

/** Membership roles that MANAGE an org for settings purposes: OWNER or MANAGER.
 * Matches the grant of `requireOrgSession` (lib/brand-auth.ts) — which collapses
 * the org account to teamRole OWNER and any membership to MANAGER — the rail for
 * the shared org routes and the community settings API. (Some BRAND-surface
 * cards are stricter, OWNER-only server-side — see {@link sessionManagesBrandOrg}.)
 * EDITOR / HEAD_EDITOR / VA are deliberately excluded (staff confinement),
 * matching sessionIsOrgManagerOrOwner. */
const ORG_MANAGER_ROLES: ReadonlySet<string> = new Set(["OWNER", "MANAGER"]);

/**
 * True when ≥1 membership is an OWNER **or MANAGER** seat verifiably belonging
 * to a `kind` org. Fail-closed on a missing `orgType` claim (a seat with no
 * orgType grants nothing) — same posture as {@link ownsOrgOfKind}, just widened
 * from owner-only to the OWNER|MANAGER set the shared org routes admit.
 */
function managesOrgOfKind(
  memberships: readonly WorkspaceMembership[],
  kind: WorkspaceKind,
): boolean {
  return memberships.some(
    (m) => m.role != null && ORG_MANAGER_ROLES.has(m.role) && m.orgType === kind,
  );
}

/**
 * True when this session may MANAGE a brand org — the visibility key for the
 * brand settings group (feature #71, round-2 dual-account fix). Widens
 * {@link sessionOwnsBrandOrg} from owner-only to OWNER|MANAGER so a creator
 * ASSIGNED to a brand (a MANAGER seat — the real, populated "dual account"
 * shape) sees the brand group. NOTE the brand surface only PARTIALLY honors a
 * manager server-side: the shared org routes admit OWNER|MANAGER, but brand
 * settings PATCH + delete are OWNER-only (requireBrandOwner → 403 for managers),
 * so those cards render read-only-in-effect for a manager — a known follow-up,
 * not a gate defect. Ownership semantics for the org's OWN record (role BRAND,
 * non-COMMUNITY orgType) are unchanged. A NON-manager staff seat (EDITOR /
 * HEAD_EDITOR / VA) never qualifies; fail-closed on a stale (missing-orgType) claim.
 */
export function sessionManagesBrandOrg(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return user.orgType !== COMMUNITY_ORG_TYPE;
  return managesOrgOfKind(user.teamMemberships ?? [], BRAND_ORG_TYPE);
}

/**
 * True when this session may MANAGE a community org — the community mirror of
 * {@link sessionManagesBrandOrg}: the community org's own record (role BRAND +
 * COMMUNITY orgType) OR a non-BRAND session holding an OWNER **or MANAGER** seat
 * on a COMMUNITY org (the populated dual-account shape — e.g. a creator managing
 * a community). EDITOR / HEAD_EDITOR / VA community staff never qualify;
 * fail-closed on a stale (missing-orgType) claim.
 */
export function sessionManagesCommunityOrg(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") return user.orgType === COMMUNITY_ORG_TYPE;
  return managesOrgOfKind(user.teamMemberships ?? [], COMMUNITY_ORG_TYPE);
}

/**
 * True when this session's home is the community workspace — used by the
 * /brand layout to bounce community-only sessions to /community/dashboard
 * instead of the creator dashboard. Follows the home rule: community is
 * home only when NO brand-org membership exists.
 */
export function sessionBelongsInCommunity(
  user: WorkspaceSessionUser | undefined,
): boolean {
  if (!user) return false;
  if (user.role === "BRAND") {
    return user.orgType === COMMUNITY_ORG_TYPE;
  }
  return resolveHomeWorkspace(user.teamMemberships ?? []) === COMMUNITY_ORG_TYPE;
}
