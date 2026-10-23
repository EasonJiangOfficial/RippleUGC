import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { hasAnyAdminGrant } from "@/lib/admin/surfaces";

/** Same current identity boundary for login and the roadmap payload. */
export function isRoadmapRolloutCreator(user: {
  role?: string; plan?: string; adminRole?: string; adminCapabilities?: string[];
  isCoachingAccount?: boolean; teamMemberships?: {role?: string; orgType?: string}[];
} | null | undefined): boolean {
  return !!user && user.role === "CREATOR" && !user.isCoachingAccount &&
    user.plan !== "ADMIN" && user.adminRole !== "ADMIN" &&
    !hasAnyAdminGrant(user.adminCapabilities) && !sessionIsEditor(user) && !sessionIsVa(user);
}

/** Presentation only. Trial/paid choice activates the guide; no achievement resets. */
export interface RoadmapRolloutUser {
  creatorTrialOfferAt?: Date | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  roadmapRolloutSeenOfferAt?: Date | null;
}
export function roadmapRolloutPresentation(user: RoadmapRolloutUser | null | undefined, now = new Date()) {
  const offer = user?.creatorTrialOfferAt;
  const active = !!offer && offer <= now && !!(user?.creatorTrialAcceptedAt || user?.creatorTrialCompletedAt);
  return {
    rolloutVersion: active ? offer.toISOString() : null,
    rolloutPending: active && (!user?.roadmapRolloutSeenOfferAt || user.roadmapRolloutSeenOfferAt.getTime() !== offer.getTime()),
  };
}
