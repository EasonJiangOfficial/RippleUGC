/**
 * POST /api/accounts/[id]/sync
 * Trigger a sync for a connected account (fetches all posts from platform).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { checkRateLimit } from "@/lib/rate-limit";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";

// Every platform a ConnectedAccount can hold. This route used to 400 on
// anything that wasn't INSTAGRAM/TIKTOK, which left YouTube + Facebook
// accounts with NO manual re-sync path at all — a YouTube account whose
// initial on-connect sync raced PFM's feed ingestion stayed at "0 posts"
// forever because no surface could trigger a backfill.
const SYNCABLE_PLATFORMS = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
] as const;

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // `disconnectedAt: null` — a retired account (disconnected, or superseded by
  // a reconnect through another provider: lib/accounts/retire-superseded.ts)
  // has no card on any surface, so nothing can legitimately ask to re-sync it.
  // Without this filter a stale client, or a poll left running across a
  // reconnect, kept draining the dead row's feed: exactly the "Needs
  // Reconnect" card with a "Syncing posts…" bar under it (2026-08-20).
  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId!, disconnectedAt: null },
  });

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  if (
    !(SYNCABLE_PLATFORMS as readonly string[]).includes(account.platform)
  ) {
    return NextResponse.json({ error: "Unsupported platform" }, { status: 400 });
  }

  // Spend guardrail: each sync does a full feed drain (up to ~40 paid PFM
  // GETs / a RapidAPI scrape). This endpoint had no cap — a looping/abusive
  // authenticated client could trigger unbounded drains. Cap to 5/hour per
  // account.
  const rl = await checkRateLimit(`account-sync:${id}`, {
    maxRequests: 5,
    windowSec: 60 * 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many syncs for this account. Try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  try {
    // Direct-provider tokens can be stale (YouTube's expire after 1 hour) —
    // refresh before syncing so a manual re-sync actually works. PFM
    // accounts pass through unchanged.
    const freshAccount = await ensureFreshAccountToken(account);
    const result = await syncPostsForAccount(freshAccount, {
      manualContext: createManualRefreshContext(),
    });
    // Audience metric: refresh followersCount on the same manual-sync
    // trigger (user-triggered → interactive budget tier). Never throws and
    // never zeroes out a stored count on a failed fetch.
    await syncFollowerCount(freshAccount, { tier: "interactive" });
    return NextResponse.json(result);
  } catch (err: unknown) {
    console.error(`[Sync API] Error syncing account ${id}:`, err);
    return NextResponse.json(
      { error: "Sync failed" },
      { status: 500 }
    );
  }
}
