/**
 * TIKTOK_DIRECT — TikTok Content Posting API via our own TikTok app.
 * Thin wrapper around lib/posting/tiktok + lib/sync/tiktok-sync so the rest
 * of the app talks to a single PostingProvider interface.
 *
 * Used by admins + reviewers during App Review. Non-admins route to
 * POST_FOR_ME until TikTok approval lands.
 */
import crypto from "crypto";
import type { ConnectedAccount, Platform } from "@prisma/client";
import { decrypt } from "@/lib/encrypt";
import { storeOAuthNonce, storePkceVerifier } from "@/lib/oauth-state";
import { publishToTikTok } from "@/lib/posting/tiktok";
import type { TikTokPrivacyLevel } from "@/lib/posting/tiktok";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const SCOPES =
  "user.info.basic,user.info.profile,user.info.stats,video.list,video.publish,video.upload";

export const tiktokDirectProvider: PostingProvider = {
  name: "TIKTOK_DIRECT",

  supportsPlatform(platform: Platform): boolean {
    return platform === "TIKTOK";
  },

  async buildAuthRedirectUrl({ userId, platform, campaignId }): Promise<string> {
    if (platform !== "TIKTOK") {
      throw new Error("TIKTOK_DIRECT only supports TIKTOK");
    }
    const clientKey = process.env.TIKTOK_CLIENT_KEY;
    const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
    if (!clientKey) throw new Error("TIKTOK_CLIENT_KEY is missing");
    if (!nextAuthUrl) throw new Error("NEXTAUTH_URL is missing");

    const nonce = crypto.randomUUID();
    await storeOAuthNonce(userId, nonce);
    const state = campaignId ? `${nonce}:${campaignId}` : nonce;

    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    await storePkceVerifier(userId, nonce, codeVerifier);

    const baseUrl = nextAuthUrl.replace(/\/+$/, "");
    const params = new URLSearchParams({
      client_key: clientKey,
      scope: SCOPES,
      response_type: "code",
      redirect_uri: `${baseUrl}/api/oauth/tiktok/callback`,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      disable_auto_auth: "1",
    });
    return `${TIKTOK_AUTH_URL}?${params.toString()}`;
  },

  async publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult> {
    if (account.platform !== "TIKTOK") {
      throw new Error("TIKTOK_DIRECT can only publish to TIKTOK");
    }
    if (!options.tiktok) {
      throw new Error("TIKTOK_DIRECT.publish requires options.tiktok");
    }
    const token = decrypt(account.accessToken);
    return publishToTikTok(token, options.videoUrl, options.caption, {
      privacyLevel: options.tiktok.privacyLevel as TikTokPrivacyLevel,
      allowComment: options.tiktok.allowComment,
      allowDuet: options.tiktok.allowDuet,
      allowStitch: options.tiktok.allowStitch,
      isBrandOrganic: options.tiktok.isBrandOrganic,
      isBrandedContent: options.tiktok.isBrandedContent,
    });
  },

  async syncPosts(
    account: ConnectedAccount,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    if (account.platform !== "TIKTOK") {
      throw new Error("TIKTOK_DIRECT can only sync TIKTOK");
    }
    const token = decrypt(account.accessToken);
    return syncTikTokPosts(account.id, token, {
      viewFreezeDays: options.viewFreezeDays,
      ...(options.orgRefreshAt ? { orgRefreshAt: options.orgRefreshAt } : {}),
      force: options.force,
    });
  },
};
