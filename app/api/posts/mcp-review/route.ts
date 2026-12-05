import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { currentMcpActor } from "@/lib/mcp/actor";
import { readMcpPostReview } from "@/lib/mcp/post-review";
import { createSignedDownloadUrl } from "@/lib/storage";
import type { McpPostReview } from "@/lib/mcp/review-types";

const headers = { "Cache-Control": "private, no-store" };
const unavailable = () => NextResponse.json({ error: "This review link is no longer available." }, { status: 404, headers });

export async function GET(req: NextRequest) {
  const { userId, actingAsTarget, error } = await requireSession();
  if (error || !userId || currentMcpActor()) {
    return NextResponse.json({ error: "Sign in to Ripple to review this post." }, { status: 401, headers });
  }
  const acting = actingAsTarget ? null : await resolveActingUserId(userId);
  if (!acting || acting.error || acting.impersonating) {
    return NextResponse.json({ error: "Exit impersonation to review this post." }, { status: 403, headers });
  }

  const id = req.nextUrl.searchParams.get("review");
  if (!id || !/^[a-f0-9]{64}$/.test(id)) return unavailable();

  const review = await readMcpPostReview(id, userId);
  if (!review) return unavailable();
  const { videoId, ...settings } = review;
  const [video, accounts, campaign] = await Promise.all([
    prisma.video.findFirst({
      where: { id: videoId, userId, clipsDeletedAt: null },
      select: { id: true, filename: true, durationSec: true, storagePath: true },
    }),
    prisma.connectedAccount.findMany({
      where: {
        id: { in: settings.accountIds },
        userId,
        disconnectedAt: null,
        ...(settings.campaignId ? { campaignId: settings.campaignId } : {}),
      },
      select: { id: true, platform: true, username: true, displayName: true },
    }),
    settings.campaignId ? prisma.campaign.findFirst({
      where: { id: settings.campaignId, userId, archivedAt: null },
      select: { defaultHashtags: true },
    }) : null,
  ]);
  if (!video || accounts.length !== settings.accountIds.length || (settings.campaignId && !campaign)) return unavailable();

  const { storagePath, ...videoDetails } = video;
  const previewUrl = await createSignedDownloadUrl(storagePath, 30 * 60);
  const result: McpPostReview = {
    ...settings, id, video: { ...videoDetails, previewUrl }, accounts,
    campaignDefaultHashtags: campaign?.defaultHashtags ?? null,
  };
  return NextResponse.json(result, { headers });
}
