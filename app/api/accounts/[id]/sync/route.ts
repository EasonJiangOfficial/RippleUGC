/**
 * POST /api/accounts/[id]/sync
 * Trigger a sync for a connected account (fetches all posts from platform).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { syncInstagramPosts, refreshInstagramViews } from "@/lib/sync/instagram-sync";
import { syncTikTokPosts, refreshTikTokViews } from "@/lib/sync/tiktok-sync";
import { matchQueue } from "@/lib/queue";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const accessToken = decrypt(account.accessToken);

  try {
    let result: { synced: number; errors: number };

    if (account.platform === "INSTAGRAM") {
      result = await syncInstagramPosts(account.id, account.platformUserId, accessToken);
    } else if (account.platform === "TIKTOK") {
      result = await syncTikTokPosts(account.id, accessToken);
    } else {
      return NextResponse.json({ error: "Unsupported platform" }, { status: 400 });
    }

    // Enqueue a match job to detect cross-platform duplicates
    await matchQueue.add("match-after-sync", { userId: userId! }).catch((e) =>
      console.error("[Sync API] Failed to enqueue match job:", e)
    );

    return NextResponse.json(result);
  } catch (err: unknown) {
    console.error(`[Sync API] Error syncing account ${id}:`, err);
    return NextResponse.json(
      { error: "Sync failed" },
      { status: 500 }
    );
  }
}
