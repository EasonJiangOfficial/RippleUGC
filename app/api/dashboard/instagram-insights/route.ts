/**
 * GET /api/dashboard/instagram-insights
 *
 * Returns account-level Instagram insights for the user's primary connected
 * Instagram account over the last 30 days. Used by the dashboard's
 * "Instagram (last 30 days)" widget.
 *
 * Auth: requireSession.
 * Status codes:
 *   200 { accountInsights, account }  — success or no IG account (account === null)
 *   401 unauthorized
 *   503 Graph API rate-limited or temporarily unavailable
 */
import { NextResponse } from "next/server";

import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  fetchAccountInsights,
  type AccountInsights,
} from "@/lib/instagram/insights";

const INSIGHT_WINDOW_DAYS = 30;

interface DashboardAccountSummary {
  readonly username: string;
  readonly profilePictureUrl: string | null;
}

interface DashboardInstagramResponse {
  readonly accountInsights: AccountInsights | null;
  readonly account: DashboardAccountSummary | null;
  readonly error?: string;
  /**
   * Signals to the dashboard widget that the user only has IG accounts
   * that can't power this widget (Post For Me uses its own auth, not a
   * Meta access token with `instagram_manage_insights`). The widget
   * hides itself rather than nag with a useless "Connect Instagram"
   * button when the user clearly has IG connected for posting.
   */
  readonly providerLimitation?: "PFM_ONLY";
}

export async function GET(): Promise<NextResponse<DashboardInstagramResponse>> {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error as NextResponse<DashboardInstagramResponse>;

  // Pick the user's first non-disconnected Instagram account whose
  // provider is direct Meta (not POST_FOR_ME). Only direct-Meta tokens
  // carry the `instagram_manage_insights` scope this widget needs;
  // PFM-managed accounts post fine but can't power this widget.
  const account = await prisma.connectedAccount.findFirst({
    where: {
      userId: userId!,
      platform: "INSTAGRAM",
      disconnectedAt: null,
      provider: { not: "POST_FOR_ME" },
    },
    orderBy: { createdAt: "asc" },
    select: {
      username: true,
      profilePictureUrl: true,
      platformUserId: true,
      accessToken: true,
    },
  });

  if (!account) {
    // Distinguish "no IG at all" from "PFM-only" so the widget can hide
    // itself in the latter case instead of nagging to connect.
    const pfmCount = await prisma.connectedAccount.count({
      where: {
        userId: userId!,
        platform: "INSTAGRAM",
        disconnectedAt: null,
        provider: "POST_FOR_ME",
      },
    });
    return NextResponse.json({
      accountInsights: null,
      account: null,
      ...(pfmCount > 0 ? { providerLimitation: "PFM_ONLY" as const } : {}),
    });
  }

  let decryptedToken: string;
  try {
    decryptedToken = decrypt(account.accessToken);
  } catch {
    return NextResponse.json(
      {
        accountInsights: null,
        account: {
          username: account.username,
          profilePictureUrl: account.profilePictureUrl,
        },
        error: "Could not decrypt access token. Reconnect this account.",
      },
      { status: 500 },
    );
  }

  const untilUnix = Math.floor(Date.now() / 1000);
  const sinceUnix = untilUnix - INSIGHT_WINDOW_DAYS * 86_400;

  const accountInsights = await fetchAccountInsights(
    account.platformUserId,
    decryptedToken,
    sinceUnix,
    untilUnix,
  );

  if (accountInsights === null) {
    return NextResponse.json(
      {
        accountInsights: null,
        account: {
          username: account.username,
          profilePictureUrl: account.profilePictureUrl,
        },
        error:
          "Instagram Graph API did not return data. You may be rate-limited — try again in a few minutes.",
      },
      { status: 503 },
    );
  }

  return NextResponse.json({
    accountInsights,
    account: {
      username: account.username,
      profilePictureUrl: account.profilePictureUrl,
    },
  });
}
