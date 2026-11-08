import { prisma } from "@/lib/prisma";

/** A fresh-looking provider date must not reopen an already stored historical row. */
export async function historicalPostIds(accountId: string, cutoff: Date): Promise<Set<string>> {
  const posts = await prisma.platformPost.findMany({
    where: { connectedAccountId: accountId, postedAt: { lt: cutoff } },
    select: { platformPostId: true },
  });
  return new Set(posts.map((post) => post.platformPostId));
}
