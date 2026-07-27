/**
 * GET /api/community/[communityId]/members-view
 *
 * CREATOR-FACING community leaderboard. `[communityId]` is the COMMUNITY org id
 * directly (a `User` with `orgType === "COMMUNITY"`). Returns the ranked
 * leaderboard of the viewer's PEERS — every member's views, de-duped video
 * count, avg views, posting cadence, engagement rate, follower count, the
 * platforms they post to, and their individual videos — with the viewer's own
 * row flagged (`isViewer`) and their rank surfaced.
 *
 * MEMBER-GUARDED (security-critical):
 *  - the caller is resolved from the SESSION (`requireSession().userId`) — we
 *    NEVER trust a client-passed identity.
 *  - the caller must be a current `BrandMembership(brandId=communityId,
 *    creatorId=sessionUserId)` member of THIS community, else 403. A creator
 *    cannot view a community they don't belong to even by guessing the id.
 *
 * It ALSO returns a MONEY-FREE dashboard bundle (`dashboard`) — the rich
 * community visuals a creator may see (hero KPIs · reach/cadence/growth trends ·
 * roster health · top content), built by {@link buildMemberDashboard}. That
 * builder mirrors the leader dashboard's NON-MONEY sections and OMITS every
 * earnings/spend lane (no Earnings KPI, no earnings trend band, no Campaigns
 * band); `?window=30d|90d` widens the trend series only.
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
import type { MemberViewResponse } from "@/lib/community/member-view/types";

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
      dashboard: null,
    };
    return NextResponse.json(empty);
  }

  const leaderboard = await aggregateMemberLeaderboard(memberIds, userId);

  const viewerRank = leaderboard.find((r) => r.isViewer)?.rank ?? null;

  // OWNER VISIBILITY GATE (defense-in-depth, primary): when the org owner has
  // hidden community-wide analytics (showMemberCommunityAnalytics=false),
  // WITHHOLD the community-WIDE surfaces at the SERVER so the data never reaches
  // the browser — not merely hidden CSS. We DROP the peer leaderboard rows
  // (`leaderboard: []`), skip the heavy dashboard builder entirely
  // (`dashboard: null`), and zero the community-wide totals. The member's OWN
  // standing is preserved: `viewerRank` + `totalMembers` still surface "You're
  // #N of M". Absent/true → full analytics (default, current behavior).
  if (community.showMemberCommunityAnalytics === false) {
    const hidden: MemberViewResponse = {
      communityName,
      communityLogo,
      theme,
      totalMembers: memberIds.length,
      totalVideos: 0,
      totalViews: 0,
      viewerRank,
      leaderboard: [],
      dashboard: null,
      communityAnalyticsHidden: true,
    };
    return NextResponse.json(hidden);
  }

  // Money-free dashboard bundle scoped to THIS community's members. The
  // leaderboard rows already carry every member's identity (name + image), so
  // the dashboard's health/content label maps need no extra `User` query. This
  // builder NEVER computes or serializes money (see
  // `lib/community/member-view/dashboard.ts`).
  const identities = leaderboard.map((r) => ({
    creatorId: r.creatorId,
    name: r.name,
    image: r.image,
  }));
  const dashboard = await buildMemberDashboard(
    communityId,
    memberIds,
    identities,
    window,
  );

  const totalVideos = leaderboard.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = leaderboard.reduce((sum, r) => sum + r.totalViews, 0);

  const response: MemberViewResponse = {
    communityName,
    communityLogo,
    theme,
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    viewerRank,
    leaderboard,
    dashboard,
    communityAnalyticsHidden: false,
  };

  return NextResponse.json(response);
}
