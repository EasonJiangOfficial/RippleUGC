import type { Prisma } from "@prisma/client";
import { hasExplicitSwelloIntent } from "./instagram-settings";

/** Selected but not yet authorized. All legacy paths reject non-null owners. */
export const SWELLO_PENDING_TRANSPORT = "SWELLO_PENDING";

/** Called inside creation's transaction or an enqueue-owned transaction before
 * any legacy handoff. Selection is based on persisted mappings, never handles
 * supplied by a request. Partial mappings select Swello too, then authorization
 * refuses the incomplete set rather than quietly sending it through a legacy rail.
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
  if (!post.premiumRail || post.status !== "SCHEDULED" || post.publishJobId || post.publishHandoff) return false;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: input.scheduledPostId }, select: { connectedAccountId: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true } });
  if (!targets.length) return false;
  const explicitlySwello = targets.some(hasExplicitSwelloIntent);
  // Consent names a transport even when sending is off. Losing a mapping
  // blocks later authorization; it never grants a fallback to another service.
  if (!explicitlySwello && process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED !== "true") return false;
  const mapped = await tx.swelloAccountMapping.findFirst({ where: { connectedAccountId: { in: targets.map(target => target.connectedAccountId) } }, select: { id: true } });
  if (!mapped && !explicitlySwello) return false;
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId, publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } });
  return true;
}
