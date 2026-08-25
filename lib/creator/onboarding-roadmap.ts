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

export * from "@/lib/creator/onboarding-roadmap-shared";

export async function loadCreatorOnboardingSignals(userId: string) {
  const status = await getPlanStatus(userId);
  const plan = (status?.plan ?? "FREE") as Plan;
  const isTrialing = Boolean(status?.trial?.isTrialing);
  const requiresDrive = requiresDriveForPlan(plan, isTrialing);

  const [ownedCampaignCount, joinedDealCount, linkedDriveCount, accountCount, plannedPostCount, publishedPostCount] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      prisma.connectedAccount.count({
        where: { userId, campaignId: { not: null }, disconnectedAt: null },
      }),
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
    ]);

  return {
    campaignCount: ownedCampaignCount + joinedDealCount,
    driveLinked: linkedDriveCount > 0,
    accountCount,
    plannedPostCount,
    publishedPostCount,
    requiresDrive,
    effectivePlan: plan,
    isTrialing,
  };
}

export async function getCreatorOnboardingRoadmap(userId: string): Promise<CreatorOnboardingRoadmap> {
  const loaded = await loadCreatorOnboardingSignals(userId);
  const { effectivePlan, isTrialing: _t, ...signals } = loaded;
  return buildCreatorOnboardingRoadmap(signals, effectivePlan);
}
