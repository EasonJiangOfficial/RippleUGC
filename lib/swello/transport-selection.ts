import type { Prisma } from "@prisma/client";

/** Selected but not yet authorized. All legacy paths reject non-null owners. */
export const SWELLO_PENDING_TRANSPORT = "SWELLO_PENDING";

/** Called inside creation's transaction or an enqueue-owned transaction before
 * any legacy handoff. Every new Boosted post belongs to Swello. Missing mappings
 * or disabled dispatch block authorization; neither permits a legacy fallback.
 * A HELD (PENDING_APPROVAL) Boosted post is selected too: it is scheduled with
 * Swello at once and approval only gates posting (owner, 2026-10-16: "Even
 * without approval, it should still schedule it with Swello").
 */
export async function selectSwelloTransportInTx(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string; userId: string },
): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: {
    userId: true, premiumRail: true, status: true, publishTransport: true, publishJobId: true, publishHandoff: true,
  } });
  if (!post || post.userId !== input.userId) return false;
  if (post.publishTransport !== null) return post.publishTransport === SWELLO_PENDING_TRANSPORT || post.publishTransport === "SWELLO";
  if (!post.premiumRail || (post.status !== "SCHEDULED" && post.status !== "PENDING_APPROVAL") || post.publishJobId || post.publishHandoff) return false;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: input.scheduledPostId }, select: { connectedAccountId: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true } });
  if (!targets.length) return false;
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId, publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } });
  return true;
}
