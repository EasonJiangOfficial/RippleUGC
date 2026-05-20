/**
 * POST /api/campaigns/[id]/refresh-views
 *
 * Full sync: fetches all videos from Instagram and TikTok for this campaign's
 * connected accounts, upserts PlatformPosts, updates metrics, then triggers
 * thumbnail matching to group cross-platform duplicates.
 *
 * Returns: { refreshesUsed, refreshesRemaining, maxRefreshes, synced }
 *
 * GET /api/campaigns/[id]/refresh-views
 * Returns current refresh status.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { syncPostsForAccount } from "@/lib/providers";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { matchQueue } from "@/lib/queue";
import dayjs from "dayjs";

type Params = { params: Promise<{ id: string }> };

async function getRefreshStatus(user: {
  plan: string;
  dashboardRefreshCount: number;
  dashboardRefreshDate: Date | null;
}) {
  const settings = await getSiteSettings();
  const plan = (user.plan ?? "FREE") as string;
  const maxRefreshes =
    (plan === "PRO" || plan === "ADMIN") ? settings.maxProRefreshes : settings.maxFreeRefreshes;
  const isToday =
    user.dashboardRefreshDate &&
    dayjs(user.dashboardRefreshDate).format("YYYY-MM-DD") ===
      dayjs().format("YYYY-MM-DD");
  const usedToday = isToday ? user.dashboardRefreshCount : 0;
  return { plan, maxRefreshes, usedToday, isToday };
}

export async function POST(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Include full ConnectedAccount rows — syncPostsForAccount routes by
  // account.provider / providerAccountId so we need the whole shape, not a
  // narrowed select.
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    include: { connectedAccounts: true },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      plan: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const { maxRefreshes, usedToday, isToday } = await getRefreshStatus(user);

  if (user.plan !== "ADMIN" && usedToday >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          user.plan === "FREE" ? "Upgrade to Pro for more daily refreshes." : ""
        }`,
        refreshesUsed: usedToday,
        refreshesRemaining: 0,
        maxRefreshes,
      },
      { status: 429 }
    );
  }

  const settings = await getSiteSettings();
  let totalSynced = 0;
  const syncErrors: string[] = [];

  // Full sync for each connected account in this campaign
  for (const account of campaign.connectedAccounts) {
    const platformName = account.platform === "INSTAGRAM" ? "Instagram" : "TikTok";
    const label = `${platformName} @${account.username}`;

    // POST_FOR_ME accounts auto-refresh through PFM — tokenExpiresAt is
    // null and the expired check would otherwise short-circuit syncs.
    // Only direct-provider accounts need this pre-flight check.
    if (
      account.provider !== "POST_FOR_ME" &&
      account.tokenExpiresAt &&
      new Date(account.tokenExpiresAt) < new Date()
    ) {
      syncErrors.push(`${label}: Token expired — please reconnect the account`);
      continue;
    }

    try {
      if (
        account.platform === "INSTAGRAM" ||
        account.platform === "TIKTOK"
      ) {
        const result = await syncPostsForAccount(account, {
          viewFreezeDays: settings.viewFreezeDays,
        });
        totalSynced += result.synced;
        if (result.errors > 0) {
          syncErrors.push(`${label}: ${result.errors} sync errors`);
        }
      }
    } catch (err: unknown) {
      const isAxiosLike = (e: unknown): e is { response?: { data?: { error?: { message?: string } } } } =>
        typeof e === "object" && e !== null && "response" in e;
      const msg = isAxiosLike(err)
        ? err.response?.data?.error?.message ?? (err instanceof Error ? err.message : "Unknown error")
        : (err instanceof Error ? err.message : "Unknown error");
      syncErrors.push(`${label}: ${msg}`);
      console.error(`[Campaign Refresh] Error syncing account ${account.id} (${label}):`, err);
    }
  }

  // Link posts from scheduled posts (known same-video pairs)
  try {
    await linkFromScheduledPosts(userId!);
  } catch (err) {
    console.error("[Campaign Refresh] Scheduled post linking failed:", err);
  }

  // Trigger hash/caption matching for any new PlatformPost rows synced
  // this refresh. The worker's match-after-oauth job hashes only posts
  // that don't yet have a hash (cached in PlatformPostHash), so this
  // naturally targets new videos only. Without it, the same video
  // posted to IG + TikTok stays double-counted on the campaign view.
  if (totalSynced > 0) {
    try {
      await matchQueue.add(
        "match-after-refresh",
        { userId: userId! },
        { jobId: `match-refresh-${userId}-${Date.now()}` },
      );
    } catch (err) {
      console.error("[Campaign Refresh] match enqueue failed:", err);
    }
  }

  // Increment the shared user-level refresh counter
  await prisma.user.update({
    where: { id: userId! },
    data: {
      dashboardRefreshCount: isToday ? { increment: 1 } : 1,
      dashboardRefreshDate: new Date(),
    },
  });

  const newUsed = usedToday + 1;

  return NextResponse.json({
    refreshesUsed: newUsed,
    refreshesRemaining: maxRefreshes - newUsed,
    maxRefreshes,
    synced: totalSynced,
    syncErrors,
  });
}

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      plan: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const { maxRefreshes, usedToday } = await getRefreshStatus(user);

  return NextResponse.json({
    refreshesUsed: usedToday,
    refreshesRemaining: maxRefreshes - usedToday,
    maxRefreshes,
  });
}
