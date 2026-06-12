/**
 * GET /api/unified-videos/unmatched — PlatformPosts not in any unified group
 *
 * Returns video-type PlatformPosts that haven't been matched yet,
 * useful for the UI to show "orphan" posts for manual linking.
 */
import { NextRequest, NextResponse } from "next/server";
import { Platform } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isMatchablePlatform } from "@/lib/matching/platforms";
import { markedIrrelevantActor } from "@/lib/marked-irrelevant";

const VIDEO_TYPES = ["VIDEO", "REELS", "REEL"];

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = req.nextUrl;
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") ?? "20")));
  // Scope to a campaign when provided — the matching panel passes the
  // campaign id so a campaign only shows posts from ITS own accounts,
  // not every account the user owns (e.g. an unattached account whose
  // campaignId is null must never leak into another campaign's panel).
  const campaignId = searchParams.get("campaignId");
  // Optional platform filter — the missing-platform picker passes the one
  // platform it needs (e.g. YOUTUBE) so it only fetches relevant posts.
  // An INVALID platform value is rejected with a 400 rather than silently
  // ignored: ignoring it would widen the result from one platform to ALL
  // platforms, so the placeholder picker would fail open on bad input.
  const rawPlatform = searchParams.get("platform")?.toUpperCase();
  let platform: Platform | undefined;
  if (rawPlatform !== undefined) {
    // The matching allowlist (IG / TikTok / YouTube / Facebook) is the
    // contract — a value outside it fails closed.
    if (isMatchablePlatform(rawPlatform as Platform)) {
      platform = rawPlatform as Platform;
    } else {
      return NextResponse.json(
        { error: "Invalid platform filter" },
        { status: 400 },
      );
    }
  }

  const where = {
    connectedAccount: {
      userId: userId!,
      ...(campaignId ? { campaignId } : {}),
    },
    mediaType: { in: VIDEO_TYPES },
    unifiedVideoLink: null,
    ...(platform ? { platform } : {}),
  };

  const [total, posts] = await Promise.all([
    prisma.platformPost.count({ where }),
    prisma.platformPost.findMany({
      where,
      include: {
        connectedAccount: {
          select: { username: true, platform: true },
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
    // "Mark Irrelevant" on the creator lens — a flagged post renders muted
    // and can't join a NEW match. The actor ("BRAND" | "CREATOR") drives the
    // undo affordance: a creator may only undo their OWN marks (money safety).
    markedIrrelevant: p.markedIrrelevantAt != null,
    markedIrrelevantBy: markedIrrelevantActor(p),
  }));

  return NextResponse.json({ items, total, page, limit });
}
