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
import { matchQueue } from "@/lib/queue";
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

  // Two modes:
  //   - Passive reconciliation (no attach query param): just sync rows;
  //     never write campaignId. Used on campaign-page mount so we don't
  //     re-attach accounts the user has explicitly unlinked.
  //   - Explicit attach (?attach=true&campaignId=...): the user clicked
  //     Connect from a specific campaign — write campaignId for both
  //     newly-created and existing rows. Used by the OAuth completion
  //     handler only.
  const { searchParams } = new URL(req.url);
  const campaignIdParam = searchParams.get("campaignId") || null;
  const attachExplicit = searchParams.get("attach") === "true";

  // Validate the campaign actually belongs to this user before we assign
  // rows to it — defense against URL-tampering trying to attach an
  // account to someone else's campaign.
  let validCampaignId: string | null = null;
  if (campaignIdParam) {
    const camp = await prisma.campaign.findFirst({
      where: { id: campaignIdParam, userId: userId! },
      select: { id: true },
    });
    if (camp) validCampaignId = camp.id;
  }
  // Only allow campaignId writes when the caller explicitly opted in.
  const writeCampaignId = attachExplicit && validCampaignId !== null;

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
      // tokenExpiresAt stays null for POST_FOR_ME — PFM transparently
      // refreshes the underlying platform token (TikTok's 24h access
      // token gets refreshed without user action). If we stored their
      // `access_token_expires_at`, freshly-connected accounts would
      // show "expired" within hours. See codex audit + commit message.
      const tokenExpiresAt: Date | null = null;

      const existing = await prisma.connectedAccount.findUnique({
        where: {
          userId_platform_platformUserId: {
            userId: userId!,
            platform,
            platformUserId,
          },
        },
      });

      // One IG and one TikTok per campaign max. If the campaign the user
      // is attaching to already has an active account on this platform,
      // don't write campaignId — the new account lands orphaned and the
      // user assigns it elsewhere via the /accounts dropdown. This keeps
      // existing campaign assignments untouched and prevents the
      // "campaign has two Instagrams" state we just hit.
      let canAttachToCampaign = writeCampaignId;
      if (canAttachToCampaign && validCampaignId) {
        const conflictingId = existing?.id; // ignore self when re-running
        const conflict = await prisma.connectedAccount.findFirst({
          where: {
            campaignId: validCampaignId,
            platform,
            disconnectedAt: null,
            ...(conflictingId ? { NOT: { id: conflictingId } } : {}),
          },
          select: { id: true, username: true },
        });
        if (conflict) {
          console.warn(
            `[sync-from-pfm] campaign ${validCampaignId} already has ${platform} @${conflict.username}; ${sa.username ?? sa.id} stays orphaned`,
          );
          canAttachToCampaign = false;
        }
      }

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
          // Attach only on explicit user intent (attach=true) AND only
          // if the target campaign doesn't already have an active
          // account on this platform (one-per-campaign-per-platform).
          ...(canAttachToCampaign ? { campaignId: validCampaignId } : {}),
        },
        update: {
          provider: "POST_FOR_ME",
          providerAccountId: sa.id,
          // Don't overwrite the username on TikTok: PFM returns TikTok's
          // display_name in this field (no `user.info.profile` scope), so
          // anything the user manually overrode (PATCH /api/accounts/[id]
          // with { username }) would get clobbered on every reconnect.
          // IG is fine — PFM returns the real @handle there.
          ...(platform === "TIKTOK"
            ? {}
            : { username: sa.username ?? sa.id.slice(0, 16) }),
          profilePictureUrl: sa.profile_photo_url ?? null,
          accessToken: placeholderToken,
          tokenExpiresAt,
          disconnectedAt: null,
          // Adopt-only: attach campaignId on update ONLY when (a) the
          // caller passed attach=true, (b) the existing row is orphaned
          // (campaignId == null), AND (c) the target campaign doesn't
          // already have an account of this platform. Skipping any of
          // these leaves the row's campaignId untouched.
          ...(canAttachToCampaign && existing?.campaignId == null
            ? { campaignId: validCampaignId }
            : {}),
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

    // After all account syncs are scheduled, enqueue ONE match job for
    // this user. The worker runs generateHashes + matchByHash +
    // linkFromScheduledPosts on the user's PlatformPost rows; hashes are
    // cached on PlatformPostHash so reruns only process new posts.
    // Without this, the same video posted to IG and TikTok counts twice.
    if (created.length + updated.length > 0) {
      after(async () => {
        try {
          await matchQueue.add(
            "match-after-oauth",
            { userId: userId! },
            { jobId: `match-pfm-${userId}-${Date.now()}` },
          );
        } catch (err) {
          console.error(
            "[sync-from-pfm] match enqueue failed:",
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
