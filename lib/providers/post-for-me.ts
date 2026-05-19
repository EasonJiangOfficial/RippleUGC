/**
 * POST_FOR_ME — third-party publishing API at postforme.dev.
 *
 * Used by non-admin users while our own Meta + TikTok app reviews are
 * pending. Post for Me holds approved IG/TikTok credentials of its own, so
 * users connect their accounts through Post for Me's hosted OAuth and we
 * publish + sync via Post for Me's REST API.
 *
 * Env vars required:
 *   POST_FOR_ME_API_KEY     — Bearer key from postforme.dev dashboard
 *   POST_FOR_ME_API_BASE    — default https://api.postforme.dev
 *
 * Docs:
 *   https://www.postforme.dev/developers
 *   https://www.postforme.dev/resources/getting-post-analytics
 *   https://www.postforme.dev/resources/scheduling-and-managing-the-post-lifecycle
 */
import axios from "axios";
import type { ConnectedAccount, Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";

const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BASE = "https://api.postforme.dev";

function getApiBase(): string {
  return process.env.POST_FOR_ME_API_BASE ?? DEFAULT_BASE;
}

function getApiKey(): string {
  const k = process.env.POST_FOR_ME_API_KEY;
  if (!k) {
    throw new Error(
      "POST_FOR_ME_API_KEY is missing — set it in env to enable the Post for Me provider",
    );
  }
  return k;
}

function pfmHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getApiKey()}`,
    "Content-Type": "application/json",
  };
}

function platformSlug(platform: Platform): "instagram" | "tiktok" {
  if (platform === "INSTAGRAM") return "instagram";
  if (platform === "TIKTOK") return "tiktok";
  throw new Error(`POST_FOR_ME does not support platform ${platform}`);
}

interface PfmSocialAccount {
  id: string;
  platform: string;
  username?: string | null;
  display_name?: string | null;
  profile_picture_url?: string | null;
  external_id?: string | null;
  status?: string | null;
  access_token_expires_at?: string | null;
}

interface PfmAuthUrlResponse {
  url: string;
}

interface PfmFeedItem {
  id?: string;
  platform_post_id?: string;
  caption?: string | null;
  media_url?: string | null;
  thumbnail_url?: string | null;
  media_type?: string | null;
  posted_at?: string | null;
  metrics?: {
    like_count?: number;
    comment_count?: number;
    view_count?: number;
    share_count?: number;
    save_count?: number;
    saved_count?: number;
  } | null;
}

interface PfmFeedResponse {
  data?: PfmFeedItem[];
  items?: PfmFeedItem[];
  next_cursor?: string | null;
}

export const postForMeProvider: PostingProvider = {
  name: "POST_FOR_ME",

  supportsPlatform(platform: Platform): boolean {
    return platform === "INSTAGRAM" || platform === "TIKTOK";
  },

  async buildAuthRedirectUrl({
    userId,
    platform,
    campaignId,
    returnUrl,
  }): Promise<string> {
    const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
    if (!nextAuthUrl) throw new Error("NEXTAUTH_URL is missing");
    const baseUrl = nextAuthUrl.replace(/\/+$/, "");

    // Our callback brokers between Post for Me's redirect and the
    // /accounts (or /campaigns/[id]) page the UI expects. Pass
    // platform + userId + campaignId + returnUrl as query so the
    // callback can resolve the right account row.
    const callbackUrl = new URL(`${baseUrl}/api/oauth/post-for-me/callback`);
    callbackUrl.searchParams.set("platform", platform);
    callbackUrl.searchParams.set("uid", userId);
    if (campaignId) callbackUrl.searchParams.set("campaignId", campaignId);
    if (returnUrl) callbackUrl.searchParams.set("returnUrl", returnUrl);

    const body = {
      platform: platformSlug(platform),
      external_id: userId,
      // permissions=feeds enables sync of native posts (not just ones
      // published through Post for Me). Without it, GET feeds is empty.
      permissions: ["posts", "feeds"],
      redirect_url_override: callbackUrl.toString(),
    };

    const res = await axios.post<PfmAuthUrlResponse>(
      `${getApiBase()}/v1/social-accounts/auth-url`,
      body,
      { headers: pfmHeaders(), timeout: REQUEST_TIMEOUT_MS },
    );
    if (!res.data?.url) {
      throw new Error("POST_FOR_ME returned no auth URL");
    }
    return res.data.url;
  },

  async publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult> {
    const providerAccountId = account.providerAccountId;
    if (!providerAccountId) {
      throw new Error(
        `ConnectedAccount ${account.id} has no providerAccountId — reconnect via Post for Me`,
      );
    }
    const platform = platformSlug(account.platform);

    // platform_configurations key differs per platform. IG uses
    // `placement: "reels"`. TikTok uses TikTok's CSG field names (mapped
    // from our internal naming below).
    const platform_configurations: Record<string, unknown> = {};
    if (platform === "instagram") {
      platform_configurations.instagram = {
        caption: options.caption,
        placement: "reels",
        share_to_feed: true,
      };
    } else if (platform === "tiktok") {
      if (!options.tiktok) {
        throw new Error("TikTok publish requires options.tiktok");
      }
      platform_configurations.tiktok = {
        caption: options.caption,
        privacy_status: options.tiktok.privacyLevel,
        allow_comment: options.tiktok.allowComment,
        allow_duet: options.tiktok.allowDuet,
        allow_stitch: options.tiktok.allowStitch,
        disclose_branded_content: options.tiktok.isBrandedContent,
        disclose_your_brand: options.tiktok.isBrandOrganic,
      };
    }

    const body = {
      caption: options.caption,
      social_accounts: [providerAccountId],
      media: [{ url: options.videoUrl }],
      external_id: `account-${account.id}-${Date.now()}`,
      platform_configurations,
    };

    const res = await axios.post<{
      id: string;
      status?: string;
      platform_post_id?: string;
    }>(`${getApiBase()}/v1/social-posts`, body, {
      headers: pfmHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
    });

    const postId = res.data?.id;
    if (!postId) {
      throw new Error(
        `POST_FOR_ME publish returned no post ID: ${JSON.stringify(res.data)}`,
      );
    }

    // Poll for completion + native platform post id. Post for Me transitions
    // draft → scheduled → processing → processed. We need the
    // platform_post_id for /v1/social-post-results so the rest of the app
    // can keep using IG media IDs / TikTok video IDs as the canonical ref.
    const platformPostId = await pollPostForMePublish(postId);
    return { platformPostId };
  },

  async syncPosts(
    account: ConnectedAccount,
    _options: SyncOptions = {},
  ): Promise<SyncResult> {
    const providerAccountId = account.providerAccountId;
    if (!providerAccountId) {
      console.warn(
        `[POST_FOR_ME sync] account ${account.id} has no providerAccountId — skipping`,
      );
      return { synced: 0, errors: 0 };
    }

    const feed = await fetchSocialAccountFeed(providerAccountId);
    let synced = 0;
    let errors = 0;

    for (const item of feed) {
      try {
        const platformPostId = item.platform_post_id ?? item.id;
        if (!platformPostId) {
          errors++;
          continue;
        }
        const postedAt = item.posted_at ? new Date(item.posted_at) : new Date();
        const m = item.metrics ?? {};
        // Post for Me names the saved metric inconsistently across IG/TT
        // in their docs — accept both `save_count` and `saved_count`.
        const savedCount =
          typeof m.save_count === "number"
            ? m.save_count
            : typeof m.saved_count === "number"
              ? m.saved_count
              : 0;

        await prisma.platformPost.upsert({
          where: {
            connectedAccountId_platformPostId: {
              connectedAccountId: account.id,
              platformPostId,
            },
          },
          create: {
            connectedAccountId: account.id,
            platformPostId,
            platform: account.platform,
            caption: item.caption ?? null,
            mediaUrl: item.thumbnail_url ?? item.media_url ?? null,
            mediaType: item.media_type ?? null,
            viewCount: m.view_count ?? 0,
            likeCount: m.like_count ?? 0,
            commentCount: m.comment_count ?? 0,
            shareCount: m.share_count ?? 0,
            savedCount,
            postedAt,
          },
          update: {
            caption: item.caption ?? null,
            mediaUrl: item.thumbnail_url ?? item.media_url ?? null,
            viewCount: m.view_count ?? 0,
            likeCount: m.like_count ?? 0,
            commentCount: m.comment_count ?? 0,
            shareCount: m.share_count ?? 0,
            savedCount,
            viewsFrozen: false,
          },
        });
        synced++;
      } catch (err) {
        console.error(
          `[POST_FOR_ME sync] error on item ${item.id ?? "?"}:`,
          err instanceof Error ? err.message : err,
        );
        errors++;
      }
    }

    console.log(
      `[POST_FOR_ME sync] account=${account.id} synced=${synced} errors=${errors}`,
    );
    return { synced, errors };
  },
};

/**
 * Look up the most-recently-connected Post for Me social account for a
 * given external_id (our user ID) + platform. Used by the OAuth callback
 * to resolve which `sa_*` to bind to the ConnectedAccount row, since the
 * redirect URL itself doesn't carry an auth code.
 */
export async function findRecentSocialAccount(
  userId: string,
  platform: Platform,
): Promise<PfmSocialAccount | null> {
  const slug = platformSlug(platform);
  const res = await axios.get<{ data?: PfmSocialAccount[] }>(
    `${getApiBase()}/v1/social-accounts`,
    {
      headers: pfmHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
      params: {
        external_id: userId,
        platform: slug,
      },
    },
  );
  const items = res.data?.data ?? [];
  // Most recent connection first. Post for Me's API doesn't promise sort
  // order — sort defensively by id (cuid-ish prefixed strings sort by
  // creation when same prefix).
  items.sort((a, b) => (b.id ?? "").localeCompare(a.id ?? ""));
  return items.find((a) => a.status !== "disconnected") ?? items[0] ?? null;
}

export async function disconnectSocialAccount(
  providerAccountId: string,
): Promise<void> {
  await axios.post(
    `${getApiBase()}/v1/social-accounts/${encodeURIComponent(providerAccountId)}/disconnect`,
    {},
    { headers: pfmHeaders(), timeout: REQUEST_TIMEOUT_MS },
  );
}

async function pollPostForMePublish(socialPostId: string): Promise<string> {
  const POLL_INTERVAL_MS = 5_000;
  const POLL_MAX_ATTEMPTS = 60; // 5 minutes max

  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);

    const resultsRes = await axios.get<{
      data?: Array<{
        social_post_id?: string;
        status?: string;
        platform_post_id?: string | null;
        error?: string | null;
      }>;
    }>(`${getApiBase()}/v1/social-post-results`, {
      headers: pfmHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
      params: { social_post_id: socialPostId },
    });

    const result = (resultsRes.data?.data ?? []).find(
      (r) => r.social_post_id === socialPostId,
    );

    if (result?.platform_post_id && result.status === "processed") {
      return result.platform_post_id;
    }

    if (result?.status === "failed" || result?.error) {
      throw new Error(
        `POST_FOR_ME publish failed: ${result.error ?? result.status}`,
      );
    }
  }
  throw new Error(`POST_FOR_ME publish ${socialPostId} did not complete within timeout`);
}

async function fetchSocialAccountFeed(
  providerAccountId: string,
): Promise<PfmFeedItem[]> {
  // The feeds endpoint paginates; pull up to a few pages to cover backfill.
  const items: PfmFeedItem[] = [];
  let cursor: string | null = null;
  const MAX_PAGES = 6;

  for (let page = 0; page < MAX_PAGES; page++) {
    const params: Record<string, string> = { expand: "metrics", limit: "50" };
    if (cursor) params.cursor = cursor;
    const res = await axios.get<PfmFeedResponse>(
      `${getApiBase()}/v1/social-account-feeds/${encodeURIComponent(providerAccountId)}`,
      {
        headers: pfmHeaders(),
        timeout: REQUEST_TIMEOUT_MS,
        params,
      },
    );
    const pageItems = res.data?.data ?? res.data?.items ?? [];
    items.push(...pageItems);
    cursor = res.data?.next_cursor ?? null;
    if (!cursor) break;
  }

  return items;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
