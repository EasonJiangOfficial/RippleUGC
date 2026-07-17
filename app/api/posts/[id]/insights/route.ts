/**
 * GET /api/posts/[id]/insights
 *
 * Returns Instagram insights (reach, views, likes, comments, saves, shares,
 * total interactions, avg watch time) for a single ScheduledPost's published
 * Instagram target.
 *
 * Auth: requireSession — caller must own the ScheduledPost.
 * Status codes:
 *   200 { insights: MediaInsights }   — success
 *   200 { insights: null }            — not yet published / no IG target / not yet populated
 *   401 unauthorized
 *   404 post not found / no IG target
 *   503 Graph API rate-limited or temporarily unavailable
 */
import { NextResponse } from "next/server";

import { resolveActingUserId } from "@/lib/community";
import { scopeControlledCampaignIds } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  fetchMediaInsights,
  type MediaInsights,
} from "@/lib/instagram/insights";

type Params = { params: Promise<{ id: string }> };

interface InsightsResponse {
  readonly insights: MediaInsights | null;
  readonly error?: string;
}

export async function GET(_req: Request, { params }: Params): Promise<NextResponse<InsightsResponse>> {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error as NextResponse<InsightsResponse>;

  const { id } = await params;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      status: true,
      // Impersonation scoping reconciles the post's campaign against the bound
      // org; never serialized (the response is `{ insights }`).
      campaignId: true,
      targets: {
        where: {
          connectedAccount: {
            platform: "INSTAGRAM",
            disconnectedAt: null,
          },
        },
        select: {
          platformPostId: true,
          status: true,
          connectedAccount: {
            select: {
              id: true,
              platformUserId: true,
              accessToken: true,
            },
          },
        },
      },
    },
  });

  if (!post) {
    return NextResponse.json({ insights: null, error: "Post not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" M may not read IG
  // insights for a post whose campaign is owned by ANOTHER brand M belongs to.
  // Admit iff the post's campaign is owned by the bound org (`scopeOrgId`); a
  // post with no campaign is denied under impersonation (fail-closed). 404 to
  // hide existence, matching this route's not-found style. No-op for self.
  if (impersonating) {
    if (
      post.campaignId === null ||
      !(await scopeControlledCampaignIds(scopeOrgId!, [post.campaignId])).has(
        post.campaignId,
      )
    ) {
      return NextResponse.json(
        { insights: null, error: "Post not found" },
        { status: 404 },
      );
    }
  }

  if (post.targets.length === 0) {
    return NextResponse.json(
      { insights: null, error: "No Instagram target on this post" },
      { status: 404 },
    );
  }

  // Pick the first IG target that has actually been published (has a platformPostId)
  const publishedTarget = post.targets.find(
    (t) => !!t.platformPostId && t.status === "PUBLISHED",
  );

  if (!publishedTarget || !publishedTarget.platformPostId) {
    // Not yet published — return 200 with null insights so the client can render
    // a friendly "insights are populating" empty state.
    return NextResponse.json({ insights: null });
  }

  // Look up the PlatformPost to get media type (reels vs feed)
  const platformPost = await prisma.platformPost.findFirst({
    where: {
      connectedAccountId: publishedTarget.connectedAccount.id,
      platformPostId: publishedTarget.platformPostId,
      platform: "INSTAGRAM",
    },
    select: { mediaType: true },
  });

  let decryptedToken: string;
  try {
    decryptedToken = decrypt(publishedTarget.connectedAccount.accessToken);
  } catch {
    return NextResponse.json(
      { insights: null, error: "Could not decrypt access token. Reconnect this account." },
      { status: 500 },
    );
  }

  const insights = await fetchMediaInsights(
    publishedTarget.platformPostId,
    platformPost?.mediaType ?? "VIDEO",
    decryptedToken,
  );

  if (insights === null) {
    return NextResponse.json(
      {
        insights: null,
        error:
          "Instagram Graph API did not return data. You may be rate-limited. Try again in a few minutes.",
      },
      { status: 503 },
    );
  }

  return NextResponse.json({ insights });
}
