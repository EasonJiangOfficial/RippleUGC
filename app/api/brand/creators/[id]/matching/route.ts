/**
 * GET /api/brand/creators/[id]/matching — a creator's UnifiedVideo groups,
 * under the brand MEMBER-VISIBILITY lens.
 *
 * Brand-side mirror of GET /api/unified-videos (the creator match-panel's
 * "Matched" tab data source). Same response shape — `items` of groups with
 * per-post stats and aggregates — so the shared ManualMatchPanel renders
 * either family unchanged. The groups themselves are produced by the
 * per-creator auto-matcher pipeline (lib/matching/*) plus manual matches;
 * this route only READS that shared state, it never runs a second matcher.
 *
 * Auth: requireBrandSession + guardBrandMatchingCreator (creator must be a
 * member of the caller's brand; 404 on foreign creators — no existence leak;
 * COMMUNITY orgs rejected with 403).
 *
 * Scope (MEMBER VISIBILITY, owner-approved): groups owned by the creator
 * where EVERY member post is on a VISIBLE account —
 *  - THIS brand's campaigns (`campaign.brandId === brandId`), or
 *  - one of the member's PERSONAL campaigns (campaign.brandId IS NULL), or
 *  - no campaign at all.
 * The hard privacy line (#244) stands: a group containing ANY post on
 * ANOTHER brand's campaign is skipped entirely rather than serialized — the
 * same fail-closed philosophy the mutation routes apply. Filtering only the
 * offending links would still reveal the group's shape, so the whole group
 * is withheld. Personal-campaign posts are READ-ONLY on the brand side: each
 * serialized post carries `onCampaign` so the shared panel renders
 * off-campaign versions without mutation controls (the mutation routes stay
 * strictly campaign-scoped and fail closed regardless).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { parsePostedWindow } from "@/lib/posted-window";
import { guardBrandMatchingCreator } from "./_guard";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId } = await params;
  const guard = await guardBrandMatchingCreator(brandId!, creatorId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  const { searchParams } = req.nextUrl;
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const limit = Math.min(
    50,
    Math.max(1, Number(searchParams.get("limit") ?? "20")),
  );

  // Optional pay-cycle window (?start/&end — strict, 400 on a bad date): a
  // group is IN the window when AT LEAST ONE of its platform posts was posted
  // inside it (the group still renders whole — all member posts — so a
  // boundary-straddling video keeps its full cross-platform context).
  const windowResult = parsePostedWindow(searchParams);
  if (!windowResult.ok) {
    return NextResponse.json({ error: windowResult.error }, { status: 400 });
  }

  // The member-visibility account scope: this brand's campaigns, a personal
  // campaign (brandId null), or no campaign. Both null-side clauses are
  // needed — a null campaignId does not match the relation filter. An
  // account on ANOTHER brand's campaign (brandId set, not this brand) can
  // never match any clause.
  const onVisibleAccount = {
    platformPost: {
      connectedAccount: {
        OR: [
          { campaign: { brandId: guard.brandId } },
          { campaignId: null },
          { campaign: { brandId: null } },
        ],
      },
    },
  };
  // With a window, `some` additionally requires an in-window member post;
  // `every` stays the UNWINDOWED visibility scope (fail-closed on groups
  // touching another brand, but a group may legitimately have members
  // outside the window).
  const someScope = windowResult.window
    ? {
        platformPost: {
          connectedAccount: {
            OR: [
              { campaign: { brandId: guard.brandId } },
              { campaignId: null },
              { campaign: { brandId: null } },
            ],
          },
          postedAt: windowResult.window,
        },
      }
    : onVisibleAccount;
  const where = {
    userId: creatorId,
    links: {
      some: someScope,
      every: onVisibleAccount,
    },
  };

  const [total, unifiedVideos] = await Promise.all([
    prisma.unifiedVideo.count({ where }),
    prisma.unifiedVideo.findMany({
      where,
      include: {
        links: {
          include: {
            platformPost: {
              include: {
                connectedAccount: {
                  // campaignId + campaign.brandId are NOT serialized — they
                  // feed the fail-closed foreign-brand skip below and the
                  // per-post onCampaign flag.
                  select: {
                    username: true,
                    platform: true,
                    campaignId: true,
                    campaign: { select: { brandId: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  // Defense in depth on top of the where-clause: re-verify in application
  // code that EVERY serialized link is on a VISIBLE account and SKIP any
  // group that isn't (fail closed — never serialize another brand's post,
  // even if the DB filter is ever loosened).
  const inScopeVideos = unifiedVideos.filter((uv) =>
    uv.links.every((link) => {
      const account = link.platformPost.connectedAccount;
      return (
        account.campaign?.brandId === guard.brandId ||
        account.campaignId === null ||
        account.campaign?.brandId === null
      );
    }),
  );

  // Identical item mapping to GET /api/unified-videos — the shared panel
  // consumes `platformPosts` (linkId for unmatch, view/posted for sorting).
  const items = inScopeVideos.map((uv) => {
    const posts = uv.links.map((link) => ({
      linkId: link.id,
      platformPostId: link.platformPost.id,
      platform: link.platformPost.platform,
      username: link.platformPost.connectedAccount.username,
      caption: link.platformPost.caption,
      mediaUrl: link.platformPost.mediaUrl,
      // Click-through to the live post: stored canonical URL (B3) plus the
      // platform-EXTERNAL post id for URL construction when no permalink is
      // stored (the serialized `platformPostId` above is the DB ROW id the
      // panel's heal/irrelevant endpoints key on — a long-standing misnomer).
      permalinkUrl: link.platformPost.permalinkUrl ?? null,
      externalPostId: link.platformPost.platformPostId,
      viewCount: link.platformPost.viewCount,
      likeCount: link.platformPost.likeCount,
      commentCount: link.platformPost.commentCount,
      postedAt: link.platformPost.postedAt,
      manualOverride: link.manualOverride,
      // "Mark Irrelevant" (brand lens): the group keeps its links (flag ≠
      // unmatch) but the panel card renders the flagged state with an Undo.
      // Absent on the creator-side family — the shared panel defaults false.
      markedIrrelevant: link.platformPost.markedIrrelevantAt != null,
      // Member visibility: false for a personal-campaign / no-campaign post.
      // The shared panel renders those versions WITHOUT mutation controls
      // (unmatch / irrelevant / picker) — they are display-only here.
      onCampaign:
        link.platformPost.connectedAccount.campaign?.brandId === guard.brandId,
    }));

    return {
      id: uv.id,
      label: uv.label,
      videoId: uv.videoId,
      createdAt: uv.createdAt,
      platformPosts: posts,
      aggregated: {
        // A cross-posted video's figures are its BEST platform copy's, never the sum
        // (owner 2026-11-03; lib/org/video-group.ts). Field names kept for clients.
        totalViews: Math.max(0, ...posts.map((p) => p.viewCount)),
        totalLikes: Math.max(0, ...posts.map((p) => p.likeCount)),
        totalComments: Math.max(0, ...posts.map((p) => p.commentCount)),
        platformCount: new Set(posts.map((p) => p.platform)).size,
        postCount: posts.length,
      },
    };
  });

  return NextResponse.json({ items, total, page, limit });
}
