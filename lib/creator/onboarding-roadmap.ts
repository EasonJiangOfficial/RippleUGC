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

  const [campaignCount, linkedDriveCount, accountCount, plannedPostCount, publishedPostCount] =
    await Promise.all([
      prisma.campaign.count({ where: { userId, archivedAt: null } }),
      prisma.driveWatchFolder.count({ where: { userId, driveTokenExpiry: { not: null } } }),
      prisma.connectedAccount.count({ where: { userId } }),
      prisma.scheduledPost.count({
        where: {
          userId,
          status: { in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING", "PUBLISHED", "FAILED"] },
        },
      }),
      prisma.scheduledPost.count({ where: { userId, status: "PUBLISHED" } }),
    ]);

  return {
    campaignCount,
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
