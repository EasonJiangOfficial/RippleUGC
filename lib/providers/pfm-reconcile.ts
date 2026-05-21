/**
 * Shared Post for Me account reconciliation.
 *
 * Pulls EVERY PFM social account for a user (by external_id = userId) and
 * upserts a ConnectedAccount row for each, keyed by the platform's user_id.
 *
 * This is the single source of truth for PFM account binding. Both the
 * sync-from-pfm route and the OAuth callback call it — previously the
 * callback used `findRecentSocialAccount`, which picked "the newest"
 * account by sorting `spc_*` ids lexicographically. That assumption is
 * false (PFM ids are random), so connecting a 2nd account could bind the
 * WRONG one — hijacking an existing account's campaign + username. Pulling
 * ALL accounts and upserting by user_id removes the guess entirely.
 *
 * Guarantees:
 *  - Keyed by `userId_platform_platformUserId` — each PFM account maps to
 *    exactly one row; re-running is idempotent.
 *  - Adopt-only campaignId: a campaign is attached only to a NEW row or an
 *    ORPHANED existing row (campaignId == null) — never moves an account
 *    already on a campaign.
 *  - One-per-platform-per-campaign: if the target campaign already has an
 *    active account on that platform, the new account stays orphaned.
 *  - Never overwrites a TikTok `username` (PFM ships TikTok's display_name,
 *    not the @handle; users override it manually).
 */
import { after } from "next/server";
import axios from "axios";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { matchQueue } from "@/lib/queue";
import { postForMeProvider } from "@/lib/providers/post-for-me";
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
  youtube: "YOUTUBE",
};

export interface ReconciledRow {
  id: string;
  platform: Platform;
  username: string;
}

export interface ReconcileResult {
  created: ReconciledRow[];
  updated: ReconciledRow[];
  pfmCount: number;
}

/**
 * Reconcile all of a user's PFM accounts into ConnectedAccount rows.
 *
 * @param userId           our user id (PFM external_id)
 * @param attachCampaignId a campaign id (already verified to belong to the
 *                         user) to attach new/orphaned accounts to, or null
 *                         for passive reconciliation that never writes
 *                         campaignId.
 *
 * Must be called from within a request handler — it uses next/server
 * `after()` to schedule the post-response feed sync + match job.
 */
export async function reconcilePfmAccounts(args: {
  userId: string;
  attachCampaignId: string | null;
}): Promise<ReconcileResult> {
  const { userId, attachCampaignId } = args;

  const apiKey = process.env.POST_FOR_ME_API_KEY;
  if (!apiKey) {
    throw new Error("POST_FOR_ME_API_KEY is not configured");
  }
  const base = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";

  // Pull ALL connected PFM accounts for this user. PFM filters server-side
  // by external_id; default page size (50) is ample per creator.
  const res = await axios.get<{ data?: PfmSocialAccount[] }>(
    `${base}/v1/social-accounts`,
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
  const created: ReconciledRow[] = [];
  const updated: ReconciledRow[] = [];

  for (const sa of pfmAccounts) {
    const platform = PLATFORM_SLUG_TO_ENUM[sa.platform];
    if (!platform) continue; // skip unsupported platforms

    // user_id (the platform's IG/TikTok user id) is our platformUserId so
    // the row stays meaningful; sa.id (the PFM handle) → providerAccountId.
    const platformUserId = sa.user_id ?? sa.id;
    const placeholderToken = encrypt(`pfm:${sa.id}`);

    const existing = await prisma.connectedAccount.findUnique({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
    });

    // One IG + one TikTok per campaign. If the target campaign already has
    // an active account on this platform, don't write campaignId — the new
    // account stays orphaned for the user to assign via the dropdown.
    let canAttach = attachCampaignId !== null;
    if (canAttach && attachCampaignId) {
      const conflict = await prisma.connectedAccount.findFirst({
        where: {
          campaignId: attachCampaignId,
          platform,
          disconnectedAt: null,
          ...(existing?.id ? { NOT: { id: existing.id } } : {}),
        },
        select: { id: true },
      });
      if (conflict) canAttach = false;
    }

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
      create: {
        userId,
        platform,
        platformUserId,
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: sa.username ?? sa.id.slice(0, 16),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        refreshToken: null,
        // tokenExpiresAt stays null for PFM — PFM refreshes the underlying
        // token itself; storing PFM's expiry would falsely read "expired".
        tokenExpiresAt: null,
        ...(canAttach && attachCampaignId
          ? { campaignId: attachCampaignId }
          : {}),
      },
      update: {
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        // Never overwrite a TikTok username — PFM ships display_name, not
        // the @handle, and the user may have overridden it. IG is fine.
        ...(platform === "TIKTOK"
          ? {}
          : { username: sa.username ?? sa.id.slice(0, 16) }),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        tokenExpiresAt: null,
        disconnectedAt: null,
        // Adopt-only: attach campaignId on update ONLY when the existing
        // row is orphaned. Never move an account already on a campaign.
        ...(canAttach && attachCampaignId && existing?.campaignId == null
          ? { campaignId: attachCampaignId }
          : {}),
      },
    });

    const row: ReconciledRow = {
      id: account.id,
      platform: account.platform,
      username: account.username,
    };
    if (existing) updated.push(row);
    else created.push(row);

    // Fire-and-forget feed sync (force=true backfills the whole feed).
    after(async () => {
      try {
        await postForMeProvider.syncPosts(account, { force: true });
      } catch (err) {
        console.error(
          `[pfm-reconcile] feed sync failed for ${account.id}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  }

  // One match job for the user after all syncs are scheduled — groups the
  // same video posted to IG + TikTok into one UnifiedVideo.
  if (created.length + updated.length > 0) {
    after(async () => {
      try {
        await matchQueue.add(
          "match-after-oauth",
          { userId },
          { jobId: `match-pfm-${userId}-${Date.now()}` },
        );
      } catch (err) {
        console.error(
          "[pfm-reconcile] match enqueue failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  }

  return { created, updated, pfmCount: pfmAccounts.length };
}
