/**
 * YOUTUBE_DIRECT — YouTube Data API v3 via our own Google OAuth client.
 * Thin wrapper around lib/posting/youtube + lib/sync/youtube-sync so the
 * rest of the app talks to a single PostingProvider interface.
 *
 * Used by reviewers (adminRole === "REVIEWER") during App Review — they
 * publish + sync directly through the YouTube Data API so the review
 * screencast demonstrates our own integration. USER + ADMIN route to
 * POST_FOR_ME instead, so the project's 10k-units/day YouTube quota isn't
 * burned by the whole user base.
 *
 * The Google OAuth start route (`/api/oauth/youtube`) owns its own auth
 * URL building (nonce + Google consent screen), so `buildAuthRedirectUrl`
 * just points the user back at that route — mirroring how the connect UX
 * calls one `/api/oauth/<platform>` endpoint per platform.
 */
import type { ConnectedAccount, Platform } from "@prisma/client";
import { decrypt } from "@/lib/encrypt";
import { publishToYouTube } from "@/lib/posting/youtube";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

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
    const token = decrypt(account.accessToken);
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
    const token = decrypt(account.accessToken);
    // The YouTube channel id is stored as platformUserId on the connected
    // account (set in the OAuth callback upsert).
    return syncYouTubePosts(
      account.id,
      account.platformUserId,
      token,
      options.viewFreezeDays,
    );
  },
};
