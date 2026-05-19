/**
 * POST /api/accounts/[id]/sync
 * Trigger a sync for a connected account (fetches all posts from platform).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";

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

  if (account.platform !== "INSTAGRAM" && account.platform !== "TIKTOK") {
    return NextResponse.json({ error: "Unsupported platform" }, { status: 400 });
  }

  try {
    const result = await syncPostsForAccount(account);
    return NextResponse.json(result);
  } catch (err: unknown) {
    console.error(`[Sync API] Error syncing account ${id}:`, err);
    return NextResponse.json(
      { error: "Sync failed" },
      { status: 500 }
    );
  }
}
