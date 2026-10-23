import type { Prisma } from "@prisma/client";

const providerId = /^[A-Za-z0-9._:-]{1,256}$/;

export function safeFacebookPostUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !/^(www\.|m\.)?facebook\.com$/.test(url.hostname)) return null;
    const isWatch = url.pathname === "/watch/" || url.pathname === "/watch";
    const watchValues = url.searchParams.getAll("v");
    const watchId = isWatch && watchValues.length === 1 ? watchValues[0] : null;
    const pathPost = /^\/(?:reel\/[^/]+|[^/]+\/(?:posts|videos)\/[^/]+)\/?$/.test(url.pathname);
    if (!(pathPost || (watchId && providerId.test(watchId)))) return null;
    url.search = ""; url.hash = "";
    if (watchId) url.searchParams.set("v", watchId);
    return url.toString();
  } catch { return null; }
}

export function postedFacebookIdentity(value: unknown): { postId: string; url: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.requested !== true || row.status !== "posted" || typeof row.post_id !== "string" || !providerId.test(row.post_id)) return null;
  const url = safeFacebookPostUrl(row.url);
  return url ? { postId: row.post_id, url } : null;
}

/** Exact provider identity only. Missing feed row is normal and stays unlinked. */
export async function linkFacebookCrosspostInTx(tx: Prisma.TransactionClient, args: {
  targetId: string; connectedAccountId: string; facebook: unknown;
}): Promise<"linked" | "pending" | "conflict"> {
  const identity = postedFacebookIdentity(args.facebook);
  if (!identity) return "pending";
  const rows = await tx.platformPost.findMany({
    where: { connectedAccountId: args.connectedAccountId, platform: "FACEBOOK", OR: [{ platformPostId: identity.postId }, { permalinkUrl: identity.url }] },
    select: { id: true, platform: true, scheduledPostTargetId: true, facebookCrosspostTargetId: true },
  });
  if (rows.length !== 1 || rows[0].platform !== "FACEBOOK" || rows[0].scheduledPostTargetId || (rows[0].facebookCrosspostTargetId && rows[0].facebookCrosspostTargetId !== args.targetId)) return rows.length ? "conflict" : "pending";
  const claimed = await tx.platformPost.updateMany({
    where: { id: rows[0].id, connectedAccountId: args.connectedAccountId, platform: "FACEBOOK", scheduledPostTargetId: null, OR: [{ facebookCrosspostTargetId: null }, { facebookCrosspostTargetId: args.targetId }] },
    data: { facebookCrosspostTargetId: args.targetId },
  });
  return claimed.count === 1 ? "linked" : "conflict";
}
