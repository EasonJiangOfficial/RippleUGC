import { CREATOR_EMAILS, BRAND_EMAIL } from './auth';
import { withPrisma } from './db';

async function fixtureOwner(prisma: Parameters<Parameters<typeof withPrisma>[0]>[0]) {
  const creator = await prisma.user.findUniqueOrThrow({ where: { email: CREATOR_EMAILS[0] }, select: { id: true } });
  const brand = await prisma.user.findUniqueOrThrow({ where: { email: BRAND_EMAIL }, select: { id: true } });
  const campaign = await prisma.campaign.findFirstOrThrow({ where: { userId: creator.id, brandId: brand.id }, select: { id: true } });
  return { creator, campaign, postId: `e2e-brand-default-draft-${creator.id}` };
}

export async function seedBrandPlannerFixture(): Promise<void> {
  await withPrisma(async prisma => {
    const { creator, campaign, postId } = await fixtureOwner(prisma);
    await prisma.scheduledPost.deleteMany({ where: { id: postId, userId: creator.id } });
    await prisma.scheduledPost.create({ data: {
      id: postId, userId: creator.id, campaignId: campaign.id,
      description: 'E2E brand defaults draft', hashtags: null,
      scheduledAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
      status: 'SCHEDULED', publishJobId: null,
    } });
  });
}

export async function cleanupBrandPlannerFixture(): Promise<void> {
  await withPrisma(async prisma => {
    const { creator, postId } = await fixtureOwner(prisma);
    await prisma.scheduledPost.deleteMany({ where: { id: postId, userId: creator.id } });
  });
}
