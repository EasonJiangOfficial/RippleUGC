/**
 * GET /api/community/creators/[id] — per-member metrics for the community
 * LEADER's creator-detail page.
 *
 * DELETE /api/community/creators/[id] — remove that member from THIS
 * community's roster (the community-side mirror of DELETE
 * /api/brand/creators/[id]; see the DELETE handler at the bottom of this file).
 * GET + DELETE share this single dynamic segment because Next.js forbids two
 * sibling dynamic folders ([id] and [creatorId]) resolving the same URL.
 *
 * COMMUNITY LENS (vs the brand creator-detail route):
 *  - MONEY-FREE, WITH ONE OWNER OVERRIDE. This route NEVER computes or
 *    returns earnings/payment/payout data. It is the metrics-only "layer above
 *    brands" view: videos, views, per-platform splits, connected
 *    accounts/platforms, top videos, latest posts, and the brands/campaigns the
 *    member is in. The ONE exception is the coach's deal terms (owner,
 *    2026-11-03: the coach edits the student's personal UGC deals, pay
 *    included): `dealTerms` and `activeDeals` carry each deal's pay SETTINGS
 *    (rates, tiers), never an earning, payment or payout. A brand-sponsored
 *    deal's terms are shown read-only, at the pay THIS creator is resolved
 *    to (their CreatorPaymentOverride, if the brand set one), as the coach's
 *    join picker already shows a brand's terms. Every other key stays money-free.
 *  - COMMUNITY-SCOPED. Stats aggregate the member's activity across ALL their
 *    connected accounts / campaigns / brands (keyed on their `userId`), NOT a
 *    single `campaign.brandId`. This mirrors `app/api/community/creators` and
 *    `app/api/community/dashboard/aggregate.ts` (the "layer above brands"
 *    model) rather than re-deriving anything campaign-pinned.
 *  - LEADER-GATED + MEMBER-SCOPED. `requireCommunityLeader()` resolves the
 *    acting community org; the requested creator MUST be a member of THIS
 *    leader's community (`getCommunityMemberIds(communityId)`). A non-member
 *    (or any id outside the roster) → 404, so a leader can never view a
 *    creator who isn't theirs (IDOR guard).
 *
 * Views/videos come from the synced `PlatformPost.viewCount` rows across the
 * member's connected accounts (all content, not just Ripple-scheduled posts),
 * exactly like the community creators roster + dashboard aggregations. The
 * community lens does NOT scrub marked-irrelevant posts (that is a brand-only
 * lens; a member's own reach is not the community's to scrub).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  getCommunityMemberIds,
  aggregateMembers,
} from "../../dashboard/aggregate";
import { buildPlatformVideos } from "@/lib/community/dashboard/content";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import { buildProfileUrlMap } from "@/lib/account-profile-url";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";
import { routeHandler } from "@/lib/api/json-boundary";
import { loadCreatorNowFacts } from "@/lib/org/creator-now";
import { TRACKER_MEMBERSHIP_SELECT } from "@/lib/org/tracker";
import { coachArchivedDeals, coachEditableDeals } from "@/lib/org/member-deal-edit";
import { coachActiveDeals, coachArchivedBrandDeals, toStudentAccounts } from "@/lib/org/member-account-edit";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";
import { toAccountSyncHealth, type AccountSyncHealth } from "@/lib/sync/sync-health";
import { getSiteSettings } from "@/lib/site-settings";
import { getEffectiveAutoRefreshHour } from "@/lib/refresh-orchestrator-hour";

interface ViewsOverTimeEntry {
  date: string; // YYYY-MM-DD (UTC)
  views: number;
}

interface PostFrequencyEntry {
  date: string; // YYYY-MM-DD (UTC)
  posts: number;
}

interface TopVideo {
  postId: string;
  platformPostId: string;
  thumbnail: string | null;
  views: number;
  platform: string;
  publishedAt: string;
  permalinkUrl: string | null;
  username: string | null;
}

// Post timestamps (from Prisma) and the cursor loops use the SAME UTC calendar
// to avoid a timezone-drift bug where a post's UTC date falls outside the range
// emitted by a local-time cursor loop. Mirrors the brand route.
function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // LEADER gate: resolves the acting COMMUNITY org (owner or team manager).
  // Unauthenticated → 401, non-community → 403 (propagated).
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const communityId = leader.communityId;

  const { id: creatorId } = await params;

  // MEMBER scope (IDOR guard): the requested creator MUST be in THIS leader's
  // community roster. A non-member, an unknown id, or an empty community all
  // resolve to 404 — a leader can never view a creator who isn't theirs, and we
  // never leak whether the user exists elsewhere.
  const memberIds = await getCommunityMemberIds(communityId);
  if (!memberIds.includes(creatorId)) {
    return NextResponse.json(
      { error: "Creator is not a member of your community" },
      { status: 404 },
    );
  }

  // Time windows (UTC). 90-day trend window for the views/cadence charts.
  const now = new Date();
  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setUTCDate(ninetyDaysAgo.getUTCDate() - 90);

  // COMMUNITY scope: this member's identity + activity is keyed on their
  // userId across ALL their connected accounts (no campaign/brand pinning).
  // `aggregateMembers` gives the cross-brand rollup (name/image/totalViews/
  // videoCount/brands/campaigns) reusing the SAME helper the roster + dashboard
  // use — never re-derived here.
  //
  // The account lens is the SHARED community lens (lib/brand/member-visibility
  // .ts): every live account of the member. Both queries below take it, so the
  // page cannot contradict itself the way #1155 made it (glyphs and charts
  // sourced from different predicates).
  const communityAccountWhere = orgVisibleAccountWhere(creatorId, {
    id: communityId,
    orgType: "COMMUNITY",
  });

  const [
    rows,
    membership,
    connectedAccounts,
    platformPosts,
    profileUrls,
    siteSettings,
  ] = await Promise.all([
    aggregateMembers([creatorId], "all", communityId),
    // Joined-at for the header subtitle (the BrandMembership(brandId=community)
    // row that makes them a member). Metrics-only — no money columns selected.
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: communityId, creatorId } },
      select: {
        joinedAt: true,
        status: { select: { id: true, label: true, color: true } },
        ...TRACKER_MEMBERSHIP_SELECT,
      },
    }),
    // Connected accounts across ALL the member's campaigns (community lens — no
    // brandId pin), live ones only, from the SHARED lens so these glyphs/handle
    // links always match the roster's chips (GET /api/community/creators) and
    // the post set below. An account with no campaign is NOT an orphan — see
    // lib/brand/member-visibility.ts. NO token/secret columns.
    prisma.connectedAccount.findMany({
      where: communityAccountWhere,
      select: {
        id: true,
        platform: true,
        username: true,
        platformUserId: true,
        campaignId: true,
        needsReauthAt: true,
        // Not a secret: only tells a tracking-only row (studentAccounts.kind).
        provider: true,
        // Sync health (lib/sync/sync-health.ts). Not secrets.
        syncOkAt: true,
        syncErrorAt: true,
        syncErrorKind: true,
        syncFailingSince: true,
        syncFailCount: true,
        // orgType: a COMMUNITY org's deal is the community's program row,
        // never one of the student's UGC deals (coachLinkableDealWhere).
        // brandId: THIS community's program row is one a coach may move an
        // account off (lib/org/member-account-edit.ts coachMovableOffWhere).
        campaign: { select: { id: true, name: true, archivedAt: true, brandId: true, brand: { select: { orgType: true } } } },
      },
    }),
    // EVERY synced PlatformPost across the member's live accounts (community
    // lens — no brandId pin, marked-irrelevant kept). The SAME shared lens the
    // accounts query above uses, so the stat strip, charts and Top Videos can
    // never disagree with the platform glyphs. NO money columns.
    prisma.platformPost.findMany({
      where: { connectedAccount: communityAccountWhere },
      select: {
        id: true,
        platformPostId: true,
        platform: true,
        viewCount: true,
        mediaUrl: true,
        permalinkUrl: true,
        postedAt: true,
        mediaType: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
        connectedAccount: { select: { username: true } },
        // Per-account "last synced" fallback and the twin check below.
        connectedAccountId: true,
        viewsSyncedAt: true,
      },
    }),
    getPublicProfileUrls([creatorId]),
    // The daily sync's UTC hour, the same value the orchestrator tick reads.
    // A label only: a failed read gives null, never a failed page.
    getSiteSettings().catch((err: unknown) => {
      console.warn("[community-creator] site settings read failed:", err instanceof Error ? err.message : String(err));
      return null;
    }),
  ]);

  const row = rows[0];
  // `aggregateMembers` returns one row per resolvable User; if the member's
  // User somehow can't be loaded, treat as not-found rather than 500.
  if (!row) {
    return NextResponse.json(
      { error: "Creator is not a member of your community" },
      { status: 404 },
    );
  }

  // Hero totals from the shared cross-brand rollup (community-scoped).
  const totalViews = row.totalViews;
  const videoCount = row.videoCount;

  const platformSet = new Set(connectedAccounts.map((a) => a.platform));

  // Views over time (last 90 days) — bucket the windowed slice by postedAt.
  const viewsByDate = new Map<string, number>();
  for (const pp of platformPosts) {
    if (!pp.postedAt) continue;
    if (pp.postedAt.getTime() < ninetyDaysAgo.getTime()) continue;
    const key = toDateKey(pp.postedAt);
    viewsByDate.set(key, (viewsByDate.get(key) ?? 0) + (pp.viewCount ?? 0));
  }
  const viewsOverTime: ViewsOverTimeEntry[] = [];
  const cursor = new Date(ninetyDaysAgo);
  cursor.setUTCHours(0, 0, 0, 0);
  while (cursor <= now) {
    const key = toDateKey(cursor);
    viewsOverTime.push({ date: key, views: viewsByDate.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // Views per platform — ALL-TIME (consistent with the hero Total Views),
  // exhaustive over the Platform enum.
  const viewsPerPlatform = { instagram: 0, tiktok: 0, youtube: 0, facebook: 0 };
  for (const pp of platformPosts) {
    const v = pp.viewCount ?? 0;
    if (pp.platform === "INSTAGRAM") viewsPerPlatform.instagram += v;
    else if (pp.platform === "TIKTOK") viewsPerPlatform.tiktok += v;
    else if (pp.platform === "YOUTUBE") viewsPerPlatform.youtube += v;
    else if (pp.platform === "FACEBOOK") viewsPerPlatform.facebook += v;
  }

  // Post frequency (last 90 days) — one count per VIDEO (cross-platform groups
  // de-duped, dated by the group's earliest platform postedAt).
  const groupFirstPosted = new Map<string, Date>();
  for (const pp of platformPosts) {
    if (!pp.postedAt) continue;
    const groupKey = pp.unifiedVideoLink?.unifiedVideoId
      ? `u:${pp.unifiedVideoLink.unifiedVideoId}`
      : `s:${pp.id}`;
    const prev = groupFirstPosted.get(groupKey);
    if (!prev || pp.postedAt.getTime() < prev.getTime()) {
      groupFirstPosted.set(groupKey, pp.postedAt);
    }
  }
  const postsByDate = new Map<string, number>();
  const ninetyBound = ninetyDaysAgo.getTime();
  for (const firstPosted of groupFirstPosted.values()) {
    if (firstPosted.getTime() < ninetyBound) continue;
    const key = toDateKey(firstPosted);
    postsByDate.set(key, (postsByDate.get(key) ?? 0) + 1);
  }
  const postFrequency: PostFrequencyEntry[] = [];
  const pfCursor = new Date(ninetyDaysAgo);
  pfCursor.setUTCHours(0, 0, 0, 0);
  while (pfCursor <= now) {
    const key = toDateKey(pfCursor);
    postFrequency.push({ date: key, posts: postsByDate.get(key) ?? 0 });
    pfCursor.setUTCDate(pfCursor.getUTCDate() + 1);
  }

  // Top 10 videos — ALL-TIME PlatformPosts by views.
  const topVideos: TopVideo[] = platformPosts
    .slice()
    .sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0))
    .slice(0, 10)
    .map((pp) => ({
      postId: pp.id,
      platformPostId: pp.platformPostId,
      thumbnail: selfHealingThumbUrl(pp.id, "PLATFORM_POST", pp.mediaUrl),
      views: pp.viewCount ?? 0,
      platform: pp.platform,
      publishedAt: (pp.postedAt ?? new Date(0)).toISOString(),
      permalinkUrl: pp.permalinkUrl ?? null,
      username: pp.connectedAccount?.username ?? null,
    }));

  // De-duped video count cross-checked against the shared rollup; both use
  // buildPlatformVideos' dedup so the page's strip and the roster agree.
  const dedupedVideoCount = buildPlatformVideos(
    platformPosts.map((p) => ({
      platform: p.platform as DashboardPlatform,
      unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    })),
  ).totalVideosDeduped;

  const resolvedImage = await resolveDisplayImage(row.image);
  // Working profile URL per account (YouTube channel id / TikTok permalink
  // handle) — the stored username 404s for YT/TikTok on its own.
  const accountProfileUrls = await buildProfileUrlMap(connectedAccounts);

  // "Now" facts (status, tracker, day N, roadmap, MEMBER check-in, 7d videos),
  // and the deals this coach may edit (lib/org/member-deal-edit.ts: every
  // field the student edits, pay included; no account needed on the deal),
  // plus the archived ones, listed for restore.
  // The coach's deal panel (owner, 2026-11-04: "just have their ugc deals show
  // up and then each ugc deal when I click into it has their accounts or lets
  // me link their accounts"): every live account with its deal, profile link
  // and reconnect flag, and every deal an account may be linked to with the
  // number of those accounts on it.
  const reauthIds = new Set(connectedAccounts.filter((a) => a.needsReauthAt).map((a) => a.id));
  const accountFacts = syncFactsByAccount(connectedAccounts, platformPosts);
  const ownProgramRowIds = new Set(connectedAccounts.filter((a) => a.campaign?.brandId === communityId).map((a) => a.id));
  const studentAccounts = toStudentAccounts(connectedAccounts).map((a) => ({
    ...a,
    profileUrl: accountProfileUrls.get(a.id) ?? null,
    needsReauth: reauthIds.has(a.id),
    ...accountFacts.get(a.id)!,
    // On THIS community's program row (joining put it there): the coach may
    // move it onto a deal. Another community's program row stays locked.
    ownProgramRow: ownProgramRowIds.has(a.id),
  }));
  // Legacy PARTNER (boosted) rows: kept out of studentAccounts, listed here so
  // the page can say "boosted, no longer synced".
  const partnerAccounts = connectedAccounts
    .filter((a) => a.provider === PARTNER_PROVIDER)
    .map((a) => ({
      id: a.id,
      platform: a.platform,
      username: a.username,
      lastSyncedAt: accountFacts.get(a.id)!.sync.lastSyncedAt,
    }));
  // How fresh the page's numbers are: the OLDEST last sync over the live
  // (non-partner) accounts that have posts. Null (unknown) when there are none,
  // or when any of them has no sync time: a date would overstate freshness.
  const postAccountIds = new Set(platformPosts.map((p) => p.connectedAccountId));
  const postSyncTimes = connectedAccounts
    .filter((a) => a.provider !== PARTNER_PROVIDER && postAccountIds.has(a.id))
    .map((a) => accountFacts.get(a.id)!.sync.lastSyncedAt);
  const dataAsOf = postSyncTimes.includes(null) ? null : ((postSyncTimes as string[]).sort()[0] ?? null);

  const dealGate = { orgId: communityId, orgKind: "COMMUNITY" as const };
  const [nowFacts, dealTerms, archivedDeals, activeDeals, archivedBrandDeals] = await Promise.all([
    loadCreatorNowFacts({
      orgId: communityId,
      creatorId,
      membership,
      orgKind: "COMMUNITY",
      now,
    }),
    coachEditableDeals(dealGate, creatorId),
    coachArchivedDeals(dealGate, creatorId),
    coachActiveDeals(dealGate, creatorId, studentAccounts),
    coachArchivedBrandDeals(dealGate, creatorId),
  ]);

  // The deal chips and the Top Videos / Latest Posts filter: every deal this
  // member's live accounts are attached to, PLUS every coach-editable deal, so
  // a deal with no account yet (one the coach just added) still gets a chip.
  // An ARCHIVED deal never does: archiving leaves its accounts bound, so the
  // account half must drop it (archivedDeals lists it for Restore instead).
  const campaignOptions = Array.from(
    new Map(
      [
        // Never the community's own program row: it is not a UGC deal.
        ...connectedAccounts.flatMap((a) =>
          a.campaign && !a.campaign.archivedAt && a.campaign.brand?.orgType !== "COMMUNITY" ? [a.campaign] : [],
        ),
        ...dealTerms,
      ].map((d) => [d.id, { id: d.id, name: d.name }]),
    ).values(),
  ).sort((a, b) => a.name.localeCompare(b.name));
  const reauthHandles = new Set(
    connectedAccounts
      .filter((a) => a.needsReauthAt)
      .map((a) => `${a.platform}:${a.username}`),
  );


  return NextResponse.json({
    now: nowFacts,
    creator: {
      id: row.creatorId,
      name: row.name,
      // NO email — the community lens shows name/handle/metrics only (the
      // leader already sees these on the roster); never PII like email.
      image: resolvedImage,
      username: connectedAccounts[0]?.username ?? null,
      joinedAt: (membership?.joinedAt ?? new Date(0)).toISOString(),
      totalViews,
      // Prefer the shared rollup's video count; the local dedup is a
      // belt-and-braces fallback for the unlikely empty-rollup case.
      videoCount: videoCount || dedupedVideoCount,
      platforms: Array.from(platformSet).sort(),
      connectedAccountCount: connectedAccounts.length,
      // Cross-brand context the leader already sees on the roster (money-free).
      brands: row.brands,
      brandCount: row.brandCount,
      campaigns: row.campaigns,
      campaignCount: row.campaignCount,
      publicProfileUrl: profileUrls.get(creatorId) ?? null,
      // Per-account handles (platform + username) for clickable profile links,
      // deduped on platform:username. profileUrl is the LAST row's, as before.
      // The health facts come from the handle's live non-partner rows only, and
      // a failing row wins over a healthy twin (chipFacts).
      accounts: Array.from(
        new Map(
          connectedAccounts
            .filter((a) => a.username)
            .map((a) => [
              `${a.platform}:${a.username}`,
              {
                platform: a.platform,
                username: a.username as string,
                profileUrl: accountProfileUrls.get(a.id) ?? null,
                needsReauth: reauthHandles.has(`${a.platform}:${a.username}`),
                ...chipFacts(
                  connectedAccounts.filter(
                    (r) => r.platform === a.platform && r.username === a.username && r.provider !== PARTNER_PROVIDER,
                  ),
                  accountFacts,
                ),
              },
            ]),
        ).values(),
      ),
    },
    viewsOverTime,
    viewsPerPlatform,
    postFrequency,
    topVideos,
    campaignOptions,
    dealTerms,
    archivedDeals,
    activeDeals,
    // Archived brand deals (id + name only): an account left on one is on no
    // UGC deal and may be moved off. Never offered for restore.
    archivedBrandDeals,
    // Every live account of the student (legacy partner rows aside), for the
    // coach's link / remove controls. No token or lifecycle column.
    studentAccounts,
    partnerAccounts,
    dataAsOf,
    dailySyncHourUtc: siteSettings ? getEffectiveAutoRefreshHour(siteSettings) : null,
  });
}

type AccountSyncFacts = { sync: AccountSyncHealth; onProgramRow: boolean; twinGroup: string | null };

const NO_FACTS: AccountSyncFacts = {
  sync: { lastSyncedAt: null, failingSince: null, errorKind: null, failCount: 0 },
  onProgramRow: false,
  twinGroup: null,
};
const syncedMs = (f: AccountSyncFacts) => (f.sync.lastSyncedAt ? Date.parse(f.sync.lastSyncedAt) : -Infinity);

/**
 * One handle chip's facts from its live non-partner rows: a failing row wins
 * (the one failing longest), else the most recently synced. A handle held only
 * by a partner row reports no sync (that rail is no longer synced).
 */
function chipFacts(rows: readonly { id: string }[], facts: Map<string, AccountSyncFacts>): AccountSyncFacts {
  const all = rows.map((r) => facts.get(r.id)!);
  const failing = all.filter((f) => f.sync.failCount > 0);
  if (failing.length > 0)
    return failing.reduce((a, b) => ((a.sync.failingSince ?? "") <= (b.sync.failingSince ?? "") ? a : b));
  return all.reduce<AccountSyncFacts | null>((a, b) => (!a || syncedMs(b) > syncedMs(a) ? b : a), null) ?? NO_FACTS;
}

/**
 * Per account: its sync health, whether it sits on the community's program row
 * (a COMMUNITY org's deal, never a UGC deal), and its twin group.
 *
 * TWINS: one student's live rows on the same platform that share at least one
 * platformPostId (the same platform account connected twice through Post for
 * Me). The group id is the smallest account id in it; null when alone. Partner
 * rows are a separate rail that copies posts by design, so they never twin.
 * Read from the post list the page already loaded: no extra query.
 */
function syncFactsByAccount(
  accounts: readonly ({
    id: string;
    platform: string;
    provider: string;
    campaign: { brand: { orgType: string } | null } | null;
  } & Parameters<typeof toAccountSyncHealth>[0])[],
  posts: readonly { connectedAccountId: string; platform: string; platformPostId: string; viewsSyncedAt: Date | null }[],
): Map<string, AccountSyncFacts> {
  // Account id -> its platform, for live non-partner rows only (twin candidates).
  const twinPlatform = new Map(accounts.filter((a) => a.provider !== PARTNER_PROVIDER).map((a) => [a.id, a.platform]));
  const newestViewSync = new Map<string, number>();
  const firstOwner = new Map<string, string>();
  const parent = new Map<string, string>();
  const root = (id: string) => {
    let r = id;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const p of posts) {
    const t = p.viewsSyncedAt?.getTime();
    if (t !== undefined && t > (newestViewSync.get(p.connectedAccountId) ?? -Infinity))
      newestViewSync.set(p.connectedAccountId, t);
    const platform = twinPlatform.get(p.connectedAccountId);
    if (!platform) continue;
    // Keyed on the ACCOUNT's platform: a TikTok and an Instagram row that happen
    // to share a platformPostId string are never twins.
    const key = `${platform}:${p.platformPostId}`;
    const other = firstOwner.get(key);
    if (!other) {
      firstOwner.set(key, p.connectedAccountId);
      continue;
    }
    const [a, b] = [root(other), root(p.connectedAccountId)];
    if (a === b) continue;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    parent.set(hi, lo);
    if (!parent.has(lo)) parent.set(lo, lo);
  }
  return new Map(
    accounts.map((a) => {
      const viewSync = newestViewSync.get(a.id);
      return [
        a.id,
        {
          sync: toAccountSyncHealth(a, viewSync === undefined ? null : new Date(viewSync)),
          onProgramRow: a.campaign?.brand?.orgType === "COMMUNITY",
          twinGroup: parent.has(a.id) ? root(a.id) : null,
        },
      ];
    }),
  );
}

/**
 * DELETE /api/community/creators/[id] — remove a creator (member) from THIS
 * community's roster. The community-side mirror of DELETE
 * /api/brand/creators/[id]; reuses the SAME {@link removeCreatorFromOrg} engine
 * — only the authorization gate differs.
 *
 * Authorization: `requireCommunityLeader` resolves the leader's `communityId`
 * (the community org that owns the BrandMembership rows) and admits the OWNER
 * or a BrandTeamMember manager of a COMMUNITY org. A non-leader / non-community
 * org → 403 (propagated).
 *
 * IDOR-safe: removal is keyed on the session-derived `communityId` (NEVER a
 * request value), so a leader can only remove a CURRENT member of THEIR OWN
 * community. A creatorId that is not a member → 404 (no existence leak).
 *
 * Effect (see lib/remove-creator.ts): deletes the BrandMembership row — dropping
 * the member from `getCommunityMemberIds` and every cross-brand rollup —
 * detaches their ConnectedAccounts attached to this community's own campaign,
 * unlinks their community campaigns (clears brandId), removes their
 * CreatorPayoutInfo for this community, and cleans the bidirectional inspiration
 * links — all inside one transaction, scoped to THIS community. The creator's
 * User/Video/PlatformPost data is never deleted. Reversible by re-inviting.
 * Idempotent + concurrent-double-remove safe.
 */
async function deleteHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { id: creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // The community entity is never a member of itself; reject removing self/org.
  if (creatorId === leader.communityId || creatorId === leader.userId) {
    return NextResponse.json(
      { error: "Cannot remove yourself" },
      { status: 400 },
    );
  }

  // (J10-2) The removal tx holds the creator-lifecycle advisory lock for up to
  // 60s and can block behind a concurrent account-delete of the same creator. A
  // terminal interactive-transaction timeout is translated by the engine into a
  // typed RemoveCreatorConflictError — map it to a retryable 409 (mirrors the
  // reassign route's P2028→409) instead of letting routeHandler 500 it.
  let result;
  try {
    result = await removeCreatorFromOrg(
      leader.communityId,
      creatorId,
      leader.userId,
    );
  } catch (err) {
    if (err instanceof RemoveCreatorConflictError) {
      return NextResponse.json(
        { error: "That removal timed out, please try again" },
        { status: 409 },
      );
    }
    throw err;
  }

  if (!result.removed) {
    return NextResponse.json(
      { error: "Member not found in your roster" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    removed: true,
    detachedAccounts: result.detachedAccounts,
  });
}

export const DELETE = routeHandler("community/creators/[id] DELETE", deleteHandler);
