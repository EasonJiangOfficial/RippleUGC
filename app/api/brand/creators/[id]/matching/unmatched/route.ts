/**
 * GET /api/brand/creators/[id]/matching/unmatched — a creator's video posts
 * that aren't in any UnifiedVideo group, under the brand MEMBER-VISIBILITY
 * lens: posts on THIS brand's campaign accounts PLUS the member's
 * personal-campaign (campaign.brandId IS NULL) and no-campaign accounts.
 * The hard privacy line (#244) stands: posts on ANOTHER brand's campaign can
 * never match the scope. Off-campaign posts carry `onCampaign: false` and
 * are display-only in the shared panel (unselectable — the create/link
 * mutation routes stay strictly campaign-scoped and fail closed regardless).
 *
 * Brand-side mirror of GET /api/unified-videos/unmatched (the creator
 * match-panel's "Unmatched" tab + missing-platform picker data source). Same
 * response shape so the shared ManualMatchPanel renders either family
 * unchanged.
 *
 * The optional `platform` filter is STRICT: an invalid value is a 400, never
 * silently ignored — ignoring it would widen the result from one platform to
 * ALL platforms and make the placeholder picker fail open on bad input
 * (mirrors the creator route).
 *
 * Auth: requireBrandSession + guardBrandMatchingCreator (404 on foreign
 * creators — no existence leak).
 */
import { NextRequest, NextResponse } from "next/server";
import { Platform } from "@prisma/client";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { isMatchablePlatform } from "@/lib/matching/platforms";
import { parsePostedWindow } from "@/lib/posted-window";
import { guardBrandMatchingCreator } from "../_guard";

const VIDEO_TYPES = ["VIDEO", "REELS", "REEL"];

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

  // Optional pay-cycle window (?start/&end) — strict like the platform
  // filter below: a bad date is a 400, never a silently widened list.
  const windowResult = parsePostedWindow(searchParams);
  if (!windowResult.ok) {
    return NextResponse.json({ error: windowResult.error }, { status: 400 });
  }

  const rawPlatform = searchParams.get("platform")?.toUpperCase();
  let platform: Platform | undefined;
  if (rawPlatform !== undefined) {
    // The matching allowlist (IG / TikTok / YouTube / Facebook) is the
    // contract — a value outside it fails closed (mirrors the creator route).
    if (isMatchablePlatform(rawPlatform as Platform)) {
      platform = rawPlatform as Platform;
    } else {
      return NextResponse.json(
        { error: "Invalid platform filter" },
        { status: 400 },
      );
    }
  }

  // THIS creator's posts on a VISIBLE account: the brand's campaigns, one of
  // the member's personal campaigns (brandId null), or no campaign. Both
  // null-side clauses are needed — a null campaignId does not match the
  // relation filter. Posts on ANOTHER brand's campaign (brandId set, not
  // this brand) can never match any clause — the privacy guard.
  const where = {
    connectedAccount: {
      userId: creatorId,
      OR: [
        { campaign: { brandId: guard.brandId } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    },
    mediaType: { in: VIDEO_TYPES },
    unifiedVideoLink: null,
    ...(platform ? { platform } : {}),
    ...(windowResult.window ? { postedAt: windowResult.window } : {}),
  };

  const [total, posts] = await Promise.all([
    prisma.platformPost.count({ where }),
    prisma.platformPost.findMany({
      where,
      include: {
        connectedAccount: {
          // campaignId is NOT serialized — it derives the onCampaign flag.
          select: {
            username: true,
            platform: true,
            campaignId: true,
            campaign: { select: { brandId: true } },
          },
        },
        hash: {
          select: { hashValue: true, hashFailed: true },
        },
      },
      orderBy: { postedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const items = posts.map((p) => ({
    id: p.id,
    platform: p.platform,
    username: p.connectedAccount.username,
    caption: p.caption,
    mediaUrl: p.mediaUrl,
    // Click-through to the live post: stored canonical URL (B3) plus the
    // platform-EXTERNAL post id for URL construction when no permalink is
    // stored (`id` above is the DB ROW id the panel's heal/irrelevant
    // endpoints key on).
    permalinkUrl: p.permalinkUrl ?? null,
    externalPostId: p.platformPostId,
    viewCount: p.viewCount,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    postedAt: p.postedAt,
    hashStatus: p.hash
      ? p.hash.hashFailed
        ? "failed"
        : "hashed"
      : "pending",
    // "Mark Irrelevant" (brand lens): flagged posts STAY in the list so the
    // brand can see + undo the flag on the panel card, but they render muted
    // and can't be selected into a NEW manual match (the create route also
    // rejects them server-side). The creator-side /api/unified-videos family
    // doesn't carry this field — the shared panel treats absent as false.
    markedIrrelevant: p.markedIrrelevantAt != null,
    // Member visibility: false for a personal-campaign / no-campaign post.
    // Display-only in the shared panel — unselectable for new matches and
    // without the irrelevant control (the mutation routes 404 them anyway).
    onCampaign: p.connectedAccount.campaign?.brandId === guard.brandId,
  }));

  return NextResponse.json({ items, total, page, limit });
}
