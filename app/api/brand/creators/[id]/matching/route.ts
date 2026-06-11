/**
 * GET /api/brand/creators/[id]/matching — a creator's UnifiedVideo groups,
 * scoped to THIS brand's campaign.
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
 * Scope: groups owned by the creator where EVERY member post is on the
 * brand's campaign. The same-campaign invariant says a mixed group can never
 * exist, but this route FAILS CLOSED anyway: a group containing ANY
 * out-of-scope link (another campaign, a null campaign) is skipped entirely
 * rather than serialized — the same fail-closed philosophy the mutation
 * routes apply (they 404 a cross-campaign group instead of widening it).
 * Filtering only the offending links would still reveal the group's shape,
 * so the whole group is withheld.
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

  // Groups are creator-owned; the campaign scope keeps another campaign's
  // groups (e.g. the creator's own non-brand campaign) out of the brand panel.
  // `some` requires at least one member on the brand's campaign; `every`
  // FAILS CLOSED on mixed groups — a group with ANY out-of-scope member
  // (another campaign, or a null campaign, which `every` also rejects) is
  // excluded entirely, so a corrupted cross-campaign group can never leak
  // another campaign's or creator's posts through this read.
  const onBrandCampaign = {
    platformPost: {
      connectedAccount: { campaignId: guard.campaignId },
    },
  };
  // With a window, `some` additionally requires an in-window member post;
  // `every` stays the UNWINDOWED campaign scope (fail-closed on mixed groups,
  // but a group may legitimately have members outside the window).
  const someScope = windowResult.window
    ? {
        platformPost: {
          connectedAccount: { campaignId: guard.campaignId },
          postedAt: windowResult.window,
        },
      }
    : onBrandCampaign;
  const where = {
    userId: creatorId,
    links: {
      some: someScope,
      every: onBrandCampaign,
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
                  // campaignId is NOT serialized — it feeds the fail-closed
                  // mixed-group skip below.
                  select: { username: true, platform: true, campaignId: true },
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
  // code that EVERY serialized link is on the brand's campaign and SKIP any
  // group that isn't (fail closed — never serialize a foreign post, even if
  // the DB filter is ever loosened). Mixed groups violate the same-campaign
  // invariant, so in practice this drops nothing.
  const inScopeVideos = unifiedVideos.filter((uv) =>
    uv.links.every(
      (link) =>
        link.platformPost.connectedAccount.campaignId === guard.campaignId,
    ),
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
      viewCount: link.platformPost.viewCount,
      likeCount: link.platformPost.likeCount,
      commentCount: link.platformPost.commentCount,
      postedAt: link.platformPost.postedAt,
      manualOverride: link.manualOverride,
      // "Mark Irrelevant" (brand lens): the group keeps its links (flag ≠
      // unmatch) but the panel card renders the flagged state with an Undo.
      // Absent on the creator-side family — the shared panel defaults false.
      markedIrrelevant: link.platformPost.markedIrrelevantAt != null,
    }));

    return {
      id: uv.id,
      label: uv.label,
      videoId: uv.videoId,
      createdAt: uv.createdAt,
      platformPosts: posts,
      aggregated: {
        totalViews: posts.reduce((sum, p) => sum + p.viewCount, 0),
        totalLikes: posts.reduce((sum, p) => sum + p.likeCount, 0),
        totalComments: posts.reduce((sum, p) => sum + p.commentCount, 0),
        platformCount: new Set(posts.map((p) => p.platform)).size,
        postCount: posts.length,
      },
    };
  });

  return NextResponse.json({ items, total, page, limit });
}
