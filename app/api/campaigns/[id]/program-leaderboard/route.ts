/**
 * GET /api/campaigns/[id]/program-leaderboard?view=creators|videos
 *
 * Creator-facing leaderboard for a brand UGC program. Aggregates published posts
 * across every creator's copy of the program (all Campaign rows that share the
 * same brandId).
 *
 * Access: the caller must either own the campaign row or be a member of the
 * brand program (BrandMembership) tied to the underlying brand.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { resolveCreatorDisplayName } from "@/lib/campaigns/creator-display-name";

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

function buildPlatformUrl(
  platform: string,
  username: string,
  platformPostId: string | null,
): string | null {
  if (!platformPostId) return null;
  const normalized = platform.toUpperCase();
  if (normalized === "INSTAGRAM") {
    return `https://www.instagram.com/reel/${platformPostId}/`;
  }
  if (normalized === "TIKTOK") {
    return `https://www.tiktok.com/@${username}/video/${platformPostId}`;
  }
  return null;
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
    select: { brandId: true, userId: true },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json(
      { error: "Campaign not found or not a brand campaign" },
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

  // Impersonation scope: a leader "viewing as" a creator may only see the roster
  // for campaigns THEIR OWN org controls — never another brand's program the
  // shared member happens to also belong to. Validate the SESSION user (the
  // impersonator) owns/manages this campaign's brand. Without this, a leader of
  // org A "viewing as" member M ∈ brand B would pass the isMember(B, M) check
  // above and read B's full roster + per-creator totalPaid (money). (J4)
  if (acting.impersonating) {
    const sessionControlsCampaign =
      campaign.userId === sessionUserId ||
      brandId === sessionUserId ||
      (await prisma.brandTeamMember.findFirst({
        where: { brandId, userId: sessionUserId },
        select: { id: true },
      })) != null;
    if (!sessionControlsCampaign) {
      return NextResponse.json(
        { error: "Not authorized for this campaign" },
        { status: 403 },
      );
    }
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
    // Then layer on post stats (videoCount, totalViews) and — for leadership
    // only — payment totals. The payment read is SKIPPED entirely when the
    // requester can't see money (no leak, no wasted query).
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
              connectedAccounts: {
                select: { platform: true, username: true },
              },
            },
          },
        },
      }),
      prisma.scheduledPost.findMany({
        where: {
          campaignId: { in: programCampaignIds },
          status: "PUBLISHED",
        },
        select: {
          userId: true,
          targets: { select: { viewCount: true } },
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

    // Aggregate post stats per creator
    const postStats = new Map<string, { videoCount: number; totalViews: number }>();
    for (const post of posts) {
      const postViews = post.targets.reduce(
        (sum, t) => sum + (t.viewCount ?? 0),
        0,
      );
      const existing = postStats.get(post.userId) ?? { videoCount: 0, totalViews: 0 };
      postStats.set(post.userId, {
        videoCount: existing.videoCount + 1,
        totalViews: existing.totalViews + postViews,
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
  const targets = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHED",
      scheduledPost: {
        campaignId: { in: programCampaignIds },
        status: "PUBLISHED",
      },
    },
    select: {
      platformPostId: true,
      publishedAt: true,
      viewCount: true,
      connectedAccount: {
        select: { platform: true, username: true },
      },
      scheduledPost: {
        select: {
          id: true,
          userId: true,
          description: true,
          video: { select: { thumbnailPath: true } },
          user: { select: { name: true, image: true } },
        },
      },
    },
    orderBy: { viewCount: "desc" },
    take: 100,
  });

  const rawVideos = targets
    .map((t) => {
      const platform = t.connectedAccount.platform;
      const username = t.connectedAccount.username;
      const platformPostId = t.platformPostId;
      return {
        postId: t.scheduledPost.id,
        creatorId: t.scheduledPost.userId,
        creatorName: t.scheduledPost.user.name,
        creatorImageRaw: t.scheduledPost.user.image,
        caption: t.scheduledPost.description ?? null,
        thumbnailRaw: t.scheduledPost.video?.thumbnailPath ?? null,
        platform,
        username,
        platformPostId,
        postUrl: buildPlatformUrl(platform, username, platformPostId),
        postedAt: t.publishedAt ? t.publishedAt.toISOString() : null,
        views: t.viewCount ?? 0,
      };
    })
    .sort((a, b) => b.views - a.views)
    .slice(0, 25);

  const [resolvedVideoImages, resolvedThumbnails] = await Promise.all([
    Promise.all(rawVideos.map((v) => resolveDisplayImage(v.creatorImageRaw))),
    Promise.all(rawVideos.map((v) => resolveDisplayImage(v.thumbnailRaw))),
  ]);

  const videos: VideoEntry[] = rawVideos.map((v, index) => ({
    rank: index + 1,
    postId: v.postId,
    creatorId: v.creatorId,
    creatorName: v.creatorName,
    creatorImage: resolvedVideoImages[index],
    caption: v.caption,
    thumbnail: resolvedThumbnails[index],
    platform: v.platform,
    username: v.username,
    platformPostId: v.platformPostId,
    postUrl: v.postUrl,
    postedAt: v.postedAt,
    views: v.views,
  }));

  return NextResponse.json(videos);
}
