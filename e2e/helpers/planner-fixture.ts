import { TEST_USER_EMAIL } from '../helpers';
import { withPrisma } from './db';

const NAME = 'E2E Planner Interaction Fixture';

/** A targetless, null-video draft: the creation-form mode of the planner.
 * Matches the draft API before target selection. No jobs or debits. */
export async function seedPlannerFixture(): Promise<void> {
  await cleanupPlannerFixture();
  await withPrisma(async prisma => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: TEST_USER_EMAIL } });
    const campaign = await prisma.campaign.create({ data: {
      userId: user.id, name: NAME, dailyVideos: 1, color: '#2563eb',
    } });
    await prisma.connectedAccount.create({ data: {
      userId: user.id, campaignId: campaign.id, platform: 'INSTAGRAM',
      provider: 'POST_FOR_ME', platformUserId: 'e2e-planner-fixture',
      providerAccountId: 'sa_e2e_planner_fixture', username: 'qa_planner_fixture',
      accessToken: 'qa-local-fixture',
    } });
    await prisma.scheduledPost.create({ data: {
      userId: user.id, campaignId: campaign.id, description: 'E2E planner draft',
      status: 'SCHEDULED', publishJobId: null, scheduledAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
    } });
  });
}

export async function cleanupPlannerFixture(): Promise<void> {
  await withPrisma(async prisma => {
    const user = await prisma.user.findUnique({ where: { email: TEST_USER_EMAIL }, select: { id: true } });
    if (!user) return;
    const campaigns = await prisma.campaign.findMany({ where: { userId: user.id, name: NAME }, select: { id: true } });
    const campaignIds = campaigns.map(campaign => campaign.id);
    await prisma.scheduledPost.deleteMany({ where: { userId: user.id, campaignId: { in: campaignIds } } });
    await prisma.connectedAccount.deleteMany({ where: { userId: user.id, campaignId: { in: campaignIds }, platformUserId: 'e2e-planner-fixture' } });
    await prisma.campaign.deleteMany({ where: { userId: user.id, id: { in: campaignIds }, name: NAME } });
  });
}

export async function seedYouTubePlannerFixture(): Promise<void> {
  await seedPlannerFixture();
  await withPrisma(async prisma => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: TEST_USER_EMAIL }, select: { id: true } });
    const campaign = await prisma.campaign.findFirstOrThrow({ where: { userId: user.id, name: NAME }, select: { id: true } });
    await prisma.connectedAccount.create({ data: {
      userId: user.id, campaignId: campaign.id, platform: 'YOUTUBE',
      provider: 'POST_FOR_ME', platformUserId: 'e2e-planner-fixture',
      providerAccountId: 'sa_e2e_youtube_fixture', username: 'qa_youtube_channel',
      accessToken: 'qa-local-fixture',
    } });
  });
}
