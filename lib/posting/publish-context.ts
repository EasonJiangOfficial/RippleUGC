import type { Prisma } from "@prisma/client";

/** A non-null campaign move invalidates the publisher's entire preflight. */
export class PublishContextChangedError extends Error {
  constructor() { super("The post moved to another UGC deal during publish preflight. Reload its context before claiming it."); }
}
export const MAX_PUBLISH_CONTEXT_RESTARTS = 2;

/** Lock parent before target/account. Atomic deal moves must lock the same
 * parent and refuse already-PUBLISHING rows. A real dissolve (null campaign)
 * deliberately falls through to the existing campaign-integrity refusal. */
export async function assertPublishContextCurrent(tx: Prisma.TransactionClient, postId: string, originalCampaignId: string | null): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string; campaignId: string | null }>>`SELECT "id", "campaignId" FROM "ScheduledPost" WHERE "id" = ${postId} FOR UPDATE`;
  const current = rows[0];
  if (current?.campaignId && current.campaignId !== originalCampaignId) throw new PublishContextChangedError();
}
