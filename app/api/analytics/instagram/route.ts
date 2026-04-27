/**
 * GET /api/analytics/instagram
 *
 * Returns per-post and account-level Instagram insights for a connected
 * Instagram Business account. Demonstrates use of the
 * `instagram_business_manage_insights` scope (Meta App Review).
 *
 * Query params:
 *   - accountId: ConnectedAccount.id (required)
 *   - days: 1..90, default 30
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import dayjs from "dayjs";

import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  fetchAccountInsights,
  fetchMediaInsights,
  type AccountInsights,
  type MediaInsights,
} from "@/lib/instagram/insights";

const querySchema = z.object({
  accountId: z.string().min(1, "accountId is required"),
  days: z.coerce.number().int().min(1).max(90).default(30),
});

const POST_LIMIT = 12;
const INSIGHTS_MAX_AGE_DAYS = 30;

interface PostPayload {
  id: string;
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  mediaType: string;
  postedAt: string;
  insights: MediaInsights | null;
}

interface AnalyticsResponse {
  account: {
    id: string;
    username: string;
    displayName: string | null;
    profilePictureUrl: string | null;
    followersCount: number | null;
    mediaCount: number | null;
  };
  accountInsights: AccountInsights | null;
  posts: PostPayload[];
  fetchedAt: string;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const parsed = querySchema.safeParse({
    accountId: searchParams.get("accountId"),
    days: searchParams.get("days") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid query" },
      { status: 400 },
    );
  }

  const { accountId, days } = parsed.data;

  const account = await prisma.connectedAccount.findFirst({
    where: {
      id: accountId,
      userId: userId!,
      platform: "INSTAGRAM",
      disconnectedAt: null,
    },
    select: {
      id: true,
      username: true,
      displayName: true,
      profilePictureUrl: true,
      followersCount: true,
      mediaCount: true,
      platformUserId: true,
      accessToken: true,
    },
  });

  if (!account) {
    return NextResponse.json(
      { error: "Instagram account not found" },
      { status: 404 },
    );
  }

  let decryptedToken: string;
  try {
    decryptedToken = decrypt(account.accessToken);
  } catch {
    return NextResponse.json(
      { error: "Could not decrypt access token. Reconnect this account." },
      { status: 500 },
    );
  }

  const recentPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: account.id,
      platform: "INSTAGRAM",
    },
    orderBy: { postedAt: "desc" },
    take: POST_LIMIT,
    select: {
      id: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      mediaType: true,
      postedAt: true,
    },
  });

  const insightsCutoff = dayjs().subtract(INSIGHTS_MAX_AGE_DAYS, "day");
  const eligibleForInsights = recentPosts.filter((p) =>
    dayjs(p.postedAt).isAfter(insightsCutoff),
  );

  const untilUnix = Math.floor(Date.now() / 1000);
  const sinceUnix = untilUnix - days * 86_400;

  // Fire all requests in parallel: per-post insights + account insights.
  const [postInsightsResults, accountInsights] = await Promise.all([
    Promise.all(
      eligibleForInsights.map((post) =>
        fetchMediaInsights(
          post.platformPostId,
          post.mediaType ?? "VIDEO",
          decryptedToken,
        ),
      ),
    ),
    fetchAccountInsights(
      account.platformUserId,
      decryptedToken,
      sinceUnix,
      untilUnix,
    ),
  ]);

  const insightsById = new Map<string, MediaInsights | null>();
  eligibleForInsights.forEach((post, index) => {
    insightsById.set(post.id, postInsightsResults[index] ?? null);
  });

  // Detect a hard rate-limit / outage: if every per-post and the account-level
  // call came back null, surface a 503 so the UI can prompt the user to retry.
  const everyMediaCallFailed =
    eligibleForInsights.length > 0 &&
    postInsightsResults.every((r) => r === null);
  if (everyMediaCallFailed && accountInsights === null) {
    return NextResponse.json(
      {
        error:
          "Instagram Graph API did not return data. You may be rate-limited — try again in a few minutes.",
      },
      { status: 503 },
    );
  }

  const posts: PostPayload[] = recentPosts.map((post) => ({
    id: post.id,
    platformPostId: post.platformPostId,
    caption: post.caption,
    mediaUrl: post.mediaUrl,
    mediaType: post.mediaType ?? "UNKNOWN",
    postedAt: post.postedAt.toISOString(),
    insights: insightsById.get(post.id) ?? null,
  }));

  const response: AnalyticsResponse = {
    account: {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      profilePictureUrl: account.profilePictureUrl,
      followersCount: account.followersCount,
      mediaCount: account.mediaCount,
    },
    accountInsights,
    posts,
    fetchedAt: new Date().toISOString(),
  };

  return NextResponse.json(response);
}
