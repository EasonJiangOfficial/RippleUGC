/**
 * META_DIRECT — Instagram via our own Meta app (Instagram API with
 * Instagram Login). Thin wrapper around the existing lib/posting/instagram +
 * lib/sync/instagram-sync modules so the rest of the app can go through the
 * unified PostingProvider interface.
 *
 * Used by admins + reviewers during App Review (so the screencast shows our
 * own integration end-to-end). Non-admins are routed to POST_FOR_ME until
 * Meta approval lands.
 */
import crypto from "crypto";
import type { ConnectedAccount, Platform } from "@prisma/client";
import { decrypt } from "@/lib/encrypt";
import { storeOAuthNonce } from "@/lib/oauth-state";
import { publishToInstagram } from "@/lib/posting/instagram";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

const IG_AUTH_URL = "https://www.instagram.com/oauth/authorize";
const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
].join(",");

export const metaDirectProvider: PostingProvider = {
  name: "META_DIRECT",

  supportsPlatform(platform: Platform): boolean {
    return platform === "INSTAGRAM";
  },

  async buildAuthRedirectUrl({ userId, platform, campaignId }): Promise<string> {
    if (platform !== "INSTAGRAM") {
      throw new Error("META_DIRECT only supports INSTAGRAM");
    }
    const appId = process.env.INSTAGRAM_APP_ID?.trim();
    const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
    if (!appId || !/^\d{10,20}$/.test(appId)) {
      throw new Error("INSTAGRAM_APP_ID is missing or malformed");
    }
    if (!nextAuthUrl) throw new Error("NEXTAUTH_URL is missing");

    const nonce = crypto.randomUUID();
    await storeOAuthNonce(userId, nonce);
    const state = campaignId ? `${nonce}:${campaignId}` : nonce;
    const baseUrl = nextAuthUrl.replace(/\/+$/, "");
    const redirectUri = `${baseUrl}/api/oauth/instagram/callback`;

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES,
      state,
      force_reauth: "true",
    });
    return `${IG_AUTH_URL}?${params.toString()}`;
  },

  async publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult> {
    if (account.platform !== "INSTAGRAM") {
      throw new Error("META_DIRECT can only publish to INSTAGRAM");
    }
    const token = decrypt(account.accessToken);
    return publishToInstagram(
      account.platformUserId,
      token,
      options.videoUrl,
      options.caption,
    );
  },

  async syncPosts(
    account: ConnectedAccount,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    if (account.platform !== "INSTAGRAM") {
      throw new Error("META_DIRECT can only sync INSTAGRAM");
    }
    const token = decrypt(account.accessToken);
    return syncInstagramPosts(account.id, account.platformUserId, token, {
      viewFreezeDays: options.viewFreezeDays,
      force: options.force,
    });
  },
};
