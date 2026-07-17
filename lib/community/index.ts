/**
 * Public surface for the Community feature shared base. Builders import from
 * `@/lib/community`. See docs/plans/community-feature.md.
 */
export type {
  LeaderboardWindow,
  CommunityMemberRow,
  CommunityMemberRowWithEarnings,
  CommunityLeaderboardEntry,
  CommunityDashboardResponse,
  CommunityMemberFacingResponse,
  ImpersonationClaim,
} from "@/lib/community/types";

export {
  COMMUNITY_ORG_TYPE,
  COMMUNITY_HIDDEN_BRAND_NAV,
  isCommunityOrg,
  assertCommunityAllowed,
  blockIfCommunityOrg,
} from "@/lib/community/gating";

export {
  requireCommunityLeader,
} from "@/lib/community/auth";
export type {
  CommunityLeaderResult,
  CommunityLeaderSuccess,
  CommunityLeaderError,
} from "@/lib/community/auth";

export {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MAX_AGE_SEC,
  signImpersonationToken,
  verifyImpersonationToken,
} from "@/lib/community/cookie";

export {
  startImpersonation,
  resolveImpersonation,
  endImpersonation,
  assertNotImpersonatingMutation,
} from "@/lib/community/impersonation";
export type { ImpersonationState } from "@/lib/community/impersonation";

export {
  resolveActingUserId,
} from "@/lib/community/acting-user";
export type {
  ActingUserResult,
  ActingUserError,
} from "@/lib/community/acting-user";

export {
  impersonationCookiePresent,
} from "@/lib/community/impersonation-cookie-presence";
