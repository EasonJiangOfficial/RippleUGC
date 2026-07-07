/**
 * Post-onboarding home routing — ONE rule for where a user lands when their
 * onboarding tour ends (skipped OR completed).
 *
 * Mirrors the post-login workspace rules in lib/team/workspace.ts:
 *   - CREATOR accounts → the post planner (`/posts/create`).
 *   - BRAND-role org accounts → their org workspace dashboard. A community
 *     org (orgType === "COMMUNITY", see lib/community/constants.ts) homes in
 *     `/community/dashboard`; every other org account in `/brand/dashboard`.
 *     Routing the community case directly avoids the /brand/dashboard →
 *     guard-bounce → /community/dashboard double hop (app/brand/layout.tsx
 *     would still bounce them, so this is a UX shortcut, not a security
 *     boundary — the layout guards remain the enforcement layer).
 *
 * Client-safe: pure function, no server imports. Import COMMUNITY_ORG_TYPE
 * from lib/community/constants directly — never via the `@/lib/community`
 * barrel (it re-exports server-only modules and breaks `next build`).
 */
import {
  BRAND_ORG_TYPE,
  workspaceDashboard,
} from "@/lib/team/workspace";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** Minimal session-user shape needed to pick the post-onboarding home. */
export interface OnboardingSessionUser {
  role?: string;
  orgType?: string;
}

/** The creator-side landing after onboarding ends. */
export const CREATOR_HOME = "/posts/create" as const;

export type OnboardingHome =
  | typeof CREATOR_HOME
  | ReturnType<typeof workspaceDashboard>;

/**
 * Resolve the home route for a session whose onboarding just ended.
 *
 * A missing/undefined user falls back to the creator dashboard — the
 * onboarding pages only render for authenticated users, so this is purely a
 * defensive default. A BRAND-role user with a missing `orgType` is treated
 * as a standard brand org, matching the session layer (lib/auth.ts defaults
 * `orgType` to "BRAND" when materialising the claim).
 */
export function resolveOnboardingHome(
  user: OnboardingSessionUser | null | undefined,
): OnboardingHome {
  if (user?.role === "BRAND") {
    return workspaceDashboard(
      user.orgType === COMMUNITY_ORG_TYPE ? COMMUNITY_ORG_TYPE : BRAND_ORG_TYPE,
    );
  }
  return CREATOR_HOME;
}
