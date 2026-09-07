import { roadmapRolloutPresentation } from "@/lib/creator/roadmap-rollout";
import { prisma } from "@/lib/prisma";
import { resolveLoginRedirect } from "@/lib/account-home";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { hasAnyAdminGrant } from "@/lib/admin/surfaces";
import { needsCreatorTrialOffer } from "@/lib/plan/creator-trial-rollout";
import { safeLoginDestination } from "./login-continuation-href";

/** A fresh server read only at sign-in completion. Community membership is NOT
 * staff membership; Catalyst creators follow exactly the same offer decision.
 * No Stripe sync, trial claim, enrollment, or billing mutation happens here. */
export async function resolveServerLoginDestination(userId: string, callback: string | null | undefined, now = new Date()): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: {
    role: true, orgType: true, isCreatorEnabled: true, isCoachingAccount: true,
    adminRole: true, adminCapabilities: true, plan: true,
    creatorTrialOfferAt: true, creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true, roadmapRolloutSeenOfferAt: true,
    teamMemberships: { select: { role: true, brand: { select: { orgType: true } } } },
  } });
  if (!user) throw new Error("Login account is unavailable.");
  const homeUser = { ...user, teamMemberships: user.teamMemberships.map(m => ({ role: m.role, orgType: m.brand.orgType })) };
  const creator = user.role === "CREATOR" && !user.isCoachingAccount && user.plan !== "ADMIN" &&
    user.adminRole !== "ADMIN" && !hasAnyAdminGrant(user.adminCapabilities) && !sessionIsEditor(homeUser) && !sessionIsVa(homeUser);
  if (creator && needsCreatorTrialOffer(user, now)) return "/pricing/decide";
  if (creator && roadmapRolloutPresentation(user, now).rolloutPending) return "/roadmap";
  return resolveLoginRedirect(homeUser, safeLoginDestination(callback));
}
