/**
 * GET /api/posts/graph-data?campaignId=xxx (optional)
 *
 * Returns all post data for performance graphs, combining:
 * 1. ScheduledPosts (posts created through the platform)
 * 2. PlatformPosts (synced from Instagram/TikTok via post sync)
 *
 * Uses UnifiedVideo to deduplicate cross-platform posts when available.
 * Falls back to PlatformPost directly when no UnifiedVideo grouping exists.
 * Avoids double-counting ScheduledPosts that also appear as PlatformPosts.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import {
  scopeControlledCampaignIds,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");

  // POST-FILTER ARCHITECTURE (directive A exception): this route resolves scope
  // over already-fetched rows (`scopedCampaignIds` post-filter) rather than a pure
  // relation query. To close the connected-account-reassignment TOCTOU atomically
  // WITHOUT reworking that architecture, embed the account scope as a RELATION
  // predicate ANDed onto the two child READS that serialize view data — the
  // scheduled-post `targets` fetch and the `platformPosts` fetch — so a reassigned
  // account's row is dropped at the DB `where` boundary (its CURRENT campaign is
  // read atomically), regardless of the stale `accountIds` snapshot the existing
  // post-filters use. Null off-impersonation → no predicate, byte-identical self.
  const accountScopeWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : null;

  // Get the user's connected account IDs (optionally scoped to campaign).
  // Exclude soft-disconnected accounts so old PlatformPost rows from
  // disconnected platforms don't leak into the graph. `campaignId` is also
  // selected so impersonation scoping (below) can reconcile each account/post's
  // campaign against the bound org — dropped before the response is built.
  const connectedAccounts = await prisma.connectedAccount.findMany({
    where: {
      userId: userId!,
      disconnectedAt: null,
      ...(campaignId ? { campaignId } : {}),
    },
    select: { id: true, campaignId: true },
  });

  // 1. Get scheduled posts
  const allScheduledPosts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      ...(campaignId ? { campaignId } : {}),
    },
    select: {
      id: true,
      scheduledAt: true,
      status: true,
      campaignId: true,
      targets: {
        // Reassignment escape (codex F3-r4): admit only targets whose
        // connectedAccount's CURRENT campaign is in scope, read ATOMICALLY via the
        // relation predicate at the DB boundary (the `usableTargetsFor` post-filter
        // below still runs on top — belt-and-suspenders, can only further
        // restrict). `where: {}` off-impersonation → byte-identical.
        where: accountScopeWhere ? { connectedAccount: accountScopeWhere } : {},
        select: {
          viewCount: true,
          platformPostId: true,
          // connectedAccountId feeds the reassignment-escape post-filter below.
          connectedAccountId: true,
          connectedAccount: { select: { platform: true } },
        },
      },
    },
  });

  // Impersonation scope (TENANT-BOUND): under "View as" only accounts/posts whose
  // CAMPAIGN is owned by the bound org (`scopeOrgId`) may feed the graph — a
  // leader viewing member M must never chart M's other-brand reach. Accounts/
  // posts with NO campaign linkage are denied under impersonation (fail-closed).
  // ONE batched resolve over the union of both sources' campaign ids. No-op /
  // byte-identical when not impersonating.
  const scopedCampaignIds = impersonating
    ? await scopeControlledCampaignIds(scopeOrgId!, [
        ...connectedAccounts
          .map((a) => a.campaignId)
          .filter((c): c is string => c !== null),
        ...allScheduledPosts
          .map((p) => p.campaignId)
          .filter((c): c is string => c !== null),
      ])
    : null;
  const accountIds = new Set(
    (scopedCampaignIds
      ? connectedAccounts.filter(
          (a) => a.campaignId !== null && scopedCampaignIds.has(a.campaignId),
        )
      : connectedAccounts
    ).map((a) => a.id),
  );
  const scheduledPosts = scopedCampaignIds
    ? allScheduledPosts.filter(
        (p) => p.campaignId !== null && scopedCampaignIds.has(p.campaignId),
      )
    : allScheduledPosts;

  // Reassignment escape (codex FINAL sweep): under View-as (scopedCampaignIds
  // set), drop a post's targets whose connectedAccount is NOT in the scoped
  // account set — the account was reassigned to a foreign org after publish, so
  // its current platform / viewCount must not feed the chart. `accountIds` is the
  // scoped set under impersonation; off-impersonation it is the acting user's own
  // accounts, so gate the filter on `scopedCampaignIds` to keep self byte-
  // identical. Mirrors this route's existing post-scope filtering style.
  const usableTargetsFor = (targets: (typeof scheduledPosts)[number]["targets"]) =>
    scopedCampaignIds
      ? targets.filter((t) => accountIds.has(t.connectedAccountId))
      : targets;

  // Collect platformPostIds already counted via ScheduledPost targets
  const countedPlatformPostIds = new Set<string>();
  for (const sp of scheduledPosts) {
    for (const t of usableTargetsFor(sp.targets)) {
      if (t.platformPostId) countedPlatformPostIds.add(t.platformPostId);
    }
  }

  // 2. Get all PlatformPosts for this user's connected accounts. Under View-as
  // the account scope is ALSO applied as a relation predicate (codex F3-r4) so a
  // reassigned account (still in the stale `accountIds` snapshot) is dropped by the
  // live JOIN to its CURRENT campaign — ANDed with the id-set for defence-in-depth.
  const platformPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: [...accountIds] },
      ...(accountScopeWhere ? { connectedAccount: accountScopeWhere } : {}),
    },
    select: {
      id: true,
      platform: true,
      postedAt: true,
      viewCount: true,
      connectedAccountId: true,
      unifiedVideoLink: {
        select: { unifiedVideoId: true },
      },
    },
    orderBy: { postedAt: "desc" },
  });

  // 3. Build graph entries
  const graphEntries: Array<{
    date: string;
    status: string;
    views: number;
    platforms: string[];
    source: "scheduled" | "synced";
  }> = [];

  // Add scheduled posts
  for (const sp of scheduledPosts) {
    const usableTargets = usableTargetsFor(sp.targets);
    const platforms = [
      ...new Set(usableTargets.map((t) => t.connectedAccount.platform.toLowerCase())),
    ];
    graphEntries.push({
      date: sp.scheduledAt.toISOString(),
      status: sp.status,
      views: usableTargets.reduce((sum, t) => sum + (t.viewCount ?? 0), 0),
      platforms,
      source: "scheduled",
    });
  }

  // Group PlatformPosts by UnifiedVideo (if grouped) to count as 1 post
  const unifiedGroups = new Map<string, typeof platformPosts>();
  const ungrouped: typeof platformPosts = [];

  for (const pp of platformPosts) {
    // Skip if already counted as a ScheduledPost target
    if (countedPlatformPostIds.has(pp.id)) continue;

    const uvId = pp.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      if (!unifiedGroups.has(uvId)) unifiedGroups.set(uvId, []);
      unifiedGroups.get(uvId)!.push(pp);
    } else {
      ungrouped.push(pp);
    }
  }

  // Add unified groups (1 entry per group = 1 video across platforms)
  for (const [, group] of unifiedGroups) {
    const earliest = new Date(
      Math.min(...group.map((p) => p.postedAt.getTime())),
    );
    const totalViews = group.reduce((s, p) => s + (p.viewCount ?? 0), 0);
    const platforms = [...new Set(group.map((p) => p.platform.toLowerCase()))];

    graphEntries.push({
      date: earliest.toISOString(),
      status: "PUBLISHED",
      views: totalViews,
      platforms,
      source: "synced",
    });
  }

  // Add ungrouped PlatformPosts (each is 1 entry)
  for (const pp of ungrouped) {
    graphEntries.push({
      date: pp.postedAt.toISOString(),
      status: "PUBLISHED",
      views: pp.viewCount ?? 0,
      platforms: [pp.platform.toLowerCase()],
      source: "synced",
    });
  }

  return NextResponse.json(graphEntries);
}
