/**
 * POST /api/accounts/sync-from-pfm
 *
 * Reconciliation endpoint: pulls every Post for Me social account
 * associated with this user (via `external_id` = userId) and creates
 * matching ConnectedAccount rows + kicks off a feed sync for each.
 *
 * Called by the /accounts page on mount so that users who connected
 * on PFM's hosted success page (because redirect_url_override is off
 * by default — see lib/providers/post-for-me.ts header) don't get
 * stranded with no row in our DB.
 *
 * This is idempotent: re-running it for the same user finds the same
 * sa_* IDs, upserts the rows, and no-ops on already-synced posts.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import axios from "axios";
import {
  postForMeProvider,
} from "@/lib/providers/post-for-me";
import type { Platform } from "@prisma/client";

interface PfmSocialAccount {
  id: string;
  platform: string;
  username?: string | null;
  user_id?: string | null;
  profile_photo_url?: string | null;
  external_id?: string | null;
  status?: "connected" | "disconnected";
  access_token_expires_at?: string | null;
}

const PLATFORM_SLUG_TO_ENUM: Record<string, Platform> = {
  instagram: "INSTAGRAM",
  tiktok: "TIKTOK",
};

function getApiBase(): string {
  return process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";
}

function getApiKey(): string | null {
  return process.env.POST_FOR_ME_API_KEY ?? null;
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Optional `?campaignId=...` so connections initiated from a campaign
  // page get the new ConnectedAccount row assigned to that campaign. Without
  // it, the row exists at the user level but the campaign page filters by
  // campaignId and won't show it.
  const { searchParams } = new URL(req.url);
  const campaignIdParam = searchParams.get("campaignId") || null;

  // Validate the campaign actually belongs to this user before we assign
  // rows to it — defense against URL-tampering trying to attach an account
  // to someone else's campaign.
  let validCampaignId: string | null = null;
  if (campaignIdParam) {
    const camp = await prisma.campaign.findFirst({
      where: { id: campaignIdParam, userId: userId! },
      select: { id: true },
    });
    if (camp) validCampaignId = camp.id;
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "POST_FOR_ME_API_KEY is not configured — non-admin posting via Post for Me is disabled.",
      },
      { status: 503 },
    );
  }

  try {
    // Pull all PFM accounts tagged with this user's external_id. PFM
    // filters server-side; default page size is 50, ample for any one
    // creator's connected-account count.
    const res = await axios.get<{ data?: PfmSocialAccount[] }>(
      `${getApiBase()}/v1/social-accounts`,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        params: { external_id: userId, status: "connected" },
        timeout: 30_000,
      },
    );

    const pfmAccounts = res.data?.data ?? [];
    const created: Array<{ id: string; platform: Platform; username: string }> = [];
    const updated: Array<{ id: string; platform: Platform; username: string }> = [];

    for (const sa of pfmAccounts) {
      const platform = PLATFORM_SLUG_TO_ENUM[sa.platform];
      if (!platform) continue; // skip unsupported platforms

      // Mirror the OAuth callback's upsert: prefer sa.user_id as our
      // platformUserId so the row stays meaningful, sa.id goes in
      // providerAccountId.
      const platformUserId = sa.user_id ?? sa.id;
      const placeholderToken = encrypt(`pfm:${sa.id}`);
      const tokenExpiresAt = sa.access_token_expires_at
        ? new Date(sa.access_token_expires_at)
        : null;

      const existing = await prisma.connectedAccount.findUnique({
        where: {
          userId_platform_platformUserId: {
            userId: userId!,
            platform,
            platformUserId,
          },
        },
      });

      const account = await prisma.connectedAccount.upsert({
        where: {
          userId_platform_platformUserId: {
            userId: userId!,
            platform,
            platformUserId,
          },
        },
        create: {
          userId: userId!,
          platform,
          platformUserId,
          provider: "POST_FOR_ME",
          providerAccountId: sa.id,
          username: sa.username ?? sa.id.slice(0, 16),
          profilePictureUrl: sa.profile_photo_url ?? null,
          accessToken: placeholderToken,
          refreshToken: null,
          tokenExpiresAt,
          // Only set campaignId on initial create — don't yank existing
          // rows from one campaign into another on a refresh.
          ...(validCampaignId ? { campaignId: validCampaignId } : {}),
        },
        update: {
          provider: "POST_FOR_ME",
          providerAccountId: sa.id,
          username: sa.username ?? sa.id.slice(0, 16),
          profilePictureUrl: sa.profile_photo_url ?? null,
          accessToken: placeholderToken,
          tokenExpiresAt,
          disconnectedAt: null,
          // When the user explicitly initiates from a specific campaign
          // page (validCampaignId set), reassign the row to that
          // campaign — even if it was previously bound to a different
          // one. The user's click on "Connect Instagram" inside the
          // campaign UI is unambiguous intent to attach the account to
          // *this* campaign. Without this, a row that exists from a
          // prior connect on /accounts or another campaign stays
          // invisible on the current campaign page.
          ...(validCampaignId ? { campaignId: validCampaignId } : {}),
        },
      });

      const row = {
        id: account.id,
        platform: account.platform,
        username: account.username,
      };
      if (existing) updated.push(row);
      else created.push(row);

      // Fire-and-forget feed sync. force=true so we backfill every
      // post the user has on the platform, not just recent ones.
      after(async () => {
        try {
          await postForMeProvider.syncPosts(account, { force: true });
        } catch (err) {
          console.error(
            `[sync-from-pfm] feed sync failed for ${account.id}:`,
            err instanceof Error ? err.message : String(err),
          );
        }
      });
    }

    return NextResponse.json({
      created,
      updated,
      total: created.length + updated.length,
      pfmCount: pfmAccounts.length,
    });
  } catch (err: unknown) {
    const detail =
      axios.isAxiosError(err) && err.response?.data
        ? typeof err.response.data === "string"
          ? err.response.data
          : JSON.stringify(err.response.data)
        : err instanceof Error
          ? err.message
          : "Unknown error";
    console.error("[sync-from-pfm] failed:", detail);
    return NextResponse.json(
      { error: `Failed to reconcile PFM accounts: ${detail}` },
      { status: 500 },
    );
  }
}
