/**
 * GET /api/community/[communityId]/members-view
 *
 * CREATOR-FACING community view. `[communityId]` is the COMMUNITY org id
 * directly (a `User` with `orgType === "COMMUNITY"`). Returns:
 *  - `leaderboard` — the community's members, VIEWS-RANKED, carrying rank ·
 *    name · image · totalViews · videoCount · isViewer. Money-free.
 *  - `viewerStats` + `viewerRank` — the viewer's OWN metrics and standing.
 *  - community-WIDE totals + a money-free, peer-free `dashboard` bundle.
 *
 * PEER VISIBILITY — TWO OWNER INSTRUCTIONS (both 2026-08-08). The reasoning
 * lives on `MemberLeaderboardEntry` in lib/community/member-view/types.ts;
 * the short version:
 *
 *  (1) "on student view can you remove them being able to see the other members
 *      analytics?" — this route stopped serializing every peer's views, avg
 *      views, cadence, engagement, followers, platforms and videos.
 *  (2) "there shouldnt just be a member list it should be the leaderboard" —
 *      because a creator on a BRAND CAMPAIGN already sees precisely that board
 *      (`/api/campaigns/[id]/leaderboard` → `CampaignCreatorRow`: rank, views,
 *      video count, engagement, even a per-peer video drill-down).
 *
 * So peer PERFORMANCE is shared here again, in the ranked order the aggregation
 * produces. What is NOT shared, ever, for anybody but yourself, is MONEY — the
 * invariant the campaign board states outright and the one real line. This
 * route reads no money column, imports no earnings aggregator, and a derived
 * test asserts the whole payload is money-free.
 *
 * The re-widening is deliberate and NARROW: peers are still PROJECTED, through
 * an explicit field allowlist (`toLeaderboardEntry`), to exactly what the UI
 * renders. Cadence, followers, per-peer videos, platforms, avg views and
 * engagement stay server-side — shipping bytes the client merely hides is the
 * non-fix this route rejected in (1), and that reasoning survives (2).
 * Leaders are untouched — this route is member-facing only; the leader lenses
 * (app/api/community/dashboard, .../creators) still show member analytics as
 * before.
 *
 * MEMBER-GUARDED (security-critical):
 *  - the caller is resolved from the SESSION (`requireSession().userId`) — we
 *    NEVER trust a client-passed identity.
 *  - the caller must be a current `BrandMembership(brandId=communityId,
 *    creatorId=sessionUserId)` member of THIS community, else 403. A creator
 *    cannot view a community they don't belong to even by guessing the id.
 *
 * It ALSO returns a MONEY-FREE, PEER-FREE dashboard bundle (`dashboard`) — the
 * COMMUNITY-WIDE visuals a creator may see (hero KPIs · reach/cadence/growth
 * trends · platform mix · view distribution), built by
 * {@link buildMemberDashboard}. That builder mirrors the leader dashboard's
 * NON-MONEY sections and OMITS every earnings/spend lane (no Earnings KPI, no
 * earnings trend band, no Campaigns band) AND every per-peer band (no
 * creators-health rows, no top-videos grid — both name other members);
 * `?window=30d|90d` widens the trend series only.
 *
 * Money is NEVER included — the member-view shapes carry no earnings field by
 * design and no Payment/Decimal/pay-snapshot is read on this path (the route
 * imports NEITHER the leader earnings aggregators NOR `buildOrgDashboard`; it
 * uses only money-free aggregators that select no pay column). See
 * docs/plans/community-feature.md.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { resolveStudentView } from "@/lib/community/student-view";
import { reconcileImpersonatedCommunity } from "@/lib/community/member-access";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import {
  getCommunityMemberIds,
  aggregateMemberLeaderboard,
} from "@/lib/community/member-view/aggregate";
import { buildMemberDashboard } from "@/lib/community/member-view/dashboard";
import { parseBrandThemeColors } from "@/lib/brand-theme";
import { resolveDisplayImage } from "@/lib/resolve-image";
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import type {
  MemberLeaderboardRow,
  MemberLeaderboardEntry,
  MemberViewResponse,
} from "@/lib/community/member-view/types";
import {
  isMemberBlockHidden,
  resolveHiddenMemberBlocks,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

/**
 * PEER PROJECTION (the privacy boundary — owner, 2026-08-08).
 *
 * Narrows a fully-computed member row down to the four IDENTITY fields a peer
 * may see. Written as an explicit allowlist, NOT `delete`/rest-spread, so a new
 * metric added to `MemberLeaderboardRow` later cannot ride along into the member
 * payload: it simply is not copied. Sorted by name by the caller, so the ORDER
 * carries no performance signal either.
 */
/**
 * Project a fully-computed member row down to what a PEER may see.
 *
 * This is an EXPLICIT ALLOWLIST, not a spread — every field a peer receives is
 * named here, so a metric added to `MemberLeaderboardRow` later is withheld by
 * DEFAULT rather than leaking the moment someone extends the row. The route's
 * derived test bans exactly `fields(MemberLeaderboardRow) \ fields(MemberLeaderboardEntry)`,
 * so the ban list widens automatically too.
 *
 * WHY THESE FIVE, AND NOT THE OTHERS (owner, 2026-08-08: the member view
 * "shouldnt just be a member list it should be the leaderboard"). Each is
 * justified against the board a creator ALREADY sees on a brand campaign
 * (`lib/campaigns/creator-leaderboard/types.ts` → `CampaignCreatorRow`):
 *
 *   rank        CampaignCreatorRow.rank        — and it is the whole ask
 *   name/image  CampaignCreatorRow.name/image  — identity, already shipped
 *   totalViews  CampaignCreatorRow.totalViews  — the board's primary metric
 *   videoCount  CampaignCreatorRow.videoCount  — its secondary metric
 *   isViewer    CampaignCreatorRow.isViewer    — "You" highlight, already shipped
 *
 * WITHHELD even though the campaign board carries them: `platforms`,
 * `avgViews`, `engagementRate`, and the per-peer `videos[]` drill-down —
 * because NOTHING on this surface renders them for a peer, and shipping bytes
 * the UI hides is precisely the non-fix this route rejected when the metrics
 * were first removed. WITHHELD with no precedent at all: `followers` and
 * `postsPerWeek`, which not even the campaign board exposes peer-to-peer.
 *
 * WITHHELD ABSOLUTELY, FOREVER: money. No earnings field exists on either shape
 * and no money column is read on this path. That — not performance — is the
 * privacy line this product holds.
 */
function toLeaderboardEntry(row: MemberLeaderboardRow): MemberLeaderboardEntry {
  return {
    rank: row.rank,
    creatorId: row.creatorId,
    name: row.name,
    image: row.image,
    totalViews: row.totalViews,
    videoCount: row.videoCount,
    isViewer: row.isViewer,
  };
}

/**
 * The community leaderboard a member may see: every member, in the RANKED order
 * the aggregation already produced (total views desc, rank positional).
 *
 * It was name-sorted while peer metrics were withheld, specifically so the
 * ORDER could not leak the ranking. The owner then asked for the leaderboard
 * back, so the ranking is the point again and the views order is restored.
 */
function buildLeaderboard(
  rows: readonly MemberLeaderboardRow[],
): MemberLeaderboardEntry[] {
  return rows.map(toLeaderboardEntry);
}

interface RouteContext {
  params: Promise<{ communityId: string }>;
}

/**
 * Trend-series window for the money-free dashboard bundle. Widens the trend
 * charts only (hero deltas stay fixed at 30d-vs-prior-30d). Unknown → 30d.
 */
const windowSchema = z.enum(["30d", "90d"]).catch("30d");

export async function GET(
  req: NextRequest,
  { params }: RouteContext,
): Promise<NextResponse> {
  // 1. Authenticate — caller identity comes from the SESSION, never the client.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A community/brand leader "viewing as" a creator must see the member-view
  // that creator sees — GET reads act as the impersonated creator (mutations
  // are blocked by middleware). resolveActingUserId returns the validated
  // impersonated creator, else falls back to the session user.
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  const { communityId } = await params;

  // 1b. J2-3: an impersonation ("view as") is bound to the leader's OWN
  //     community. A leader of A viewing a member shared with community B must
  //     NOT read B's roster/dashboard through the impersonation. Reconcile via
  //     the ONE shared member guard BEFORE any target-community query (404 —
  //     never reveal B's org, branding, or members). This BINDS the previously
  //     unbound "view as" on this live surface to the leader's own community.
  const mismatch = reconcileImpersonatedCommunity(acting, communityId);
  if (mismatch) return mismatch;

  // 2. The target must be a real COMMUNITY org (not an arbitrary user/brand id).
  const community = await prisma.user.findUnique({
    where: { id: communityId },
    // brandColors: the community's theme JSON — the member view re-skins
    // itself with the community's colors (Ripple logo kept). Parsed/validated
    // server-side into `theme` below; never returned raw.
    select: {
      id: true,
      orgType: true,
      brandName: true,
      name: true,
      brandColors: true,
      // brandLogo: the leader's uploaded logo (storage path or https URL).
      // Resolved to a renderable URL below and shown beside the community name
      // in the creator-facing header.
      brandLogo: true,
      // Owner toggle: when false, community-WIDE analytics are withheld from
      // members (see the branch below). Absent/true → shown (default).
      showMemberCommunityAnalytics: true,
      // PER-BLOCK member visibility (owner, 2026-08-08). The stable keys the
      // manager switched off; folded together with the coarse flag above by the
      // ONE shared reconciler `resolveHiddenMemberBlocks`. Default [] → nothing
      // hidden → today's behaviour for every existing community.
      hiddenMemberBlocks: true,
    },
  });

  if (!community || community.orgType !== COMMUNITY_ORG_TYPE) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  // 2b. IMPERSONATION SCOPE (TENANT-BOUND / auth seam): under "View as" the acting
  //     id is the impersonated creator M, so the membership guard below would let
  //     a leader unlock ANY community M belongs to — including one owned by a
  //     DIFFERENT org. Authorize the community against the CLAIM ORG the session
  //     is bound to (`scopeOrgId`): the target community must be the very org the
  //     session controls. 404 (not 403) so a foreign community M belongs to is
  //     indistinguishable from a missing one — the impersonation guard must not
  //     become an existence oracle (P1-GATE2 F6); matches the not-a-community 404
  //     above. No-op off-impersonation → self-access is byte-identical.
  if (acting.impersonating && communityId !== acting.scopeOrgId) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  // 3. MEMBER GUARD — verified server-side from the session userId. A non-member
  //    (or a stale/forged client identity) can never read another community's
  //    members. 403, not 404, so a member who mistypes still gets the right
  //    signal while a non-member is explicitly denied.
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: userId },
    },
    select: { id: true },
  });

  if (!membership) {
    // "Student view": the one narrow exception to the 403 — a live, explicitly
    // entered, read-only preview held by the LIVE session user (`sessionUserId`,
    // never the acting id) for THIS community, which they own or staff. Skipped
    // under an impersonation so a preview can never compose with an identity
    // swap. No cookie ⇒ no-op ⇒ this 403 fires exactly as before.
    //
    // The roster this unlocks is not new authority for anyone who can hold the
    // cookie: only OWNER and MANAGER seats can reach this surface at all
    // (middleware confines EDITOR / HEAD_EDITOR to /editor and VA to /va), and
    // both already read the same roster through the leader surfaces.
    const preview = acting.impersonating
      ? { active: false as const }
      : await resolveStudentView(communityId, sessionUserId);
    if (!preview.active) {
      return NextResponse.json(
        { error: "You are not a member of this community" },
        { status: 403 },
      );
    }
  }

  if (isMemberBlockHidden(community, "dashboard")) {
    return NextResponse.json({ error: "dashboard_hidden" }, { status: 404 });
  }

  const communityName = community.brandName ?? community.name ?? "Community";
  // Community brand theme (colors only — NO logo; the member view keeps the
  // Ripple logo). Invalid/absent brandColors → null → members see the default
  // app styling.
  const theme = parseBrandThemeColors(community.brandColors);
  // Leader's uploaded logo → renderable URL (signed storage URL or passthrough
  // https). Null-safe: an unset logo or a signing failure yields null and the
  // header falls back to name-only.
  const communityLogo = await resolveDisplayImage(community.brandLogo);
  const window: DashboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );
  const memberIds = await getCommunityMemberIds(communityId);

  // PER-BLOCK MEMBER VISIBILITY (owner, 2026-08-08: "allow managers to turn off
  // or on what blocks students see"). ONE reconciler folds the legacy coarse
  // `showMemberCommunityAnalytics` master together with the per-block
  // `hiddenMemberBlocks` refinement into a single hidden-key set — see
  // lib/org/member-blocks.ts for the precedence rule (master hides the whole
  // analytics group; the array can only ever add). Everything below reads THIS
  // set, so there is exactly one place that decides what a member may see.
  const hiddenBlocks = resolveHiddenMemberBlocks(community);
  const shows = (key: MemberBlockKey) => !hiddenBlocks.has(key);
  // Sorted for a stable payload; KEYS only, never data.
  const hiddenBlockKeys = [...hiddenBlocks].sort();

  // Defensive: caller is a member, so there is always ≥1 id — but stay safe.
  if (memberIds.length === 0) {
    const empty: MemberViewResponse = {
      communityName,
      communityLogo,
      theme,
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      viewerRank: null,
      leaderboard: [],
      viewerStats: null,
      dashboard: null,
      communityAnalyticsHidden: community.showMemberCommunityAnalytics === false,
      hiddenBlocks: hiddenBlockKeys,
    };
    return NextResponse.json(empty);
  }

  // The ranked pass still runs SERVER-SIDE — it is what yields the viewer's own
  // rank, the viewer's own stats row, and the community-wide totals. What
  // changed is what gets SERIALIZED: peers are projected below to the narrow
  // leaderboard entry, and every metric outside it stays in this process.
  const rankedRows = await aggregateMemberLeaderboard(memberIds, userId);

  const viewerRow = rankedRows.find((r) => r.isViewer) ?? null;
  const viewerRank = viewerRow?.rank ?? null;

  // OWNER VISIBILITY GATE (defense-in-depth, primary): every block the manager
  // switched off is WITHHELD AT THE SERVER so its data never reaches the browser
  // — not merely hidden CSS. A `display:none` block is a privacy setting that
  // leaks to anyone who opens devtools, which is precisely why this surface
  // already withholds peer metrics server-side.
  //
  // This one gate now covers BOTH mechanisms, reconciled above by
  // `resolveHiddenMemberBlocks`:
  //   · the coarse `showMemberCommunityAnalytics=false` master, which resolves
  //     to ALL FIVE analytics keys → the response below is byte-for-byte what it
  //     was before per-block toggles existed (dashboard:null, leaderboard:[],
  //     viewerStats:null, community totals zeroed, own rank kept), and
  //   · the per-block `hiddenMemberBlocks` refinement, which hides any subset.
  //
  // The member's OWN standing is NEVER hidden by either: `viewerRank` +
  // `totalMembers` always surface "You're #N of M" — that is the member's own
  // rank, not community-wide analytics.
  //
  // Orthogonal to the peer-analytics rule: peer METRICS beyond the leaderboard
  // projection are withheld from members ALWAYS, block toggles or no.
  const showHero = shows("hero");
  const showTrends = shows("trends");
  const showContent = shows("content");
  const showCadence = shows("cadence");
  const showJoins = shows("joins");
  const showViewsTrend = shows("viewsTrend");
  const showHeroMembers = shows("heroMembers");
  const showHeroVideos = shows("heroVideos");
  const showHeroViews = shows("heroViews");
  const showViewsByPlatform = shows("viewsByPlatform");
  const showVideosByPlatform = shows("videosByPlatform");
  const showViewDistribution = shows("viewDistribution");
  const showStanding = shows("standing");

  // Money-free, peer-free dashboard bundle scoped to THIS community's members.
  // The ranked rows already carry every member's identity (name + image), so the
  // dashboard's content label map needs no extra `User` query. This builder
  // NEVER computes or serializes money, and no longer emits the per-peer bands
  // (see `lib/community/member-view/dashboard.ts`).
  //
  // Every band hidden → the builder is not called AT ALL (`dashboard: null`),
  // so none of its queries run. Some bands hidden → it is called with a band
  // filter and skips exactly those aggregations; the hidden keys are ABSENT from
  // the bundle rather than zeroed.
  const identities = rankedRows.map((r) => ({
    creatorId: r.creatorId,
    name: r.name,
    image: r.image,
  }));
  const dashboard =
    showHero || showTrends || showContent
      ? await buildMemberDashboard(communityId, memberIds, identities, window, {
          hero: showHero,
          trends: showTrends,
          content: showContent,
        })
      : null;
  if (dashboard?.trends) {
    if (!showCadence) dashboard.trends.cadence = [];
    if (!showJoins) dashboard.trends.newMembers = [];
    if (!showViewsTrend) dashboard.trends.viewsByPlatform = [];
  }
  if (dashboard?.hero) {
    if (!showHeroMembers) {
      dashboard.hero.totalMembers = 0;
      dashboard.hero.deltas.members = {
        current: 0,
        previous: 0,
        direction: "flat",
        deltaPct: null,
      };
    }
    if (!showHeroVideos) {
      dashboard.hero.totalVideos = 0;
      dashboard.hero.deltas.videos = {
        current: 0,
        previous: 0,
        direction: "flat",
        deltaPct: null,
      };
    }
    if (!showHeroViews) {
      dashboard.hero.totalViews = 0;
      dashboard.hero.deltas.views = {
        current: 0,
        previous: 0,
        direction: "flat",
        deltaPct: null,
      };
    }
  }
  if (dashboard?.content) {
    if (!showViewsByPlatform) dashboard.content.platformViews = [];
    if (!showVideosByPlatform) dashboard.content.platformVideos = [];
    if (!showViewDistribution) dashboard.content.viewDistribution = [];
  }

  // Community-WIDE totals (not per-peer): summed from the ranked rows here, on
  // the server, precisely so the per-member numbers they are summed from don't
  // have to be shipped for the client to add up. They ARE the hero block's
  // fallback numbers, so the hero toggle governs them: hidden → zeroed, exactly
  // as the coarse flag has always zeroed them.
  const totalVideos = showHero && showHeroVideos
    ? rankedRows.reduce((sum, r) => sum + r.videoCount, 0)
    : 0;
  const totalViews = showHero && showHeroViews
    ? rankedRows.reduce((sum, r) => sum + r.totalViews, 0)
    : 0;

  const response: MemberViewResponse = {
    communityName,
    communityLogo,
    theme,
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    viewerRank: showStanding ? viewerRank : null,
    // The ONE place peers cross the wire. Explicit field allowlist, ranked
    // order, money-free — see `toLeaderboardEntry`. Hidden → the empty array;
    // no peer name, rank, image or view count is serialized at all.
    leaderboard: shows("leaderboard") ? buildLeaderboard(rankedRows) : [],
    // The viewer's OWN row keeps its full metrics ("other members' analytics"
    // was the ask). Exactly one row can be flagged `isViewer`.
    viewerStats: shows("ownStats") ? viewerRow : null,
    dashboard,
    // Unchanged meaning: the COARSE master's own state, which the client uses
    // for the "Your standing" eyebrow. The per-block detail travels separately
    // on `hiddenBlocks` so neither field has to be re-derived from the other.
    communityAnalyticsHidden: community.showMemberCommunityAnalytics === false,
    hiddenBlocks: hiddenBlockKeys,
  };

  return NextResponse.json(response);
}
