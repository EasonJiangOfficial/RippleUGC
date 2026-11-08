/**
 * YOUTUBE_DIRECT — YouTube Data API v3 via our own Google OAuth client.
 * Thin wrapper around lib/posting/youtube + lib/sync/youtube-sync so the
 * rest of the app talks to a single PostingProvider interface.
 *
 * Used by reviewers (adminRole === "REVIEWER"), and by every creator who
 * connects or reconnects YouTube while YOUTUBE_DIRECT_ROLLOUT is on
 * (lib/providers/youtube-rollout.ts): uploads then count against Ripple's own
 * "Video Uploads per day" bucket instead of Post for Me's shared one.
 *
 * Google access tokens live ONE HOUR. Every caller (the worker, the retry
 * engine the 00:05 Pacific quota replay goes through, the syncs) reaches the
 * API through here, so the refresh happens here, once, for all of them.
 *
 * The Google OAuth start route (`/api/oauth/youtube`) owns its own auth
 * URL building (nonce + Google consent screen), so `buildAuthRedirectUrl`
 * just points the user back at that route — mirroring how the connect UX
 * calls one `/api/oauth/<platform>` endpoint per platform.
 */
import type { ConnectedAccount, Platform } from "@prisma/client";
import { decrypt } from "@/lib/encrypt";
import { prisma } from "@/lib/prisma";
import { publishToYouTube } from "@/lib/posting/youtube";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

/** Refresh this far ahead of expiry so a token cannot lapse mid-request. */
const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

/**
 * The account with a usable access token. Refreshes (and re-reads the row)
 * when the stored one is expired or about to be; otherwise returns the input.
 * A failed refresh throws, and the publish path reports it as a reconnect.
 */
async function withFreshToken(account: ConnectedAccount): Promise<ConnectedAccount> {
  const expiresAt = account.tokenExpiresAt ? new Date(account.tokenExpiresAt) : null;
  if (!expiresAt || expiresAt.getTime() - Date.now() > TOKEN_REFRESH_SKEW_MS) {
    return account;
  }
  const { refreshAccountToken } = await import("@/lib/token-refresh");
  await refreshAccountToken(account);
  const fresh = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
  return fresh ?? account;
}

export const youtubeDirectProvider: PostingProvider = {
  name: "YOUTUBE_DIRECT",

  supportsPlatform(platform: Platform): boolean {
    return platform === "YOUTUBE";
  },

  async buildAuthRedirectUrl({ platform, campaignId, returnUrl }): Promise<string> {
    if (platform !== "YOUTUBE") {
      throw new Error("YOUTUBE_DIRECT only supports YOUTUBE");
    }
    const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
    if (!nextAuthUrl) throw new Error("NEXTAUTH_URL is missing");
    const baseUrl = nextAuthUrl.replace(/\/+$/, "");

    // The Google OAuth start route handles nonce generation + the Google
    // consent screen redirect itself. campaignId is forwarded so the new
    // channel binds to the right campaign; returnUrl is implied by the
    // presence of campaignId (callback redirects to /campaigns/<id> or
    // /accounts).
    const url = new URL(`${baseUrl}/api/oauth/youtube`);
    if (campaignId) url.searchParams.set("campaignId", campaignId);
    void returnUrl; // destination derived from campaignId in the callback
    return url.toString();
  },

  async publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult> {
    if (account.platform !== "YOUTUBE") {
      throw new Error("YOUTUBE_DIRECT can only publish to YOUTUBE");
    }
    if (!options.youtube) {
      throw new Error("YOUTUBE_DIRECT.publish requires options.youtube");
    }
    const fresh = await withFreshToken(account);
    const token = decrypt(fresh.accessToken);
    return publishToYouTube(
      token,
      options.videoUrl,
      options.youtube.title,
      options.caption,
      {
        privacyStatus: options.youtube.privacyStatus,
        categoryId: options.youtube.categoryId,
        selfDeclaredMadeForKids: options.youtube.madeForKids,
      },
    );
  },

  async syncPosts(
    account: ConnectedAccount,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    if (account.platform !== "YOUTUBE") {
      throw new Error("YOUTUBE_DIRECT can only sync YOUTUBE");
    }
    const fresh = await withFreshToken(account);
    const token = decrypt(fresh.accessToken);
    // The YouTube channel id is stored as platformUserId on the connected
    // account (set in the OAuth callback upsert).
    return syncYouTubePosts(
      account.id,
      account.platformUserId,
      token,
      options.viewFreezeDays,
      ...(options.orgRefreshAt ? [options.orgRefreshAt] as const : []),
    );
  },
};
