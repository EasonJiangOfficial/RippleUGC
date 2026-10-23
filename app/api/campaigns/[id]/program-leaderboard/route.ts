/**
 * GET /api/campaigns/[id]/program-leaderboard?view=creators|videos
 *
 * Creator-facing leaderboard for a brand UGC program. Aggregates PlatformPost
 * rows across every creator's copy of the program (all Campaign rows that
 * share the same brandId). Views and video counts come from PlatformPost —
 * the canonical store. PostTarget.viewCount is vestigial (nearly always
 * null); ScheduledPost only exists for posts Ripple itself published, so
 * native/imported videos would vanish if we counted it.
 *
 * Access: the caller must either own the campaign row or be a member of the
 * brand program (BrandMembership) tied to the underlying brand.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { resolveCreatorDisplayName } from "@/lib/campaigns/creator-display-name";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

type View = "creators" | "videos";

interface CreatorHandle {
  platform: string;
  username: string;
}

interface CreatorEntry {
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  videoCount: number;
  totalViews: number;
  // Payment-derived, PRIVATE to brand leadership. OMITTED (key absent, not
  // zeroed) for ordinary roster members and lower team roles — see the money
  // visibility gate in the creators view.
  totalPaid?: number;
  joinedAt: string | null;
  handles: CreatorHandle[];
  accountCount: number;
}

interface VideoEntry {
  rank: number;
  postId: string;
  creatorId: string;
  creatorName: string | null;
  creatorImage: string | null;
  caption: string | null;
  thumbnail: string | null;
  platform: string;
  username: string;
  platformPostId: string | null;
  postUrl: string | null;
  postedAt: string | null;
  views: number;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Caller identity comes from the SESSION, never the client. A brand/community
  // leader "viewing as" a creator reads as that creator (mutations are blocked by
  // middleware); the impersonation-scope guard below re-validates the SESSION user
  // so the "view as" cannot cross into another org's program.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  const { id: campaignId } = await params;
  const view = (req.nextUrl.searchParams.get("view") ?? "creators") as View;
  if (view !== "creators" && view !== "videos") {
    return NextResponse.json(
      { error: "view must be 'creators' or 'videos'" },
      { status: 400 },
    );
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    // masterCampaignId feeds the canonical session-scope guard (standalone-master
    // replica handling); brandId is required non-null just below anyway.
    select: { brandId: true, userId: true, masterCampaignId: true },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json(
      { error: "UGC Deal not found or not a brand UGC deal" },
      { status: 404 },
    );
  }

  // Impersonation scope (TENANT-BOUND) — evaluated IMMEDIATELY after existence /
  // brand-campaign validation and BEFORE the membership check, so a foreign
  // existing program is indistinguishable from a missing one: BOTH 404,
  // regardless of whether the impersonated member belongs to it. A brand/
  // community leader "viewing as" a creator may only see programs the org the
  // "View as" session is BOUND to (`scopeOrgId`) controls — never another brand's
  // roster the shared member happens to also belong to, and never every org the
  // impersonator manages. The canonical session-scope guard (brand tenant, else
  // standalone-master owner) fails closed and covers BOTH the creators and videos
  // views below. If this ran AFTER the 403 membership check, a non-member foreign
  // program would 403 while a nonexistent id 404s — an existence oracle (P1-GATE2
  // F6 / codex F1). No-op when not impersonating.
  if (
    acting.impersonating &&
    !(await sessionControlsCampaign(acting.scopeOrgId!, campaign))
  ) {
    return NextResponse.json(
      { error: "UGC Deal not found or not a brand UGC deal" },
      { status: 404 },
    );
  }

  const brandId = campaign.brandId;
  const isOwner = campaign.userId === userId;
  const isBrand = brandId === userId;

  let isMember = isOwner || isBrand;
  if (!isMember) {
    const membership = await prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId, creatorId: userId } },
      select: { id: true },
    });
    isMember = Boolean(membership);
  }

  if (!isMember) {
    return NextResponse.json(
      { error: "Not a member of this program" },
      { status: 403 },
    );
  }

  const programCampaigns = await prisma.campaign.findMany({
    where: { brandId },
    select: { id: true },
  });
  const programCampaignIds = programCampaigns.map((c) => c.id);

  if (programCampaignIds.length === 0) {
    return NextResponse.json([]);
  }

  if (view === "creators") {
    // ── Money visibility gate ────────────────────────────────────────────────
    // Per-creator payment totals (totalPaid) are PRIVATE to brand leadership.
    // Only the brand's OWNER (the org account itself) or a MANAGER-level team
    // member may see them. Ordinary roster members (BrandMembership creators)
    // AND lower team roles (EDITOR / HEAD_EDITOR / VA — VAs manage posting, not
    // money) receive the leaderboard with all payment fields OMITTED (absent,
    // not zeroed, so a client can never confuse 0 with hidden). Ranking is by
    // totalViews and is identical either way.
    //
    // The gate keys on `userId` — the ACTING user. Campaign-row ownership
    // (isOwner) is deliberately NOT a money grant: a creator's replica campaign
    // has userId === creatorId (lib/campaign/join-campaign.ts), so treating
    // isOwner as leadership would re-open the leak for any creator reading via
    // their own campaign id. A leader "viewing as" a member therefore sees the
    // member's-eye view without money — the safe default.
    let canSeeMoney = isBrand;
    if (!canSeeMoney) {
      const teamRole = await prisma.brandTeamMember.findUnique({
        where: { brandId_userId: { brandId, userId: userId! } },
        select: { role: true },
      });
      canSeeMoney = teamRole?.role === "OWNER" || teamRole?.role === "MANAGER";
    }

    // Source the creator list from BrandMembership so every creator who
    // joined the program shows up — even those with zero published posts.
    // Then layer on post stats (videoCount, totalViews) from PlatformPost
    // and — for leadership only — payment totals. The payment read is
    // SKIPPED entirely when the requester can't see money (no leak, no
    // wasted query).
    const [memberships, posts, payments] = await Promise.all([
      prisma.brandMembership.findMany({
        where: { brandId },
        select: {
          creatorId: true,
          joinedAt: true,
          creator: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              // REASSIGNMENT ESCAPE (codex FINAL F1): a creator's account whose
              // `campaignId` points at ANOTHER brand's program (e.g. @private-b
              // assigned to a brand-B campaign) must NOT surface as a handle on
              // THIS brand's leaderboard — the whole `creator.connectedAccounts`
              // relation loads every account the creator owns regardless of
              // program. Constrain the relation to accounts CURRENTLY assigned to
              // a campaign in this program (`programCampaignIds`); an account
              // reassigned out of the program leaves the set. Applied for EVERY
              // viewer (owner/brand/member/View-as), so no cross-org handle leaks
              // on any path.
              // `disconnectedAt: null` (2026-08-20): a cross-provider
              // reconnect soft-retires the superseded row but now KEEPS its
              // `campaignId` (the pay cycle needs that link — see
              // lib/accounts/retire-superseded.ts). These are LIVE handle
              // chips, so without this the same handle renders twice.
              connectedAccounts: {
                where: {
                  campaignId: { in: programCampaignIds },
                  disconnectedAt: null,
                },
                select: { platform: true, username: true },
              },
            },
          },
        },
      }),
      prisma.platformPost.findMany({
        where: {
          // REASSIGNMENT ESCAPE (codex F1-r4): only posts on accounts STILL
          // assigned to a program campaign. A reassigned (campaignId now
          // foreign) or detached (campaignId null) account drops out — same
          // predicate as the handle chips and the videos view. Applied for
          // EVERY viewer.
          connectedAccount: {
            campaignId: { in: programCampaignIds },
            disconnectedAt: null,
          },
        },
        select: {
          viewCount: true,
          // Cross-provider identity: the same media synced under two
          // providers is one video (lib/platform-post-identity.ts).
          platform: true,
          platformPostId: true,
          connectedAccount: { select: { userId: true } },
        },
      }),
      canSeeMoney
        ? prisma.payment.findMany({
            where: {
              brandId,
              status: { in: ["SENT", "CONFIRMED"] },
            },
            select: { creatorId: true, amount: true },
          })
        : Promise.resolve(
            [] as { creatorId: string | null; amount: Prisma.Decimal }[],
          ),
    ]);

    // Aggregate post stats per creator from PlatformPost (canonical view
    // store). videoCount is the PlatformPost row count so native/imported
    // videos count; totalViews is the raw viewCount sum (cross-platform
    // reach), never PostTarget.viewCount.
    const postStats = new Map<string, { videoCount: number; totalViews: number }>();
    for (const post of dedupePlatformPosts(posts)) {
      const creatorId = post.connectedAccount.userId;
      const existing = postStats.get(creatorId) ?? { videoCount: 0, totalViews: 0 };
      postStats.set(creatorId, {
        videoCount: existing.videoCount + 1,
        totalViews: existing.totalViews + (post.viewCount ?? 0),
      });
    }

    // Aggregate paid amounts per creator. p.amount is a Decimal money column
    // (audit P1-8) — accumulate with Decimal arithmetic, serialize on read.
    const paidByCreator = new Map<string, Prisma.Decimal>();
    for (const p of payments) {
      // A detached payment (creator deleted → creatorId SET NULL) is not
      // attributable to any live creator — skip it.
      if (!p.creatorId) continue;
      paidByCreator.set(
        p.creatorId,
        (paidByCreator.get(p.creatorId) ?? new Prisma.Decimal(0)).plus(p.amount),
      );
    }

    const resolvedImages = await Promise.all(
      memberships.map((m) => resolveDisplayImage(m.creator.image)),
    );

    const sortedCreators: CreatorEntry[] = memberships
      .map((m, idx) => {
        const stats = postStats.get(m.creatorId) ?? { videoCount: 0, totalViews: 0 };
        // Dedup handles per platform+username pair
        const handlesMap = new Map<string, CreatorHandle>();
        for (const acc of m.creator.connectedAccounts) {
          handlesMap.set(
            `${acc.platform}:${acc.username}`,
            { platform: acc.platform, username: acc.username },
          );
        }
        return {
          creatorId: m.creatorId,
          // Cross-user-visible: every roster member sees every other
          // member's row. Never emit the raw email — fall back to a masked
          // local-part (never the domain) when the creator has no name.
          name: resolveCreatorDisplayName(m.creator.name, m.creator.email),
          image: resolvedImages[idx],
          videoCount: stats.videoCount,
          totalViews: stats.totalViews,
          // OMIT the money key entirely for non-leadership requesters (do not
          // emit a 0 that a client could misread as "paid nothing").
          ...(canSeeMoney
            ? { totalPaid: toNum(paidByCreator.get(m.creatorId)) }
            : {}),
          joinedAt: m.joinedAt.toISOString(),
          handles: Array.from(handlesMap.values()),
          accountCount: handlesMap.size,
        };
      })
      // Sort by totalViews desc; ties broken by videoCount then join-date (older first)
      .sort((a, b) => {
        if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
        if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
        const aJoin = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
        const bJoin = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
        return aJoin - bJoin;
      })
      .map((entry, index) => ({ rank: index + 1, ...entry }));

    return NextResponse.json(sortedCreators);
  }

  // view === "videos"
  const videoPosts = await prisma.platformPost.findMany({
    where: {
      // REASSIGNMENT ESCAPE (codex FINAL F1): constrain the post's account to
      // one still assigned to this program (`programCampaignIds`); a
      // reassigned account (campaignId now foreign) or detached one
      // (campaignId null) drops out, so no foreign handle is serialized.
      // Applied for every viewer.
      connectedAccount: {
        campaignId: { in: programCampaignIds },
        disconnectedAt: null,
      },
    },
    select: {
      id: true,
      platformPostId: true,
      postedAt: true,
      viewCount: true,
      caption: true,
      mediaUrl: true,
      permalinkUrl: true,
      platform: true,
      connectedAccount: {
        select: {
          username: true,
          userId: true,
          user: { select: { name: true, image: true } },
        },
      },
    },
    orderBy: { viewCount: "desc" },
    take: 100,
  });

  const rawVideos = dedupePlatformPosts(videoPosts)
    .map((p) => {
      const platform = p.platform;
      const username = p.connectedAccount.username;
      const platformPostId = p.platformPostId || null;
      return {
        postId: p.id,
        creatorId: p.connectedAccount.userId,
        creatorName: p.connectedAccount.user.name,
        creatorImageRaw: p.connectedAccount.user.image,
        caption: p.caption ?? null,
        // PlatformPost.mediaUrl is often an expiring IG/TikTok CDN URL —
        // route it through the self-heal proxy, as every PlatformPost grid does.
        thumbnail: selfHealingThumbUrl(p.id, "PLATFORM_POST", p.mediaUrl),
        platform,
        username,
        platformPostId,
        postUrl: getPlatformVideoUrl(
          platform,
          p.platformPostId,
          username,
          p.permalinkUrl,
        ),
        postedAt: p.postedAt ? p.postedAt.toISOString() : null,
        views: p.viewCount ?? 0,
      };
    })
    .sort((a, b) => b.views - a.views)
    .slice(0, 25);

  const resolvedVideoImages = await Promise.all(
    rawVideos.map((v) => resolveDisplayImage(v.creatorImageRaw)),
  );

  const videos: VideoEntry[] = rawVideos.map((v, index) => ({
    rank: index + 1,
    postId: v.postId,
    creatorId: v.creatorId,
    creatorName: v.creatorName,
    creatorImage: resolvedVideoImages[index],
    caption: v.caption,
    thumbnail: v.thumbnail,
    platform: v.platform,
    username: v.username,
    platformPostId: v.platformPostId,
    postUrl: v.postUrl,
    postedAt: v.postedAt,
    views: v.views,
  }));

  return NextResponse.json(videos);
}
