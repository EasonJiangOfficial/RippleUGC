/**
 * Server-side creator onboarding roadmap loaders.
 */
import { prisma } from "@/lib/prisma";
import { getPlanStatus, type Plan } from "@/lib/plan";
import {
  buildCreatorOnboardingRoadmap,
  requiresDriveForPlan,
  type CreatorOnboardingRoadmap,
} from "@/lib/creator/onboarding-roadmap-shared";
import { isDiscordLinkConfigured } from "@/lib/discord/community-config";
import { getPartnerCallBookingUrl } from "@/lib/site-settings";
import { resolvePartnerCallState } from "@/lib/creator/partner-call";
import { planTierFromDb } from "@/lib/plan-tiers";

export * from "@/lib/creator/onboarding-roadmap-shared";

export async function loadCreatorOnboardingSignals(userId: string) {
  const status = await getPlanStatus(userId);
  const plan = (status?.plan ?? "FREE") as Plan;
  const isTrialing = Boolean(status?.trial?.isTrialing);
  const requiresDrive = requiresDriveForPlan(plan, isTrialing);

  const [
    campaignCount,
    linkedDriveCount,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    onboardingUser,
    partnerCallBookingUrl,
  ] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      prisma.driveWatchFolder.count({ where: { userId, driveTokenExpiry: { not: null } } }),
      // A DISCONNECTED account (disconnectedAt set) no longer backs a live
      // platform connection — only a live one should satisfy the "accounts"
      // step, which gates /finances. Matches the `disconnectedAt: null`
      // convention used everywhere else a "live account" is counted (e.g.
      // lib/brand-inspiration.ts, lib/token-refresh.ts).
      prisma.connectedAccount.count({ where: { userId, disconnectedAt: null } }),
      prisma.scheduledPost.count({
        where: {
          userId,
          // PARTIALLY_PUBLISHED belongs here, not in publishedPostCount: it
          // sits between PUBLISHING and its terminal states (PUBLISHED /
          // FAILED) in the worker's state machine (lib/posts/status-transitions.ts),
          // and both of ITS neighbors (PUBLISHING, FAILED) are already counted
          // as "planned" here — a mixed-result publish attempt is exactly as
          // much "planned" as an in-flight or fully-failed one. It's
          // deliberately excluded from publishedPostCount below, which means
          // "every target succeeded" for the "publish" step's "your first
          // post goes live" copy — a partial success isn't that yet.
          status: {
            in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED"],
          },
        },
      }),
      prisma.scheduledPost.count({ where: { userId, status: "PUBLISHED" } }),
      // The two 2026-08-08 onboarding gates. One row, two columns — both are
      // plain nullable fields on User, so this is a single indexed lookup
      // rather than two more counts.
      prisma.user.findUnique({
        where: { id: userId },
        select: { discordUserId: true, partnerCallBookedAt: true },
      }),
      // Cached 30s in lib/site-settings.ts, so this is not a per-request query
      // in practice. Null (unset/blank/non-http) ⇒ the partner-call step is
      // skipped, never blocked.
      getPartnerCallBookingUrl(),
    ]);

  const partnerCall = resolvePartnerCallState({
    // planTierFromDb, not a cast: `plan` is the RAW Prisma enum and can still
    // be the ULTRA tombstone, which is not a PlanTier.
    plan: planTierFromDb(plan),
    bookingUrlConfigured: partnerCallBookingUrl !== null,
    selfAttestedBooked: onboardingUser?.partnerCallBookedAt != null,
    // The already-set-up escape hatch. Same count the "accounts" step uses, so
    // the two can never disagree about what "has accounts" means.
    accountCount,
  });

  return {
    campaignCount,
    driveLinked: linkedDriveCount > 0,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    requiresDrive,
    // ⚠️ Reads process.env, NOT the database. False on every environment today
    // (no DISCORD_CLIENT_ID), which is exactly the state that must SKIP the
    // Discord step rather than block on it.
    discordLinkConfigured: isDiscordLinkConfigured(),
    discordLinked: onboardingUser?.discordUserId != null,
    partnerCallRequired: partnerCall.required,
    partnerCallSatisfied: partnerCall.satisfied,
    effectivePlan: plan,
    isTrialing,
  };
}

export async function getCreatorOnboardingRoadmap(userId: string): Promise<CreatorOnboardingRoadmap> {
  const loaded = await loadCreatorOnboardingSignals(userId);
  const { effectivePlan, isTrialing: _t, ...signals } = loaded;
  return buildCreatorOnboardingRoadmap(signals, effectivePlan);
}
