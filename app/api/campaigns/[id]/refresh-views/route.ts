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
import {
  effectivePlan,
  EFFECTIVE_PLAN_SELECT,
  PLAN_LIMITS,
  type EffectivePlanUser,
} from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { syncPostsForAccount } from "@/lib/providers";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { matchQueue, matchJobId } from "@/lib/queue";
import { isSameUtcDay } from "@/lib/date-utc";
import { claimDailyRefresh } from "@/lib/refresh-cap";
import { formatHandle } from "@/lib/platform-display";
import { createManualRefreshContext } from "@/lib/sync/manual-account-refresh";

type Params = { params: Promise<{ id: string }> };

/** Human label for sync error messages, covering every platform. */
function platformLabel(platform: string): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  if (platform === "YOUTUBE") return "YouTube";
  if (platform === "FACEBOOK") return "Facebook";
  return platform;
}

async function getRefreshStatus(
  user: {
    plan: string;
    // Trial/subscription fields so the quota uses effectivePlan — a
    // lapsed/undecided trial (stored plan="MAX") gets FREE quota, not MAX.
    stripeSubscriptionId: string | null;
    trialEndsAt: Date | null;
    trialDecisionMade: boolean;
    // adminRole gates the "unlimited" cap behaviour — NOT plan. plan is
    // the billing tier (FREE/PRO); adminRole is the platform permission.
    // The previous shape (no adminRole, `plan === "ADMIN"` checks) never
    // fired the bypass for the typical admin on a FREE/PRO billing plan.
    adminRole: string;
    dashboardRefreshCount: number;
    dashboardRefreshDate: Date | null;
  },
  // Caller passes a single `now` so the UTC-day comparison here and the row
  // stamp on `prisma.user.update*` cannot land on opposite sides of 00:00
  // UTC. Otherwise a request mid-rollover could read yesterday's counter
  // but write tomorrow's date — silently consuming the new day's quota.
  now: Date = new Date(),
) {
  const settings = await getSiteSettings();
  const plan = effectivePlan(user as EffectivePlanUser);
  const isAdmin = user.adminRole === "ADMIN";
  const maxRefreshes = isAdmin
    ? Number.POSITIVE_INFINITY
    : plan === "MAX"
      ? settings.maxMaxRefreshes
      : plan === "PRO"
        ? settings.maxProRefreshes
        : // ⬅️ 2026-08-15. LITE is a PAID tier and daily view refresh is a plain
          // software feature, so it is no longer 0 (owner: "give LITE everything
          // except boosted"). Read from the marketed constant, NOT from
          // SiteSettings: there is no `maxLiteRefreshes` column and adding one is
          // a schema change. `PLAN_LIMITS.LITE.refreshesPerDay` is therefore the
          // ENFORCED number as well as the marketed one — the pricing table and
          // this cap cannot drift because they are the same constant.
          plan === "LITE"
          ? PLAN_LIMITS.LITE.refreshesPerDay
          : 0; // FREE: refresh is a paid feature → 0 (button already disables at <=0)
  // UTC-anchored day boundary — matches /api/dashboard so a date rollover at
  // 00:00 UTC resets the counter consistently across both refresh entry
  // points. The previous `isSameDay` (date-fns) used the server's local TZ,
  // which drifted from /api/dashboard's UTC comparison and could leave the
  // counter "stuck" past midnight UTC when the server ran in a non-UTC TZ.
  const isToday =
    user.dashboardRefreshDate !== null &&
    isSameUtcDay(user.dashboardRefreshDate, now);
  const usedToday = isToday ? user.dashboardRefreshCount : 0;
  return { plan, isAdmin, maxRefreshes, usedToday, isToday };
}

export async function POST(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Include full ConnectedAccount rows — syncPostsForAccount routes by
  // account.provider / providerAccountId so we need the whole shape, not a
  // narrowed select.
  // `disconnectedAt: null` mirrors every other campaign account read (see
  // app/api/campaigns/[id]/route.ts) — a retired row must not be swept, and
  // this include was the one campaign query that still picked them up.
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    include: { connectedAccounts: { where: { disconnectedAt: null } } },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      ...EFFECTIVE_PLAN_SELECT,
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // Capture `now` ONCE — drives both the UTC-day check below and the
  // atomic claim's row stamp. See `getRefreshStatus` for why this matters.
  const now = new Date();
  const { plan, maxRefreshes, usedToday, isAdmin } = await getRefreshStatus(
    user,
    now,
  );

  if (!isAdmin && usedToday >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade for more daily refreshes." : ""
        }`,
        refreshesUsed: usedToday,
        refreshesRemaining: 0,
        maxRefreshes,
      },
      { status: 429 }
    );
  }

  // Atomically claim the refresh slot BEFORE running the expensive
  // syncPostsForAccount loop. The previous flow ran the sync first and
  // incremented after — parallel requests could all observe
  // `usedToday < cap`, all run the full sync (hitting paid APIs), and
  // then over-count. The helper issues mutually-exclusive updateMany
  // writes so concurrent UTC-rollover requests can't both reset to 1 and
  // silently consume one shared slot (codex round-2 finding).
  const { claimed, count: postClaimCount } = await claimDailyRefresh(
    prisma.user,
    userId!,
    { plan, isAdmin },
    maxRefreshes,
    now,
  );
  if (!claimed) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). ${
          plan === "FREE" ? "Upgrade for more daily refreshes." : ""
        }`,
        refreshesUsed: maxRefreshes,
        refreshesRemaining: 0,
        maxRefreshes,
      },
      { status: 429 },
    );
  }

  const settings = await getSiteSettings();
  let totalSynced = 0;
  const syncErrors: string[] = [];
  const manualContext = createManualRefreshContext();

  // Full sync for each connected account in this campaign — ALL platforms.
  // The previous INSTAGRAM/TIKTOK filter silently skipped YouTube + Facebook
  // accounts, so the campaign's "Refresh Views" never backfilled or updated
  // their history. syncPostsForAccount routes by account.provider.
  for (const account of campaign.connectedAccounts) {
    const label = `${platformLabel(account.platform)} ${formatHandle(account.username)}`;

    // POST_FOR_ME accounts auto-refresh through PFM — tokenExpiresAt is
    // null there. Direct-provider tokens are refreshed when stale (YouTube
    // direct tokens expire after 1 hour, so a hard skip-on-expired would
    // block nearly every YouTube refresh).
    let freshAccount = account;
    try {
      freshAccount = await ensureFreshAccountToken(account);
    } catch {
      syncErrors.push(`${label}: Token expired, please reconnect the account`);
      continue;
    }

    try {
      const result = await syncPostsForAccount(freshAccount, {
        viewFreezeDays: settings.viewFreezeDays,
        manualContext,
      });
      totalSynced += result.synced;
      if (result.errors > 0) {
        syncErrors.push(`${label}: ${result.errors} sync errors`);
      }
      // Audience metric: followersCount rides the same refresh trigger
      // (user-triggered → interactive budget tier). Never throws; a failed
      // fetch keeps the last-known-good value.
      await syncFollowerCount(freshAccount, { tier: "interactive" });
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
        { jobId: matchJobId(userId) },
      );
    } catch (err) {
      console.error("[Campaign Refresh] match enqueue failed:", err);
    }
  }

  // Counter was already atomically incremented in the claim above — no
  // second update needed (and a second update would race with /api/dashboard
  // running in parallel). Use the post-claim count from the helper for
  // the response; falls back to the optimistic estimate if undefined.
  const newUsed = postClaimCount ?? usedToday + 1;

  return NextResponse.json({
    refreshesUsed: newUsed,
    // Floored at 0 — for admins (cap bypass) newUsed can exceed maxRefreshes;
    // a negative "remaining" would disable the UI button at the next
    // render.
    refreshesRemaining: Math.max(0, maxRefreshes - newUsed),
    maxRefreshes,
    // Surfaced so the UI can render "unlimited" instead of the "(used/cap)"
    // suffix for admins. See app/campaigns/[id]/page.tsx.
    isAdmin,
    synced: totalSynced,
    syncErrors,
  });
}

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    // Tenant columns feed the canonical session-scope guard below (standalone-
    // master replicas carry brandId null + a masterCampaignId).
    select: { id: true, userId: true, brandId: true, masterCampaignId: true },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND / auth seam, P1-GATE2 F3): the acting id is
  // the impersonated member M, so a bare `{ id, userId }` match would hand a
  // leader "viewing as" M the subscription-derived refresh allowance + usage +
  // ownership confirmation for a campaign owned by ANOTHER brand M belongs to.
  // Admit iff the campaign's owning org === the bound org (`scopeOrgId`); runs
  // BEFORE any user / site-settings read so a denied request performs no further
  // work. 404 (matches the ownership miss above — never reveal a foreign id
  // exists). No-op / byte-identical when not impersonating.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      ...EFFECTIVE_PLAN_SELECT,
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const { maxRefreshes, usedToday, isAdmin } = await getRefreshStatus(user);

  return NextResponse.json({
    refreshesUsed: usedToday,
    // Floored at 0 — admin's usedToday can exceed maxRefreshes (no cap
    // enforcement) and a negative value would otherwise disable the UI
    // button immediately.
    refreshesRemaining: Math.max(0, maxRefreshes - usedToday),
    maxRefreshes,
    // Lets the UI render "unlimited" instead of "(remaining/cap)" for
    // admins, who are never actually rate-limited.
    isAdmin,
  });
}
