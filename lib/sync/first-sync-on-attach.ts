/**
 * The first read of an account that was just added or put on a UGC deal.
 *
 * Owner, 2026-11-05: "If users attach new accounts or add new accounts to
 * inspiration for tracking, and it's not already scraped, then you need to
 * scrape it" ("I attached a new account with a username I didnt see the
 * library of posts udpate").
 *
 * Called after commit by every path that adds an account or binds one to a
 * deal: the coach add by username, the coach assign / bind
 * (lib/org/member-account-edit.ts) and the student's own attach
 * (POST /api/campaigns/[id]/accounts).
 *
 *  - TRACKING-ONLY (PUBLIC_HANDLE): when the engine has never scanned the row
 *    for its CURRENT deal + handle (no checkpoint, or one for another deal or
 *    handle), queue the one-account first scrape (lib/queue.ts
 *    enqueuePublicHandleFirstScrape). The enrich worker runs the cron's own
 *    per-account step: same eligibility, login-held skip, hourly gate, budgets.
 *  - LOGIN: when the account has never synced (no PlatformPost row), run the
 *    same per-account feed sync a new connect gets from the PFM reconcile
 *    (syncPostsForAccount + a bulk-tier follower read), after the response.
 *    At most once per 30 minutes per account (fail closed).
 *
 * Everything runs inside `after()`: nothing here can slow, fail or change the
 * route's answer. Any error (no request scope, Redis or queue down, DB) is
 * logged and dropped; the 30-minute tick or the next reconcile picks the
 * account up. Routes only enqueue; no worker code is imported here.
 */
import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { PUBLIC_HANDLE_PROVIDER, sameRailWhere } from "@/lib/connected-account/rails";

export const FIRST_LOGIN_SYNC_WINDOW_SEC = 30 * 60;

/** The checkpoint covers this deal + handle + platform (mirrors the tick's re-scope test). */
function scannedForCurrentScope(row: {
  platform: string;
  username: string;
  campaignId: string | null;
  boostedFeedSyncState: unknown;
}): boolean {
  const s = row.boostedFeedSyncState as
    | { campaignId?: unknown; handle?: unknown; platform?: unknown }
    | null;
  return (
    s != null &&
    typeof s === "object" &&
    s.campaignId === row.campaignId &&
    s.handle === row.username &&
    s.platform === row.platform
  );
}

/** Decide and start the first read of one account. Exported for tests. */
export async function runFirstSyncOnAttach(accountId: string, source: string): Promise<
  "queued-first-scrape" | "already-scraped" | "synced-login" | "has-posts" | "rate-gated" | "gone"
> {
  const row = await prisma.connectedAccount.findFirst({
    where: { id: accountId, disconnectedAt: null },
    select: {
      id: true,
      provider: true,
      platform: true,
      username: true,
      campaignId: true,
      boostedFeedSyncState: true,
    },
  });
  if (!row) return "gone";

  if (row.provider === PUBLIC_HANDLE_PROVIDER) {
    if (scannedForCurrentScope(row)) return "already-scraped";
    const { enqueuePublicHandleFirstScrape } = await import("@/lib/queue");
    await enqueuePublicHandleFirstScrape(row.id);
    console.info(`[first-sync] source=${source} account=${row.id} platform=${row.platform} queued=first-scrape`);
    return "queued-first-scrape";
  }

  const hasPosts = await prisma.platformPost.findFirst({
    where: { connectedAccountId: row.id },
    select: { id: true },
  });
  if (hasPosts) return "has-posts";
  // A double attach, or an attach racing a reconcile, reads the feed once.
  const gate = await checkRateLimit(`first-login-sync:${row.id}`, {
    maxRequests: 1,
    windowSec: FIRST_LOGIN_SYNC_WINDOW_SEC,
    failClosed: true,
  });
  if (!gate.allowed) return "rate-gated";
  // The full row only now, and only a login row (a token column is read by
  // the provider, never returned anywhere).
  const account = await prisma.connectedAccount.findFirst({
    where: { id: row.id, disconnectedAt: null, ...sameRailWhere(true) },
  });
  if (!account) return "gone";
  const [{ ensureFreshAccountToken }, { syncPostsForAccount }, { syncFollowerCount }] = await Promise.all([
    import("@/lib/token-refresh"),
    import("@/lib/providers"),
    import("@/lib/sync/follower-sync"),
  ]);
  const fresh = await ensureFreshAccountToken(account);
  const result = await syncPostsForAccount(fresh, {});
  await syncFollowerCount(fresh, { tier: "bulk" });
  console.info(
    `[first-sync] source=${source} account=${row.id} platform=${row.platform} synced=${result.synced} errors=${result.errors}`,
  );
  return "synced-login";
}

/**
 * Schedule {@link runFirstSyncOnAttach} after the response. Never throws.
 * Call it only after the write that added or bound the account committed.
 */
export function kickFirstSyncOnAttach(accountId: string, source: string): void {
  try {
    after(async () => {
      try {
        await runFirstSyncOnAttach(accountId, source);
      } catch (err) {
        console.error(
          `[first-sync] source=${source} account=${accountId} failed (the tick or the next reconcile picks it up):`,
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  } catch (err) {
    console.warn(
      `[first-sync] source=${source} account=${accountId} not scheduled:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
