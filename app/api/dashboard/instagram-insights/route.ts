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
import {
  scopeControlledCampaignIds,
  scopeAdmitsPersonalCampaigns,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  fetchAccountInsights,
  type AccountInsights,
} from "@/lib/instagram/insights";
import {
  PLACEHOLDER_TOKEN_PROVIDERS,
} from "@/lib/providers/placeholder-token";
import { sameRailWhere } from "@/lib/connected-account/rails";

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
  /**
   * Set when the user has Instagram accounts but ALL of them are on an
   * aggregator provider (lib/providers/placeholder-token.ts), so this widget
   * can hide itself rather than nag them to connect. The wire value stays the
   * historical "PFM_ONLY" string because app/dashboard/page.tsx matches on it;
   * it now means "managed-provider only", OUTSTAND included.
   */
  readonly providerLimitation?: "PFM_ONLY";
}

export async function GET(): Promise<NextResponse<DashboardInstagramResponse>> {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error as NextResponse<DashboardInstagramResponse>;

  // Base filter: the user's non-disconnected direct-Meta (not POST_FOR_ME)
  // Instagram accounts. Only direct-Meta tokens carry the
  // `instagram_manage_insights` scope this widget needs; PFM-managed accounts
  // post fine but can't power this widget.
  const igDirectWhere = {
    userId: userId!,
    platform: "INSTAGRAM" as const,
    disconnectedAt: null,
    // EXCLUDE every aggregator provider, not just POST_FOR_ME. An OUTSTAND row
    // stores a PLACEHOLDER accessToken (lib/providers/placeholder-token.ts); it
    // decrypts fine and then Graph rejects it, so picking one here surfaced a
    // permanent "Could not decrypt / Graph did not return data" widget error.
    provider: { notIn: [...PLACEHOLDER_TOKEN_PROVIDERS] },
    // API-rail rows only. A token-less row (tracking-only, partner, or a
    // deauthorised Instagram) has nothing to decrypt; picking one answered a
    // 500 "Could not decrypt access token" instead of "no account".
    ...sameRailWhere(true),
  };

  // Pick the FIRST such account (createdAt asc). Under impersonation the widget
  // must never surface an account (its insights, handle, or profile pic) whose
  // CAMPAIGN is owned by another org M happens to belong to — so restrict the
  // candidate set to accounts whose campaign is owned by the bound org
  // (`scopeOrgId`); a campaignless account is denied (fail-closed). Self-access
  // is byte-identical (the plain findFirst path is unchanged).
  let account:
    | {
        username: string;
        profilePictureUrl: string | null;
        platformUserId: string;
        accessToken: string;
      }
    | null;
  if (impersonating) {
    const candidates = await prisma.connectedAccount.findMany({
      where: igDirectWhere,
      orderBy: { createdAt: "asc" },
      select: {
        username: true,
        profilePictureUrl: true,
        platformUserId: true,
        accessToken: true,
        campaignId: true,
      },
    });
    const [scoped, admitPersonal] = await Promise.all([
      scopeControlledCampaignIds(
        scopeOrgId!,
        candidates
          .map((c) => c.campaignId)
          .filter((c): c is string => c !== null),
      ),
      scopeAdmitsPersonalCampaigns(scopeOrgId!),
    ]);
    const picked =
      candidates.find((c) =>
        c.campaignId === null
          ? admitPersonal
          : scoped.has(c.campaignId),
      ) ?? null;
    account = picked
      ? {
          username: picked.username,
          profilePictureUrl: picked.profilePictureUrl,
          platformUserId: picked.platformUserId,
          accessToken: picked.accessToken,
        }
      : null;
  } else {
    account = await prisma.connectedAccount.findFirst({
      where: igDirectWhere,
      orderBy: { createdAt: "asc" },
      select: {
        username: true,
        profilePictureUrl: true,
        platformUserId: true,
        accessToken: true,
      },
    });
  }

  if (!account) {
    // Distinguish "no IG at all" from "PFM-only" so the widget can hide
    // itself in the latter case instead of nagging to connect. Under
    // impersonation, scope the PFM presence check to the bound org too — never
    // reveal that M has a PFM Instagram account in another org.
    let pfmCount: number;
    if (impersonating) {
      const pfmCandidates = await prisma.connectedAccount.findMany({
        where: {
          userId: userId!,
          platform: "INSTAGRAM",
          disconnectedAt: null,
          provider: { in: [...PLACEHOLDER_TOKEN_PROVIDERS] },
        },
        select: { campaignId: true },
      });
      const scopedPfm = await scopeControlledCampaignIds(
        scopeOrgId!,
        pfmCandidates
          .map((c) => c.campaignId)
          .filter((c): c is string => c !== null),
      );
      const admitPersonalPfm = await scopeAdmitsPersonalCampaigns(scopeOrgId!);
      pfmCount = pfmCandidates.filter((c) =>
        c.campaignId === null
          ? admitPersonalPfm
          : scopedPfm.has(c.campaignId),
      ).length;
    } else {
      pfmCount = await prisma.connectedAccount.count({
        where: {
          userId: userId!,
          platform: "INSTAGRAM",
          disconnectedAt: null,
          provider: { in: [...PLACEHOLDER_TOKEN_PROVIDERS] },
        },
      });
    }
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
          "Instagram Graph API did not return data. You may be rate-limited. Try again in a few minutes.",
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
