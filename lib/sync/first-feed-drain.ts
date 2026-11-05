/**
 * ONE claim per account for the FIRST feed drain of a login account that has
 * no PlatformPost yet. Two writers run that drain: the PFM reconcile's
 * zero-history path (lib/providers/pfm-reconcile.ts) and the first read after
 * an attach (lib/sync/first-sync-on-attach.ts). A fresh connect plus an
 * attach used to drain the feed twice; now whichever claims second skips.
 *
 * Redis `SET NX EX` on `first-feed-drain:<accountId>` for 30 minutes. Fails
 * closed: no Redis, no claim, no drain (the next reconcile or page mount
 * retries).
 *
 * A drain that wrote NOTHING releases the claim. That keeps the reconcile's
 * initial-sync guarantee: PFM's webhook often fires before PFM has ingested
 * the feed, and an empty first drain must not block the next reconcile for 30
 * minutes (the "YouTube shows 0 posts" bug, pfm-reconcile-initial-sync.test.ts).
 */
import { sharedRedis } from "@/lib/rate-limit";

export const FIRST_FEED_DRAIN_TTL_SEC = 30 * 60;
export const firstFeedDrainKey = (accountId: string) => `first-feed-drain:${accountId}`;

export async function claimFirstFeedDrain(accountId: string): Promise<boolean> {
  try {
    return (await sharedRedis().set(firstFeedDrainKey(accountId), "1", "EX", FIRST_FEED_DRAIN_TTL_SEC, "NX")) === "OK";
  } catch (err) {
    console.warn(
      `[first-feed-drain] account=${accountId} claim failed, skipping (fail closed):`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

/** Free the claim after a drain that wrote nothing (or threw). Never throws. */
export async function releaseFirstFeedDrain(accountId: string): Promise<void> {
  try {
    await sharedRedis().del(firstFeedDrainKey(accountId));
  } catch {
    // The claim expires on its own in 30 minutes.
  }
}
