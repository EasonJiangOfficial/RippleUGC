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
 *
 * Spec notes (matched against OpenAPI 2026-05-19):
 *   - TikTok `privacy_status` only accepts "public" | "private" — TikTok's
 *     native four-value privacy enum (PUBLIC_TO_EVERYONE / SELF_ONLY / etc.)
 *     is reduced here. We map SELF_ONLY → private, everything else → public.
 *   - Status polling is on /v1/social-post-results with `post_id` (NOT
 *     `social_post_id`); result rows expose `success` (bool) and
 *     `platform_data.id` rather than a `status` enum + `platform_post_id`.
 *   - Feed items have platform-specific `metrics` shapes — IG uses
 *     `likes/comments/views/shares/saved`, TikTok consumer API uses
 *     `like_count/comment_count/share_count/view_count` (no saved exposed),
 *     Facebook uses FacebookPostMetricsDto (`video_views/media_views/
 *     reactions_total/comments/shares` — no saved exposed).
 *   - Pagination: `meta.cursor` + `meta.has_more`, not `next_cursor`.
 *   - `SocialAccountDto` exposes `profile_photo_url` (not _picture_) and
 *     `user_id` (the platform's user ID — distinct from the PFM `sa_*`).
 *   - `redirect_url_override` is ignored when PFM uses its own approved
 *     IG/TikTok credentials (Quickstart). In that mode the user lands on
 *     PFM's hosted success page; our /accounts page picks up the new
 *     account on next refresh via the `external_id` lookup. Set up a
 *     webhook on `social.account.created` for instant binding.
 */
import axios, { isAxiosError } from "axios";
import { Prisma, type ConnectedAccount, type Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { meterPostForMePublish } from "@/lib/capacity/instrument";
import { loadCampaignPaySnapshot, type CampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { getSiteSettings } from "@/lib/site-settings";
import { differenceInDays } from "date-fns";
import { highestTierReached } from "@/lib/milestones/select";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";
import {
  cutoffDateFor,
  DEFAULT_CUTOFF_DAYS,
  shouldStopAtPost,
  type IncrementalSyncOptions,
} from "@/lib/scrape/incremental-sync";
import type {
  MediaCover,
  PostingProvider,
  PublishOptions,
  PublishResult,
  SyncOptions,
  SyncResult,
} from "./types";
import { assertRealPublishAllowed } from "@/lib/publish-kill-switch";
import {
  assertApiRailForProviderAccountIds,
  type RailEvidenceAccount,
} from "@/lib/connected-account/rails";
import { pfmRequest } from "./pfm-request";
import { PfmFeedRetryDeferred } from "./pfm-feed-retry";
import { assertSyncNotCancelled, syncPreparation } from "./sync-cancellation";
import {
  mirrorThumbnails,
  platformPostThumbnailFields,
  isDurableThumbnailUrl,
  type ThumbnailMirrorResult,
} from "@/lib/inspiration/thumbnail-mirror";
import {
  isRetryablePfmError,
  isPfm429,
  parseRetryAfterMs,
} from "./pfm-backoff";
import { PfmPublishPendingError } from "./pfm-errors";
import { extractTikTokHandle } from "@/lib/platform-display";
import { applyObservedHandle } from "@/lib/connected-account/observed-handle";
import {
  legacyFacebookPlatformPostId,
  normalizeFacebookPlatformPostId,
} from "./normalize-facebook-post-id";
import {
  PHANTOM_MERGE_RACE_LOST,
  PHANTOM_MERGE_PHANTOM_CHANGED,
  causalIdRefusesPair,
  PHANTOM_MERGE_WINDOW_MS,
  inheritedPaySnapshot,
  phantomMergeSkipReason,
  phantomPayoutDollars,
  vettedPhantomMergeRefusal,
} from "./phantom-duplicate";
import {
  buildBatchPublishBody,
  buildPfmMediaItem,
  demuxBatchResults,
  type BatchPublishTarget,
  type DemuxedBatchResult,
  type PfmSocialPostResult as PfmBatchResult,
} from "./pfm-batch";
import {
  pfmConnectPlatformSlug,
  pfmPlatformSlug,
} from "./pfm-tiktok-business";
import { resolvePfmInstagramConnectionType } from "./pfm-instagram-connection";

const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BASE = "https://api.postforme.dev";

function getApiBase(): string {
  return process.env.POST_FOR_ME_API_BASE ?? DEFAULT_BASE;
}

function getApiKey(): string {
  const k = process.env.POST_FOR_ME_API_KEY;
  if (!k) {
    throw new Error(
      "POST_FOR_ME_API_KEY is missing. Set it in env to enable the Post for Me provider",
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

/**
 * The outbound platform slug for one account.
 *
 * Verified against PFM OpenAPI CreateSocialAccountDto.platform enum
 * (api.postforme.dev/docs, fetched 2026-06-09 for facebook, re-fetched
 * 2026-09-01 for tiktok_business).
 *
 * ⚠️ TikTok is TWO slugs, picked PER ACCOUNT from the stored
 * `providerPlatformSlug` — never globally. See lib/providers/pfm-tiktok-business.ts
 * for why flipping it globally would break every connected account at once.
 */
function platformSlug(
  platform: Platform,
  storedSlug?: string | null,
): "instagram" | "tiktok" | "tiktok_business" | "youtube" | "facebook" {
  return pfmPlatformSlug(platform, storedSlug);
}

/**
 * Map our internal 4-value TikTok privacy to PFM's 2-value enum. TikTok
 * native distinguishes PUBLIC_TO_EVERYONE / MUTUAL_FOLLOW_FRIENDS /
 * FOLLOWER_OF_CREATOR / SELF_ONLY; PFM only exposes "public" | "private".
 * Friends + followers are lost in translation — they collapse to public.
 */
function mapTikTokPrivacy(
  privacyLevel: NonNullable<PublishOptions["tiktok"]>["privacyLevel"],
): "public" | "private" {
  return privacyLevel === "SELF_ONLY" ? "private" : "public";
}

// ─── PFM response shapes (per OpenAPI spec) ──────────────────────────────────

interface PfmSocialAccount {
  id: string; // sa_* / spc_*
  platform: string;
  username?: string | null;
  user_id?: string | null; // platform's user ID (IG/TT)
  profile_photo_url?: string | null;
  external_id?: string | null;
  status?: "connected" | "disconnected";
  access_token_expires_at?: string | null;
}

interface PfmAuthUrlResponse {
  url: string;
  platform: string;
}

interface PfmInstagramMetrics {
  likes?: number;
  comments?: number;
  views?: number;
  reach?: number;
  saved?: number;
  shares?: number;
}

interface PfmTikTokMetrics {
  like_count?: number;
  comment_count?: number;
  share_count?: number;
  view_count?: number;
}

interface PfmTikTokBusinessMetrics {
  likes?: number;
  comments?: number;
  shares?: number;
  favorites?: number;
  video_views?: number;
}

/**
 * YouTube feed metrics — verified against PFM OpenAPI YouTubePostMetricsDto
 * (fetched from https://api.postforme.dev/docs, 2026-05-20). Required keys:
 * views/likes/comments/dislikes. `shares` is present; there is no "saved".
 */
interface PfmYouTubeMetrics {
  views?: number;
  likes?: number;
  comments?: number;
  dislikes?: number;
  shares?: number;
}

/**
 * Facebook feed metrics — verified against PFM OpenAPI FacebookPostMetricsDto
 * (fetched from https://api.postforme.dev/docs, 2026-06-09). The DTO is much
 * larger (reach/retention/demographics); we only consume the four counters
 * that map onto PlatformPost. `video_views` = 3s+ video views; `media_views`
 * is the photo-or-video view counter used as a fallback. Likes are FB
 * "reactions" — `reactions_total` preferred, `reactions_like` as fallback.
 * There is no "saved" metric (same as TikTok/YouTube).
 */
interface PfmFacebookMetrics {
  video_views?: number;
  media_views?: number;
  reactions_total?: number;
  reactions_like?: number;
  comments?: number;
  shares?: number;
}

interface PfmMediaItem {
  url?: string;
  thumbnail_url?: string;
}

/**
 * The thumbnail url PFM's feed exposes for one item.
 *
 * Extracted from the sync loop so the SAME derivation can run in a pre-pass
 * (to batch-mirror every thumbnail with bounded concurrency) and inside the
 * loop, with no risk of the two drifting apart.
 *
 * YouTube: PFM feed items rarely carry a usable `thumbnail_url`, and
 * `media[0].url` is the VIDEO FILE — an <img> can't render it, so the generic
 * `thumbnail_url ?? url` fallback stored a URL that showed up as a broken
 * image (or null when `media` was empty). YouTube thumbnails are
 * deterministic from the video id and never expire, so default to the
 * canonical i.ytimg.com URL whenever the feed has no real thumbnail (the same
 * strategy lib/platform-posts/thumbnail-heal.ts uses).
 */
function pfmFeedThumbnailUrl(
  platform: string,
  mediaPrimary: PfmMediaItem | null,
  platformPostId: string,
): string | null {
  if (platform === "YOUTUBE") {
    return (
      mediaPrimary?.thumbnail_url?.trim() ||
      `https://i.ytimg.com/vi/${encodeURIComponent(platformPostId)}/hqdefault.jpg`
    );
  }
  return mediaPrimary?.thumbnail_url ?? mediaPrimary?.url ?? null;
}

/**
 * Canonicalize one feed item's platform post id. Pure — shared by the
 * thumbnail pre-pass and the sync loop so both agree on the row key.
 * Returns null for an item with no id (the loop counts those as errors).
 */
function pfmCanonicalPostId(
  item: PfmFeedItem,
  platform: string,
  platformUserId: string | null,
): string | null {
  const raw = item.platform_post_id;
  if (!raw) return null;
  return platform === "FACEBOOK"
    ? normalizeFacebookPlatformPostId(raw, platformUserId)
    : raw;
}

interface PfmFeedItem {
  platform: string;
  platform_post_id: string;
  social_post_id?: string | null;
  external_post_id?: string | null;
  posted_at?: string | null;
  caption?: string | null;
  media?: PfmMediaItem[] | null;
  // Canonical "URL to the post on the platform" — REQUIRED (non-nullable) on
  // PFM's PlatformPostDto (verified against api.postforme.dev/docs,
  // 2026-06-11). Typed optional here anyway: never trust external data.
  // Stored as PlatformPost.permalinkUrl so IG click-throughs work (B3 — the
  // numeric Graph media id can't be reconstructed into a URL client-side).
  platform_url?: string | null;
  metrics?:
    | PfmInstagramMetrics
    | PfmTikTokMetrics
    | PfmTikTokBusinessMetrics
    | PfmYouTubeMetrics
    | PfmFacebookMetrics
    | null;
}

interface PfmFeedResponse {
  data?: PfmFeedItem[];
  meta?: {
    cursor?: string | null;
    has_more?: boolean;
    limit?: number;
  };
}

interface PreparedPfmSync {
  version: 1;
  observedAt: string;
  feed: PfmFeedItem[];
  seenPostIds: string[];
  paySnapshot: Partial<CampaignPaySnapshot>;
  viewFreezeDays: number;
  thumbnails: Array<[string, ThumbnailMirrorResult]>;
}

const MAX_PREPARED_SYNC_BYTES = 2 * 1024 * 1024;
function readPreparedSync(serialized: string): PreparedPfmSync {
  if (Buffer.byteLength(serialized) > MAX_PREPARED_SYNC_BYTES) throw new Error("Prepared feed exceeds retry payload bound");
  const value = JSON.parse(serialized) as PreparedPfmSync;
  if (value.version !== 1 || !Number.isFinite(Date.parse(value.observedAt)) || !Array.isArray(value.feed) || value.feed.length > 2000 || !Array.isArray(value.seenPostIds)) throw new Error("Invalid prepared retry feed");
  for (const key of ["paymentPerVideoSnapshot", "cpmRateSnapshot"] as const) {
    const amount = value.paySnapshot[key];
    if (amount != null) value.paySnapshot[key] = new Prisma.Decimal(String(amount));
  }
  for (const key of ["viewBonusesSnapshot", "cpmTiersSnapshot"] as const) {
    if (value.paySnapshot[key] === null) value.paySnapshot[key] = Prisma.JsonNull;
  }
  return value;
}

function preparedPublicUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password ||
      !["instagram.com", "tiktok.com", "facebook.com", "youtube.com", "youtu.be", "fb.watch"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) return null;
    const videoId = url.searchParams.get("v");
    url.search = ""; url.hash = "";
    if (videoId && /^[a-zA-Z0-9_-]+$/.test(videoId)) url.searchParams.set("v", videoId);
    return url.toString();
  } catch { return null; }
}

interface PfmSocialPostResult {
  id: string;
  social_account_id?: string;
  post_id?: string;
  success?: boolean;
  error?: unknown;
  platform_data?: { id?: string; url?: string } | null;
  /**
   * PFM nests the PLATFORM's real error here — e.g. TikTok's
   * `{ code: "reached_active_user_cap" }`. The top-level `error` is just a
   * generic "Failed to post to TikTok", so we dig this out to surface the
   * actual cause (see {@link pfmFailureDetail}).
   */
  details?: {
    error?: {
      message?: string;
      response?: {
        data?: { error?: { code?: string; message?: string } };
      };
    };
  } | null;
}

/**
 * Human-readable failure reason for a PFM result, enriched with the PLATFORM's
 * own error code when present. PFM's top-level `error` is an opaque "Failed to
 * post to <platform>"; the real cause (e.g. TikTok `reached_active_user_cap`,
 * `privacy_level_option_mismatch`, a content rejection) lives in `details`.
 * Surfacing it makes publish failures diagnosable from the activity log instead
 * of every TikTok/IG failure reading the same generic string.
 */
export function pfmFailureDetail(result: PfmSocialPostResult): string {
  const base =
    typeof result.error === "string"
      ? result.error
      : JSON.stringify(result.error ?? "unknown");
  const platformErr = result.details?.error?.response?.data?.error;
  const code = platformErr?.code ?? platformErr?.message;
  if (code && !base.includes(code)) return `${base} (${code})`;
  const detailMsg = result.details?.error?.message;
  if (detailMsg && !base.includes(detailMsg)) return `${base} (${detailMsg})`;
  return base;
}

// ─── TikTok active-user-cap classifier + creator-facing cap copy ───────────
// MOVED to lib/posts/failure-summary.ts (2026-09-01) and re-exported here so
// every existing importer (worker/index.ts, lib/posting/batch-publish.ts,
// lib/posts/retry-publish.ts and their tests) is unchanged.
//
// WHY IT MOVED: these three are creator-facing COPY, and the post-detail
// Activity Log is a CLIENT component. Importing them from this module would
// pull axios + the whole PFM client into the browser bundle. failure-summary.ts
// is pure and dependency-free for exactly that reason (same rationale as
// lib/providers/pfm-errors.ts). Their docblocks moved with them — do not
// re-add a second copy of this copy here; one wrong duplicate of the cap
// message is precisely the drift this repo already paid for once.
export {
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
} from "@/lib/posts/failure-summary";

interface PfmSocialPostResponse {
  id: string;
  status?: "draft" | "scheduled" | "processing" | "processed";
}

export type PostForMePublishStatus =
  | { status: "pending" }
  | { status: "published"; platformPostId: string }
  | { status: "failed"; error: string };

// PfmPublishPendingError now lives in ./pfm-errors (dependency-free) so the
// publish classifier (lib/posts/publish-error.ts) can import it without pulling
// in this whole provider module. Re-exported here (the imported binding above)
// for existing importers (worker, retry-publish).
export { PfmPublishPendingError };

function buildExternalId(
  account: ConnectedAccount,
  options: PublishOptions,
): string {
  return options.idempotencyKey
    ? `post-target-${options.idempotencyKey}`
    : `account-${account.id}`;
}

export const postForMeProvider: PostingProvider = {
  name: "POST_FOR_ME",

  supportsPlatform(platform: Platform): boolean {
    return (
      platform === "INSTAGRAM" ||
      platform === "TIKTOK" ||
      platform === "YOUTUBE" ||
      platform === "FACEBOOK"
    );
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

    // Build the URL PFM will redirect back to once the user finishes
    // platform OAuth. Note: PFM ignores `redirect_url_override` when
    // running on their own (Quickstart) credentials — in that mode the
    // user lands on PFM's hosted success page and the binding happens
    // via webhook (or a manual /accounts refresh that re-runs the
    // external_id lookup below).
    const callbackUrl = new URL(`${baseUrl}/api/oauth/post-for-me/callback`);
    callbackUrl.searchParams.set("platform", platform);
    callbackUrl.searchParams.set("uid", userId);
    if (campaignId) callbackUrl.searchParams.set("campaignId", campaignId);
    if (returnUrl) callbackUrl.searchParams.set("returnUrl", returnUrl);

    const body: Record<string, unknown> = {
      // A NEW connect always starts on the current rail — for TikTok that is
      // `tiktok_business`, which PFM requires be named at auth-url time
      // ("You must specify the tiktok_business platform enum when generating
      // the auth URL"). Existing accounts are untouched: they publish under
      // the slug stored on their own row, resolved in `publish` below.
      platform: pfmConnectPlatformSlug(platform),
      external_id: userId,
      // permissions=feeds enables sync of native posts (not just ones
      // published through Post for Me). Without it, GET feeds is empty.
      permissions: ["posts", "feeds"],
    };
    // platform_data.instagram.connection_type is the ONLY required field
    // across every platform's provider-data object (InstagramProviderData
    // in PFM's OpenAPI spec — verified api.postforme.dev/docs, 2026-07-24).
    // Left unset, PFM does not pin a connection method and users get
    // bounced between Meta's "Login with Instagram" and "Login with
    // Facebook" flows mid-OAuth. TikTok/YouTube/Facebook provider-data
    // objects expose only an optional `permission_overrides` — there is no
    // required field to pin for them, so no platform_data is sent.
    if (platform === "INSTAGRAM") {
      body.platform_data = {
        instagram: { connection_type: resolvePfmInstagramConnectionType() },
      };
    }
    // redirect_url_override is intentionally NOT sent by default: PFM
    // Quickstart projects reject it outright with HTTP 400 ("Redirect URL
    // Override is not allowed for Quickstart Projects"). On Quickstart the
    // user always lands on the dashboard's static Project Redirect URL
    // (→ /api/oauth/post-for-me/callback), and that callback recovers the
    // platform + campaign from the `pfm_return` cookie set at OAuth-start
    // (see lib/oauth-pfm-return.ts). The env flag is left only for a
    // future non-Quickstart project where the override IS permitted.
    if (process.env.POST_FOR_ME_USE_REDIRECT_OVERRIDE === "true") {
      body.redirect_url_override = callbackUrl.toString();
    }

    try {
      const res = await axios.post<PfmAuthUrlResponse>(
        `${getApiBase()}/v1/social-accounts/auth-url`,
        body,
        { headers: pfmHeaders(), timeout: REQUEST_TIMEOUT_MS },
      );
      if (!res.data?.url) {
        throw new Error("POST_FOR_ME returned no auth URL");
      }
      return res.data.url;
    } catch (err: unknown) {
      // Surface PFM's actual error body so 400s aren't opaque. They
      // usually return `{ message, errors }` or similar.
      if (isAxiosError(err)) {
        const status = err.response?.status;
        const data = err.response?.data;
        const detail =
          typeof data === "string" ? data : JSON.stringify(data ?? {});
        console.error(`[POST_FOR_ME auth-url] HTTP ${status}: ${detail}`, {
          sentBody: body,
        });
        throw new Error(`POST_FOR_ME auth-url ${status}: ${detail}`);
      }
      throw err;
    }
  },

  async publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult> {
    const providerAccountId = account.providerAccountId;
    if (!providerAccountId) {
      throw new Error(
        `ConnectedAccount ${account.id} has no providerAccountId. Reconnect via Post for Me`,
      );
    }
    // PER ACCOUNT, never global: a row connected under `tiktok` keeps
    // publishing as `tiktok`; only a row reconnected onto TikTok Business
    // carries `tiktok_business`.
    const platform = platformSlug(account.platform, account.providerPlatformSlug);

    const platform_configurations: Record<string, unknown> = {};
    if (platform === "instagram") {
      // Trial Reels: `trial_reel_type` ("manual" | "performance") on
      // InstagramConfigurationDto — verified against the PFM OpenAPI spec
      // (https://api.postforme.dev/docs/json, 2026-06-09). Passing the field
      // at all = "create as a trial reel"; omitted = normal reel. A trial
      // reel is by definition withheld from the follower feed until it
      // graduates, so `share_to_feed` is OMITTED when a trial type is set
      // (PFM/IG drive the trial flow from trial_reel_type alone) and kept
      // `true` otherwise — the pre-Trial-Reels behavior, unchanged.
      // Placement guard: trial reels are a Reels-only IG feature. Every IG
      // post here IS a reel (placement hard-coded), but the explicit check
      // keeps a future stories/timeline placement from ever sending the
      // invalid combo — it would silently drop the trial flag instead.
      const placement = "reels" as const;
      const trialReelType =
        placement === "reels" ? options.instagram?.trialReelType : undefined;
      platform_configurations.instagram = {
        caption: options.caption,
        placement,
        ...(trialReelType
          ? { trial_reel_type: trialReelType }
          : { share_to_feed: true }),
      };
    } else if (platform === "tiktok" || platform === "tiktok_business") {
      if (!options.tiktok) {
        throw new Error("TikTok publish requires options.tiktok");
      }
      // Keyed by the account's OWN slug. PFM's PostConfigurationsDto carries a
      // `tiktok` key and a separate `tiktok_business` key; sending the wrong
      // one for the account's connection type silently drops the config.
      platform_configurations[platform] = {
        caption: options.caption,
        // PFM only accepts "public" | "private" — see mapTikTokPrivacy
        // for why FRIENDS / FOLLOWERS collapse to public.
        privacy_status: mapTikTokPrivacy(options.tiktok.privacyLevel),
        allow_comment: options.tiktok.allowComment,
        allow_duet: options.tiktok.allowDuet,
        allow_stitch: options.tiktok.allowStitch,
        disclose_branded_content: options.tiktok.isBrandedContent,
        disclose_your_brand: options.tiktok.isBrandOrganic,
      };
    } else if (platform === "youtube") {
      if (!options.youtube) {
        throw new Error("YouTube publish requires options.youtube");
      }
      // Field names verified against PFM OpenAPI YoutubeConfigurationDto
      // (https://api.postforme.dev/docs, re-verified 2026-08-31): title,
      // privacy_status ("public" | "private" | "unlisted"), made_for_kids
      // (boolean). The video description rides on the top-level `caption`.
      //
      // ⚠️ CORRECTED 2026-08-31: this comment used to claim "PFM has NO
      // category_id field". That was true on 2026-05-20 and is FALSE now —
      // the live DTO carries category_id, description, tags,
      // default_language, localizations, embeddable, license,
      // public_stats_viewable, publish_at and recording_date. We still send
      // only the three fields below; wiring `categoryId` through to PFM is
      // real work with its own decisions, not a comment fix, so it stays on
      // the direct path only until someone picks it up deliberately.
      platform_configurations.youtube = {
        title: options.youtube.title,
        privacy_status: options.youtube.privacyStatus,
        made_for_kids: options.youtube.madeForKids,
      };
    } else if (platform === "facebook") {
      // Field names verified against PFM OpenAPI FacebookConfigurationDto
      // (https://api.postforme.dev/docs, 2026-06-09): caption + placement
      // ("reels" | "stories" | "timeline"). Ripple publishes vertical video
      // → always Reels, mirroring the Instagram branch. Page selection is
      // implied by the connected `sa_*` account — no per-post settings
      // (like Instagram, unlike TikTok/YouTube).
      platform_configurations.facebook = {
        caption: options.caption,
        placement: "reels",
      };
    }

    const body = {
      caption:
        platform === "youtube" && options.caption.trim().length === 0
          ? " "
          : options.caption,
      social_accounts: [providerAccountId],
      media: [buildPfmMediaItem(options.videoUrl, options.cover)],
      external_id: buildExternalId(account, options),
      platform_configurations,
    };

    // Create is NON-IDEMPOTENT: re-POSTing the same body makes a SECOND live
    // post (external_id is not a server-side dedupe key). So we retry ONLY on a
    // 429 — that means PFM rejected the request outright (rate limit), so no
    // post was created and waiting Retry-After then retrying is safe. A
    // 5xx/timeout is AMBIGUOUS (PFM may have created it then failed to respond):
    // we deliberately do NOT auto-retry those here; the target fails and the
    // manual-retry path adopts any orphaned post via findExistingPfmPostByExternalId.
    const res = await pfmRequest(
      () =>
        axios.post<PfmSocialPostResponse>(
          `${getApiBase()}/v1/social-posts`,
          body,
          { headers: pfmHeaders(), timeout: REQUEST_TIMEOUT_MS },
        ),
      { shouldRetry: isPfm429 },
    );

    const postId = res.data?.id;
    if (!postId) {
      throw new Error(
        `POST_FOR_ME publish returned no post ID: ${JSON.stringify(res.data)}`,
      );
    }
    // Capacity metering — one publish accepted by PFM. Fire-and-forget.
    meterPostForMePublish();
    await options.onProviderPostCreated?.(postId);

    const platformPostId = await pollPostForMePublish(postId);
    return { platformPostId, providerPostId: postId };
  },

  async syncPosts(
    account: ConnectedAccount,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    assertSyncNotCancelled(options.signal);
    const prepare = <T>(read: () => Promise<T>) => syncPreparation(read, options.signal);
    const cached = options.recovery?.prepared ? readPreparedSync(options.recovery.prepared) : undefined;
    const providerAccountId = account.providerAccountId;
    if (!providerAccountId) {
      console.warn(
        `[POST_FOR_ME sync] account ${account.id} has no providerAccountId — skipping`,
      );
      return { synced: 0, errors: 0, skipped: true };
    }

    // Incremental-sync optimization (skipped when `force: true` — the
    // webhook + reconcile paths use `force` to mean "ignore optimizations
    // and drain the whole feed", and we honor that explicitly here).
    //
    // When enabled, the PFM walker skips UPSERTING posts that are BOTH
    // > 30d old AND already in our DB. Because PFM doesn't promise a
    // newest-first feed order (see the feed-walker comment), we do NOT
    // stop pagination on the cutoff — we keep draining pages so a
    // late-arriving recent upload can't be missed, but we save the
    // upsert + write quota for already-synced old rows.
    let incrementalSync: IncrementalSyncOptions | undefined;
    if (!options.force && !cached && !options.postedSince) {
      const knownRows = await prepare(() => prisma.platformPost.findMany({
        where: { connectedAccountId: account.id },
        select: { platformPostId: true },
      }));
      const knownPlatformPostIds = new Set(
        knownRows.map((r) => r.platformPostId),
      );
      incrementalSync = { knownPlatformPostIds };
    }

    const feedDrain = cached
      ? {
          items: cached.feed,
          seenPostIds: new Set(cached.seenPostIds),
          refreshedPostIds: new Set<string>(),
          complete: false,
        }
      : await prepare(() => fetchSocialAccountFeed(
      providerAccountId,
      account.platform,
      account.platformUserId,
      incrementalSync,
      options.signal,
    ));
    const { seenPostIds } = feedDrain;
    let feed = feedDrain.items;
    const cutoff = options.postedSince;
    if (cutoff && feed.length > 0) {
      // PFM's timestamp is optional. Resolve it from this account's stored
      // post when necessary, and reject undated or historical rows before
      // thumbnails, Facebook ID repair, or phantom reconciliation can run.
      const storedPosts = await prepare(() => prisma.platformPost.findMany({
        where: { connectedAccountId: account.id },
        select: { platformPostId: true, postedAt: true },
      }));
      const datesById = new Map(storedPosts.map((p) => [p.platformPostId, p.postedAt]));
      feed = feed.filter((item) => {
        const id = pfmCanonicalPostId(item, account.platform, account.platformUserId);
        if (!id) return false;
        const legacyId = account.platform === "FACEBOOK"
          ? legacyFacebookPlatformPostId(id, account.platformUserId)
          : null;
        const storedDate = datesById.get(id) ?? (legacyId ? datesById.get(legacyId) : undefined);
        if (storedDate && storedDate < cutoff) return false;
        const providerTime = Date.parse(item.posted_at ?? "");
        const postedTime = Number.isFinite(providerTime) ? providerTime : storedDate?.getTime();
        return postedTime !== undefined && postedTime >= cutoff.getTime();
      });
    }
    const observedAt = cached ? new Date(cached.observedAt) : new Date();
    let synced = 0;
    let errors = 0;

    // Load the campaign pay snapshot ONCE per account (cross-feature P0-1).
    // The direct IG/TikTok syncs snapshot the campaign pay rate onto each
    // PlatformPost at CREATE time so a later rate change can't retroactively
    // rewrite historical earnings. PFM syncPosts previously skipped this
    // entirely — every PFM-synced post had a null snapshot and silently
    // recomputed at the campaign's CURRENT rate. Write the four *Snapshot
    // fields on CREATE only (never on update), matching the IG behavior.
    // campaignViewFreezeDays is a ride-along (stack 2), not a snapshot
    // column — destructured off so the spread writes only real Prisma
    // columns, then fed to resolveViewFreezeDays below.
    const { campaignViewFreezeDays, ...paySnapshot } =
      (cached ? cached.paySnapshot : await prepare(() => loadCampaignPaySnapshot(account.id))) ?? {};
    // Effective counting window (stack 2): campaign override → the caller's
    // site value → the shared DEFAULT_VIEW_FREEZE_DAYS, which
    // resolveViewFreezeDays already terminates at (do NOT add a local `??`
    // fallback here — PR #1503). `?? null` guards mocked/legacy snapshot
    // shapes.
    //
    // This used to be discarded outright, on the claim that "PFM ingest has
    // no view-freeze pass of its own". It doesn't get to opt out: PFM
    // carries 100% of production PlatformPost rows, so discarding the window
    // meant the owner-ruled counting window — and all 38 per-campaign
    // overrides — bound nothing at all, and views kept counting toward pay
    // forever. Owner ruling 2026-08-24: "for postforme view freeze apply it".
    //
    // A caller that supplies NO site value gets it read here rather than
    // silently landing on the 14-day default — see the same block in
    // lib/sync/instagram-sync.ts for the five entry points that supply
    // nothing. `getSiteSettings` is cached 30s, not a per-sync query.
    const viewFreezeDays = cached?.viewFreezeDays ?? resolveViewFreezeDays(
      campaignViewFreezeDays ?? null,
      options.viewFreezeDays ?? (await prepare(() => getSiteSettings())).viewFreezeDays,
    );

    // ── Ripple-published de-duplication ──────────────────────────────────
    //
    // A video published THROUGH Ripple via Post-for-Me mints a "phantom"
    // PlatformPost at publish time (trackPublishedPost) keyed on whatever
    // `platform_data.id` handed back, because PFM does NOT reliably return
    // the native platform post id until the post surfaces in THIS feed.
    // Without reconciliation the feed would then create a SECOND row keyed on
    // the native id → two rows for one video → double-counted views/earnings
    // and a duplicate card.
    //
    // WHAT A PHANTOM ACTUALLY LOOKS LIKE (measured on production 2026-08-24)
    // ─────────────────────────────────────────────────────────────────────
    // This used to identify a phantom as `platformPostId startsWith
    // "v_pub_url"`. That literal covers ONE of the three shapes publish
    // confirmation really stores, and the two it missed are the whole reason
    // 583 duplicate pairs exist:
    //
    //   v_pub_url~…  PFM url-upload publish handle       104 TikTok rows
    //   v_pub_file~… PFM file-upload publish handle      211 TikTok rows  ← missed
    //   1052343770488747  a BARE Facebook Reel id        602 FB rows      ← missed
    //
    // The Facebook one is the instructive case: it IS a genuine Facebook id,
    // so no string test can spot it. The feed returns the Page-post composite
    // `<pageId>_<postId>`, whose postId is a DIFFERENT number in a DIFFERENT
    // id space — normalizeFacebookPlatformPostId cannot bridge them because
    // there is nothing to bridge. Every one of those rows sat at 0 views
    // forever while its duplicate twin, created 15–80s later by this very
    // sync, held the real counts.
    //
    // So stop pattern-matching the id and ask the feed instead: a phantom is
    // a row WE minted at publish time (`scheduledPostTargetId` set), that no
    // provider read has ever landed on (`viewsSyncedAt` null), holding an id
    // THIS DRAIN NEVER SAW. That last clause is what makes widening safe —
    // a row whose id the feed does know is joinable by definition and is
    // never a promotion candidate, so promotion can never steal the identity
    // of a healthy row that merely happens to share a caption.
    //
    // So before creating a feed row we try to PROMOTE a matching phantom:
    // reuse its row (keeping its scheduledPostTargetId + publish-time pay
    // snapshot) and correct its platformPostId to the native one. Match is
    // precision-biased — same account + identical (normalized, non-empty)
    // caption + nearest publish time within PHANTOM_MERGE_WINDOW_MS — so a
    // Ripple post is recognised as already-posted and never duplicated, while
    // two genuinely different videos are never merged. The deterministic
    // linker then groups the promoted rows by their shared ScheduledPost.
    //
    // ⚠️ 300 SECONDS, the SHARED window — not the 24 hours this path used
    // until now. Promotion deletes no row, so #1554 left it alone, but it is
    // not harmless: it RENAMES the phantom onto the feed item's native id and
    // hands that video the phantom's `scheduledPostTargetId` and publish-time
    // pay snapshot. Fold the wrong pair and one video is paid on another's
    // snapshot while the real Ripple post loses its link and is re-created
    // bare on a later sync. Measured on production 2026-08-25 over the 608
    // un-promoted Ripple phantoms that have a same-account same-caption twin:
    // 304 have their NEAREST twin within 300s (the genuine split-pair shape —
    // one publish, two rows seconds apart), and 268 more sit between 300s and
    // 24h, 250 of those over an HOUR apart. A real split pair is never an hour
    // apart; those are two different posts sharing a caption, which is
    // ordinary UGC behaviour. The 24h window put 47% of its own in-window
    // candidates at risk.
    const ripplePhantoms = (
      await prepare(() => prisma.platformPost.findMany({
        where: {
          connectedAccountId: account.id,
          scheduledPostTargetId: { not: null },
          viewsSyncedAt: null,
          ...(cutoff ? { postedAt: { gte: cutoff } } : {}),
        },
        select: {
          id: true,
          caption: true,
          postedAt: true,
          platformPostId: true,
          scheduledPostTargetId: true,
          paymentPerVideoSnapshot: true,
          basePayMinViewsSnapshot: true,
          manualEarningsOverride: true,
          // The rest of the PUBLISH-TIME pay basis. The merge below hands it
          // to the twin, whose own snapshot was stamped later, at the
          // campaign's feed-create-time rate (`inheritedPaySnapshot`).
          viewBonusesSnapshot: true,
          viewBonusModeSnapshot: true,
          cpmRateSnapshot: true,
          cpmViewUnitSnapshot: true,
          cpmCapViewsSnapshot: true,
          cpmTiersSnapshot: true,
          cpmModeSnapshot: true,
          cpmMinViewsSnapshot: true,
          tierEvaluationModeSnapshot: true,
          // Read by the DELETING merge pass below (vettedPhantomMergeRefusal).
          // Selected rather than assumed from the WHERE clause so the guard
          // survives someone widening that clause.
          viewCount: true,
          viewsSyncedAt: true,
          ...(options.recovery ? { viewsFrozen: true } : {}),
          // The CAUSAL id. `PostTarget.providerPostId` is the PFM
          // `social_post_id` recorded when WE published this video; a feed
          // item produced by that publish carries the same id. Both matching
          // passes below use it as a REFUSAL — see `causalIdRefusesPair`.
          scheduledPostTarget: { select: { providerPostId: true } },
        },
      }))
    ).filter((p) => !seenPostIds.has(p.platformPostId));
    const consumedPhantomIds = new Set<string>();
    const normCaption = (c: string | null | undefined): string =>
      (c ?? "").trim().toLowerCase().replace(/\s+/g, " ");

    // ─── Durable thumbnail mirroring ────────────────────────────────────────
    // PFM is the REAL production ingest path for Instagram (most connected
    // accounts route through it, not META_DIRECT), and it was the last big
    // PlatformPost producer still storing the platform's own CDN url. Those
    // urls are SIGNED and expire within hours, so `mediaUrl` rotted into a
    // blank tile on Top Videos / Latest Posts until a viewer's page load
    // happened to trigger heal-on-serve. Mirror the bytes onto our storage
    // here, while the url is still fresh, exactly like instagram-sync /
    // tiktok-sync already do.
    //
    // Two things make a re-sync free rather than a re-download:
    //   1. the batch runs ONCE per feed with bounded concurrency (not N
    //      serial downloads inside the loop), and
    //   2. `alreadyDurableIds` below skips any post whose STORED mediaUrl is
    //      already ours. That check is essential here (unlike the inspiration
    //      producers): the incoming feed url is a fresh ephemeral CDN url on
    //      every single sync, so `mirrorThumbnails`' own
    //      isDurableThumbnailUrl guard can never short-circuit on the INPUT.
    const storedThumbnails = await prepare(() => prisma.platformPost.findMany({
      where: { connectedAccountId: account.id },
      select: { platformPostId: true, mediaUrl: true },
    }));
    const alreadyDurableIds = new Set(
      storedThumbnails
        .filter((p) => isDurableThumbnailUrl(p.mediaUrl))
        .map((p) => p.platformPostId),
    );
    const feedThumbnailIds = feed.map((item) =>
      pfmCanonicalPostId(item, account.platform, account.platformUserId),
    );
    const mirroredFeedThumbnails = cached ? [] : await prepare(() => mirrorThumbnails(
      feed.map((item, i) => {
        const id = feedThumbnailIds[i];
        // Skip (null url ⇒ no network call) when there is no id, or when the
        // stored row is already durable.
        if (!id || alreadyDurableIds.has(id)) return { key: "", url: null };
        const mediaPrimary = Array.isArray(item.media) ? item.media[0] : null;
        return {
          key: `platformpost-pfm-${id}`,
          url: pfmFeedThumbnailUrl(account.platform, mediaPrimary, id),
        };
      }),
    ));
    const mirroredThumbnailById = new Map<string, ThumbnailMirrorResult>(cached?.thumbnails ?? []);
    feedThumbnailIds.forEach((id, i) => {
      // An already-durable row is intentionally ABSENT from the map, so the
      // writes below omit `mediaUrl` entirely and leave the stored durable
      // url untouched rather than overwriting it with a fresh ephemeral one.
      if (!cached && id && !alreadyDurableIds.has(id)) {
        mirroredThumbnailById.set(id, mirroredFeedThumbnails[i]);
      }
    });
    if (options.recovery) {
      for (const [id, thumbnail] of mirroredThumbnailById) {
        // Failed mirror fallbacks can be signed CDN URLs. They are not part of
        // a durable retry payload; omit the write and let the normal healer run.
        if (!thumbnail.durable || !isDurableThumbnailUrl(thumbnail.url) || new URL(thumbnail.url!).search) mirroredThumbnailById.delete(id);
      }
    }
    /** Prisma data fragment for one item — `{}` when the row is already durable. */
    const thumbnailFieldsFor = (
      id: string,
    ): { mediaUrl?: string | null; thumbnailMirroredAt?: Date | null } => {
      const result = mirroredThumbnailById.get(id);
      return result ? platformPostThumbnailFields(result) : {};
    };

    assertSyncNotCancelled(options.signal);
    if (options.recovery && !cached) {
      // Only public post fields + numeric metrics. Never persist provider
      // tokens, original media URLs, request headers, or signed query strings.
      const snapshot = JSON.stringify({ version: 1, observedAt: observedAt.toISOString(),
        feed: feed.map(item => ({ platform: item.platform, platform_post_id: item.platform_post_id,
          social_post_id: item.social_post_id, posted_at: item.posted_at, caption: item.caption,
          platform_url: preparedPublicUrl(item.platform_url),
          metrics: Object.fromEntries(Object.entries(item.metrics ?? {}).filter(([, value]) => typeof value === "number" && Number.isFinite(value))) })),
        seenPostIds: [...seenPostIds], viewFreezeDays,
        paySnapshot: Object.fromEntries(Object.entries(paySnapshot).map(([key, value]) => [key, value === Prisma.JsonNull ? null : value])),
        thumbnails: [...mirroredThumbnailById],
      });
      if (Buffer.byteLength(snapshot) > MAX_PREPARED_SYNC_BYTES) throw new Error("Prepared feed exceeds retry payload bound");
      await options.recovery.savePrepared(snapshot);
      // The first persistence pass consumes the exact allowlisted feed that a
      // recovery will consume, not a richer in-memory provider response.
      feed.splice(0, feed.length, ...readPreparedSync(snapshot).feed);
    }
    await options.beforeMetricsWrite?.();
    // No cancellation after the durable write fence: the persistence phase
    // must finish or remain explicitly incomplete, never be blindly replayed.
    const persistenceClient = prisma;
    const metricTime = () => options.recovery ? observedAt : new Date();
    for (const [itemIndex, item] of feed.entries()) {
      const persistItem = async (prisma: typeof persistenceClient | Prisma.TransactionClient, receipt?: string) => {
        const rawPlatformPostId = item.platform_post_id;
        if (!rawPlatformPostId) {
          if (options.recovery) throw new Error("Prepared feed item has no post id");
          errors++;
          return;
        }
        // Facebook: PFM's feed sometimes passes through Graph API's native
        // composite `<pageId>_<postId>` Page-post id instead of the bare
        // Reel/video id we publish with (see normalize-facebook-post-id.ts).
        // Canonicalize here so every FB row lands on the same shape.
        const platformPostId =
          account.platform === "FACEBOOK"
            ? normalizeFacebookPlatformPostId(
                rawPlatformPostId,
                account.platformUserId,
              )
            : rawPlatformPostId;
        // Self-heal a pre-existing row written in the legacy composite
        // shape (no data migration): if one exists under the composite id
        // for this account, rename it to the canonical id so this sync
        // updates it instead of creating a duplicate row for the same post.
        if (account.platform === "FACEBOOK") {
          const legacyId = legacyFacebookPlatformPostId(
            platformPostId,
            account.platformUserId,
          );
          if (legacyId && legacyId !== platformPostId) {
            try {
              await prisma.platformPost.updateMany({
                where: {
                  connectedAccountId: account.id,
                  platformPostId: legacyId,
                  ...(cutoff ? { postedAt: { gte: cutoff } } : {}),
                },
                data: { platformPostId },
              });
            } catch (err) {
              // P2002 = a canonical-id row already exists (this or another
              // concurrent sync already renamed/created it) — fine, fall
              // through to the upsert below, which updates it.
              if (
                !(
                  err instanceof Prisma.PrismaClientKnownRequestError &&
                  err.code === "P2002"
                )
              ) {
                throw err;
              }
            }
          }
        }
        // Does this account already hold a row for this native id? Read
        // BEFORE the timestamp guard below, because its stored `postedAt` is
        // the fallback that guard uses, and again below to decide whether a
        // phantom can be promoted onto this id.
        const existingNative = await prisma.platformPost.findUnique({
          where: {
            connectedAccountId_platformPostId: {
              connectedAccountId: account.id,
              platformPostId,
            },
          },
          select: { id: true, postedAt: true, ...(options.recovery ? { viewsSyncedAt: true, viewsFrozen: true } : {}) },
        });
        // An intervening normal sync may have finalized the window without a
        // new watermark. An older prepared observation must not unfreeze it.
        if (options.recovery && existingNative?.viewsFrozen) return;
        if (options.recovery && existingNative?.viewsSyncedAt && existingNative.viewsSyncedAt > observedAt) return;
        // `posted_at` is OPTIONAL on PFM's PlatformPostDto, and an item
        // without one has no time to measure a window against. The old
        // `: new Date()` fallback read "unknown" as "posted NOW", which places
        // the row back INSIDE the freeze window: `isFrozen` computes false and
        // the update below UN-FREEZES a post whose views were already final,
        // resuming both view rewrites and pay counting on it. It also stamps
        // that fabricated timestamp onto `postedAt` itself. Measured on
        // production 2026-08-25: 22 non-Ripple rows carry the fabricated
        // timestamp (postedAt within 2s of createdAt) and all 22 read
        // `viewsFrozen=false`.
        //
        // The fix for that skipped the WHOLE item — which threw away good view
        // data on the UPDATE path. An existing row already holds a
        // trustworthy `postedAt`; a later response carrying a fresh view count
        // but omitting the optional timestamp then updated nothing at all, and
        // pay kept running on a stale count. Creators are paid on views, so a
        // discarded reading is a money defect of its own.
        //
        // So: fall back to the STORED timestamp, never to `new Date()`. The
        // CREATE path still refuses — there is no stored value to fall back
        // to, `existingNative` is null, and the item is counted as an error
        // exactly as before, so a provider that starts omitting the field
        // still shows up in the sync result. `postedAt` is only ever WRITTEN
        // on create and on promotion, both of which require `!existingNative`,
        // so the fallback value can never be stamped onto a row.
        const feedPostedAt = item.posted_at ? new Date(item.posted_at) : null;
        const postedAt =
          feedPostedAt && Number.isFinite(feedPostedAt.getTime())
            ? feedPostedAt
            : (existingNative?.postedAt ?? null);
        if (!postedAt) {
          if (options.recovery) throw new Error("Prepared feed item has no trustworthy posting date");
          errors++;
          return;
        }
        if (cutoff && (postedAt < cutoff || (existingNative && existingNative.postedAt < cutoff))) return;
        // Past the counting window the post's views are final: display and
        // pay freeze TOGETHER. Same rule and same comparison the direct
        // syncs use (lib/sync/instagram-sync.ts). `force` does NOT bypass it
        // — the freeze is a pay-counting boundary, not a rate-limit throttle.
        const isFrozen = differenceInDays(metricTime(), postedAt) > viewFreezeDays;
        const metrics = normalizeMetrics(item, account.platform);
        // Thumbnail: resolved by the durable-mirror pre-pass above (see
        // `pfmFeedThumbnailUrl` for the derivation, including the YouTube
        // i.ytimg.com default). `{}` means "this row already holds a durable
        // url" — the writes below then omit mediaUrl and keep it.
        const thumbnailFields = thumbnailFieldsFor(platformPostId);
        // PFM's canonical post URL (PlatformPostDto.platform_url). Trimmed +
        // coalesced so a blank string never overwrites a stored permalink.
        const permalinkUrl = item.platform_url?.trim() || null;
        // PFM only handles video posts. The matching pipeline's
        // generateHashes filters by mediaType IN ("VIDEO","REEL","REELS"),
        // so leaving this null would skip every PFM-synced row from
        // hashing → no UnifiedVideo grouping → double-counted videos.
        // IG + Facebook → REEL (we publish FB Reels); TikTok + YouTube →
        // VIDEO (all values already in the filter).
        const mediaType: string =
          account.platform === "INSTAGRAM" || account.platform === "FACEBOOK"
            ? "REEL"
            : "VIDEO";

        // ── Promote a Ripple phantom instead of creating a duplicate ──
        // If no native-id row exists yet AND this feed item matches a
        // Ripple-published phantom (same account, identical non-empty caption,
        // nearest publish time within the window), REUSE the phantom's row:
        // correct its platformPostId from the PFM ref to the native id and
        // refresh metrics, KEEPING its scheduledPostTargetId + publish-time pay
        // snapshot. This is what makes "syncing recognises Ripple posts and
        // never duplicates them" true — one row per video, grouped
        // deterministically by linkFromScheduledPosts.
        //
        // If a native-id row ALREADY exists, promotion is skipped here (the
        // unique key is taken). Remaining phantoms are merged onto their
        // twins AFTER the loop — see the post-loop pass below — so a split
        // pair heals on the next sync instead of staying stranded forever.
        if (!existingNative) {
          const itemCap = normCaption(item.caption);
          let bestPhantom: (typeof ripplePhantoms)[number] | null = null;
          let bestDiff = Infinity;
          if (itemCap) {
            for (const p of ripplePhantoms) {
              if (consumedPhantomIds.has(p.id)) continue;
              if (normCaption(p.caption) !== itemCap) continue;
              // Proven different publishes — caption equality is a
              // coincidence, not evidence.
              if (
                causalIdRefusesPair(
                  item.social_post_id,
                  p.scheduledPostTarget?.providerPostId,
                )
              ) {
                continue;
              }
              const diff = Math.abs(
                (p.postedAt?.getTime() ?? 0) - postedAt.getTime(),
              );
              if (diff < bestDiff) {
                bestDiff = diff;
                bestPhantom = p;
              }
            }
          }

          if (bestPhantom && bestDiff <= PHANTOM_MERGE_WINDOW_MS) {
            // Mark consumed locally regardless of outcome so this process never
            // tries the same phantom for two different native ids.
            consumedPhantomIds.add(bestPhantom.id);
            if (options.recovery && bestPhantom.viewsFrozen) return;
            try {
              // DB-level 1:1 claim, as a compare-and-swap on the exact id we
              // read. A concurrent sync (the 3 worker services all run this)
              // may have already promoted the row; if it has, the stored id no
              // longer equals what we read, the WHERE matches nothing and
              // updateMany's count tells us we lost the race. This replaces a
              // `startsWith("v_pub_url")` guard that was not just narrow but
              // unsound for the widened candidate set — a bare Facebook Reel
              // id has no prefix to test.
              const claim = await prisma.platformPost.updateMany({
                where: {
                  id: bestPhantom.id,
                  platformPostId: bestPhantom.platformPostId,
                  ...(options.recovery ? { viewsFrozen: false } : {}),
                  ...(options.recovery ? { OR: [{ viewsSyncedAt: null }, { viewsSyncedAt: { lte: observedAt } }] } : {}),
                },
                data: {
                  // publish-time id → native id; future syncs now dedupe
                  // on the native key. scheduledPostTargetId + *Snapshot are
                  // intentionally NOT touched (the phantom carries them).
                  platformPostId,
                  caption: item.caption ?? null,
                  ...thumbnailFields,
                  // The phantom was minted at publish time with NO permalink
                  // (PFM only reveals the native URL via this feed).
                  ...(permalinkUrl ? { permalinkUrl } : {}),
                  mediaType,
                  postedAt,
                  // Metric columns + freshness/un-freeze. ALL-PLATFORM sparse
                  // zero-guard: each counter is written only when > 0, so a
                  // half-empty refresh can't clobber a stored positive with a
                  // zero, and viewsSyncedAt stamps only on a positive-view
                  // write. viewsFrozen un-freezing stays FB-gated to that same
                  // positive-view condition (a legacy of the now-deleted Apify
                  // facebook-metrics-refresh dual writer, kept as a safe no-op
                  // — see buildPfmMetricsUpdate's docstring); non-FB keeps the
                  // unconditional un-freeze.
                  ...buildPfmMetricsUpdate(
                    account.platform,
                    metrics,
                    metricTime(),
                    isFrozen,
                  ),
                },
              });
              if (claim.count > 0) {
                // View-history heartbeat — only when this claim actually
                // wrote a positive view count (buildPfmMetricsUpdate's own
                // zero-guard: a sparse item never touches viewCount, so
                // there is no fresh value to snapshot here; nor does a frozen
                // one, whose stored count is final).
                if (metrics.viewCount > 0 && !isFrozen) {
                  await appendViewSnapshot(bestPhantom.id, {
                    views: metrics.viewCount,
                    likes: metrics.likeCount,
                    comments: metrics.commentCount,
                  }, prisma, receipt ? { id: receipt, observedAt } : undefined);
                }
                synced++;
                return;
              }
              if (options.recovery) {
                const fresh = await prisma.platformPost.findUnique({ where: { id: bestPhantom.id }, select: { viewsFrozen: true, viewsSyncedAt: true } });
                if (fresh?.viewsFrozen || (fresh?.viewsSyncedAt && fresh.viewsSyncedAt > observedAt)) return;
              }
              // count === 0: another process already promoted this phantom to
              // the native id → the native row now exists. Fall through to the
              // upsert, which updates it (no duplicate created).
            } catch (err) {
              // P2002 = the native row already exists (a concurrent sync created
              // or promoted it). Safe to fall through to the upsert. Re-throw
              // anything else so a real failure isn't silently turned into a
              // duplicate row.
              if (
                !(
                  err instanceof Prisma.PrismaClientKnownRequestError &&
                  err.code === "P2002"
                )
              ) {
                throw err;
              }
            }
          }
        }

        const postWrite = {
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
            ...thumbnailFields,
            permalinkUrl,
            mediaType,
            viewCount: metrics.viewCount,
            likeCount: metrics.likeCount,
            commentCount: metrics.commentCount,
            shareCount: metrics.shareCount,
            savedCount: metrics.savedCount,
            postedAt,
            // Freshness watermark — stamped ONLY when a POSITIVE view count
            // actually arrived, matching the update branch's rule exactly.
            //
            // This used to stamp unconditionally, on the claim that "CREATE
            // always ingests provider view data". It does not:
            // `normalizeMetrics` ZERO-FILLS an absent counter, so a feed item
            // carrying no `video_views`/`media_views` (Facebook) or no `views`
            // (IG/YouTube) created a row reading `viewCount = 0` AND
            // `viewsSyncedAt = now` — a fabricated zero wearing a
            // freshly-synced badge. That is the exact shape the no-overwrite
            // guard in `buildPfmMetricsUpdate` below exists to prevent, and it
            // bites hardest on Facebook, whose only remaining metrics source is
            // this feed sync (the Apify job that used to second-source it was
            // deleted in #1381).
            //
            // `viewCount` still lands as 0 — the column is `Int @default(0)`
            // with no null state, so there is nowhere else for it to go. But
            // leaving the watermark NULL is what makes the absence VISIBLE:
            // `viewCount = 0 AND viewsSyncedAt IS NULL` reads as "never had a
            // real reading", distinguishable from a measured zero. Two live
            // consumers were being told a lie by the old stamp — the brand
            // payments roster shows this watermark as "views synced N ago"
            // right before a human approves a payout, and
            // lib/scrape/pfm-preferred.ts treats a stamped row as fresh and
            // skips re-reading it.
            ...(metrics.viewCount > 0 && !isFrozen
              ? { viewsSyncedAt: metricTime() }
              : {}),
            // A row first seen ALREADY past its window is born frozen: its
            // provider view count is written verbatim on create (there is no
            // stored value to protect and the column has no null state), but
            // it is marked final so no later sync rewrites it.
            viewsFrozen: isFrozen,
            // A post FIRST SEEN at high views is history, not a fresh
            // milestone crossing — seed the marker at its current tier (null
            // below 5k) so the congrats cron only emails FUTURE growth.
            // CREATE only: the update branch never touches the marker.
            milestoneEmailedViews: highestTierReached(metrics.viewCount),
            // Pay-rate snapshot — CREATE only (cross-feature P0-1). Spread
            // covers ALL snapshot columns (base pay, bonuses, CPM).
            ...paySnapshot,
          },
          update: {
            caption: item.caption ?? null,
            ...thumbnailFields,
            // Refresh ONLY when present — never null out a stored permalink
            // on a degraded payload. Also the legacy-row backfill path: old
            // rows heal on their next sync pass.
            ...(permalinkUrl ? { permalinkUrl } : {}),
            mediaType,
            // Metric columns + freshness/un-freeze. ALL-PLATFORM sparse
            // zero-guard: a sparse feed item (any platform) omits zero/absent
            // metrics and does NOT stamp viewsSyncedAt, so it can't clobber a
            // stored positive value nor look "freshly synced". viewsFrozen
            // un-freezing stays FB-gated to a positive-view write (a legacy of
            // the now-deleted Apify facebook-metrics-refresh dual writer, kept
            // as a safe no-op — see buildPfmMetricsUpdate's docstring); non-FB
            // never had such a dual writer and keeps the unconditional
            // un-freeze.
            ...buildPfmMetricsUpdate(
              account.platform,
              metrics,
              metricTime(),
              isFrozen,
            ),
          },
        };
        // A missing row may be created by a newer normal refresh after our
        // locking read. CREATE must lose that race rather than upsert over it.
        const savedPost = options.recovery
          ? existingNative
            ? await prisma.platformPost.update({ where: { id: existingNative.id }, data: postWrite.update })
            : await prisma.platformPost.create({ data: postWrite.create })
          : await prisma.platformPost.upsert(postWrite);
        // View-history heartbeat — uses the post-write row's stored counts
        // (create always carries fresh metrics; a sparse update-branch write
        // that skipped viewCount still snapshots the unchanged stored value,
        // which the dedupe rule collapses to at most a ~daily heartbeat).
        await appendViewSnapshot(savedPost.id, {
          views: savedPost.viewCount,
          likes: savedPost.likeCount,
          comments: savedPost.commentCount,
        }, prisma, receipt ? { id: receipt, observedAt } : undefined);
        synced++;
      };
      try {
        if (options.recovery) {
          await options.recovery.runItem(itemIndex,
            pfmCanonicalPostId(item, account.platform, account.platformUserId) ?? "", observedAt, persistItem);
        } else {
          await persistItem(persistenceClient);
        }
      } catch (err) {
        if (options.recovery) throw err;
        console.error(
          `[POST_FOR_ME sync] error on item ${item.platform_post_id ?? "?"}:`,
          err instanceof Error ? err.message : err,
        );
        errors++;
      }
    }

    // ── Merge stranded phantoms onto native-id twins ──────────────────
    // Promotion above only runs when the native id has NO row yet. Once a
    // duplicate exists, every later sync took the upsert branch and left
    // the phantom at 0 views forever. Remaining unconsumed phantoms are
    // those duplicates: the twin (real id) survives, scheduledPostTargetId
    // moves onto it, the phantom is deleted.
    //
    // ⚠️ THIS PATH DELETES A ROW, so it runs the NARROW rule — the same one
    // scripts/reconcile-phantom-duplicate-posts.ts states in PAIR_SQL:
    // `vettedPhantomMergeRefusal` (300s window, 7-day age, phantom at 0
    // views and never read, FACEBOOK/TIKTOK only, twin actually read) plus
    // `phantomMergeSkipReason` (money guard, twin not already linked) plus
    // the twin-claimed-twice refusal below. #1517 used the 24h promotion
    // window here and nominated 572 phantoms for deletion where the vetted
    // rule nominates 270. The promotion path above now shares this same
    // 300s window, so the two halves can no longer disagree about which
    // pairs are one video.
    const remainingPhantoms = ripplePhantoms.filter(
      (p) => !consumedPhantomIds.has(p.id),
    );
    if (remainingPhantoms.length > 0) {
      type MergeCandidate = {
        phantom: (typeof ripplePhantoms)[number];
        twinId: string;
        twinTargetId: string | null;
      };
      const mergeCandidates: MergeCandidate[] = [];
      for (const phantom of remainingPhantoms) {
        if (options.recovery && phantom.viewsFrozen) continue;
        const phantomCap = normCaption(phantom.caption);
        if (!phantomCap) continue;
        let bestId: string | null = null;
        let bestDiff = Infinity;
        for (const item of feed) {
          const canonical = pfmCanonicalPostId(
            item,
            account.platform,
            account.platformUserId,
          );
          if (!canonical) continue;
          if (normCaption(item.caption) !== phantomCap) continue;
          // Proven different publishes — see `causalIdRefusesPair`. This
          // path DELETES a row, so a provable non-match must never reach the
          // caption + window heuristic.
          if (
            causalIdRefusesPair(
              item.social_post_id,
              phantom.scheduledPostTarget?.providerPostId,
            )
          ) {
            continue;
          }
          // An item with NO posted_at has no time to compare. The old
          // `?? new Date()` fallback made "unknown" read as "right now",
          // which can only ever fabricate a match.
          if (!item.posted_at) continue;
          const diff = Math.abs(
            (phantom.postedAt?.getTime() ?? 0) -
              new Date(item.posted_at).getTime(),
          );
          if (diff < bestDiff) {
            bestDiff = diff;
            bestId = canonical;
          }
        }
        if (!bestId || bestDiff > PHANTOM_MERGE_WINDOW_MS) continue;
        consumedPhantomIds.add(phantom.id);
        const twin = await prisma.platformPost.findUnique({
          where: {
            connectedAccountId_platformPostId: {
              connectedAccountId: account.id,
              platformPostId: bestId,
            },
          },
          select: {
            id: true,
            scheduledPostTargetId: true,
            viewCount: true,
            viewsSyncedAt: true,
            ...(options.recovery ? { viewsFrozen: true } : {}),
          },
        });
        if (!twin || twin.id === phantom.id) continue;
        if (options.recovery && (twin.viewsFrozen || (twin.viewsSyncedAt && twin.viewsSyncedAt > observedAt))) continue;
        const refusal = vettedPhantomMergeRefusal({
          timeDeltaMs: bestDiff,
          phantomPostedAt: phantom.postedAt,
          phantomViewCount: phantom.viewCount,
          phantomViewsSyncedAt: phantom.viewsSyncedAt,
          phantomScheduledPostTargetId: phantom.scheduledPostTargetId,
          platform: account.platform,
          twinViewCount: twin.viewCount,
          twinViewsSyncedAt: twin.viewsSyncedAt,
          now: metricTime(),
        });
        if (refusal) continue;
        mergeCandidates.push({
          phantom,
          twinId: twin.id,
          twinTargetId: twin.scheduledPostTargetId,
        });
      }

      const twinClaimCount = new Map<string, number>();
      for (const c of mergeCandidates) {
        twinClaimCount.set(c.twinId, (twinClaimCount.get(c.twinId) ?? 0) + 1);
      }

      for (const c of mergeCandidates) {
        if ((twinClaimCount.get(c.twinId) ?? 0) > 1) continue;
        const pay = {
          stuckPayPerVideo:
            c.phantom.paymentPerVideoSnapshot == null
              ? null
              : Number(c.phantom.paymentPerVideoSnapshot),
          stuckBasePayMinViews: c.phantom.basePayMinViewsSnapshot ?? 0,
          stuckManualOverride:
            c.phantom.manualEarningsOverride == null
              ? null
              : Number(c.phantom.manualEarningsOverride),
          stuckTargetId: c.phantom.scheduledPostTargetId ?? null,
          twinTargetId: c.twinTargetId ?? null,
        };
        const skip = phantomMergeSkipReason(pay);
        if (skip) {
          if (skip === "phantom-is-paying" || skip === "phantom-has-override") {
            console.warn(
              `[POST_FOR_ME sync] account=${account.id} skip phantom merge ` +
                `phantom=${c.phantom.id} twin=${c.twinId} ` +
                `reason=${skip} pays=$${phantomPayoutDollars(pay)}`,
            );
          }
          continue;
        }
        try {
          // Delete first so UNIQUE scheduledPostTargetId is free for the twin.
          const merge = async (tx: Prisma.TransactionClient) => {
            if (options.recovery) {
              await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${c.phantom.id} FOR UPDATE`;
              const fresh = await tx.platformPost.findUnique({ where: { id: c.phantom.id } });
              if (!fresh || fresh.connectedAccountId !== account.id || fresh.viewsFrozen || fresh.manualEarningsOverride?.toString() !== c.phantom.manualEarningsOverride?.toString() ||
                JSON.stringify(inheritedPaySnapshot(fresh)) !== JSON.stringify(inheritedPaySnapshot(c.phantom))) {
                throw new Error(PHANTOM_MERGE_PHANTOM_CHANGED);
              }
              // Finalization moves pay basis, not just a link. Never reprice a
              // destination finalized or refreshed after this observation.
              await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${c.twinId} FOR UPDATE`;
              const freshTwin = await tx.platformPost.findUnique({ where: { id: c.twinId }, select: { connectedAccountId: true, viewsFrozen: true, viewsSyncedAt: true } });
              if (!freshTwin || freshTwin.connectedAccountId !== account.id || freshTwin.viewsFrozen ||
                (freshTwin.viewsSyncedAt && freshTwin.viewsSyncedAt > observedAt)) return;
            }
            // ⚠️ COMPARE-AND-SWAP, exactly like the twin's link write below.
            // Every field named here is one the pre-flight guards read
            // OUTSIDE this transaction, and all three worker services run
            // this sync concurrently. In that gap a rival can promote this
            // phantom onto the native id (`platformPostId` changes and it
            // stops being a phantom), relink it to a different
            // `scheduledPostTargetId`, or record real views onto it. A
            // delete by primary key destroys that work AND writes the stale
            // target + stale pay snapshot onto the twin — silently, because
            // the twin is still unlinked so `linked.count === 1` and no
            // P2002 is raised. Re-asserting the state inside the transaction
            // is the only thing that closes it.
            const removed = await tx.platformPost.deleteMany({
              where: {
                id: c.phantom.id,
                platformPostId: c.phantom.platformPostId,
                scheduledPostTargetId: c.phantom.scheduledPostTargetId,
                viewCount: 0,
                viewsSyncedAt: null,
                ...(options.recovery ? { viewsFrozen: false } : {}),
              },
            });
            if (removed.count === 0) {
              throw new Error(PHANTOM_MERGE_PHANTOM_CHANGED);
            }
            if (c.phantom.scheduledPostTargetId) {
              // ⚠️ COMPARE-AND-SWAP, not a bare update. `c.twinTargetId` was
              // read at candidate-collection time, outside this transaction,
              // and all three worker services run this sync concurrently. If
              // another process linked the twin in that gap, the delete above
              // has ALREADY freed the phantom's UNIQUE value — so a bare
              // `update` would overwrite the other target's link, raise no
              // unique violation, and leave no trace. Production 2026-08-25:
              // 2,770 rows had their link written in the last 7 days.
              //
              // `scheduledPostTargetId: null` is the whole pre-flight
              // condition, not a narrowing of it: `phantomMergeSkipReason`
              // admits a twin only when its link is null or already equals the
              // phantom's, and the phantom still HOLDS that unique value here,
              // so "already equal" cannot occur.
              //
              // The same write carries the phantom's PUBLISH-TIME pay basis
              // across (`inheritedPaySnapshot`) — the twin's own snapshot was
              // stamped at feed-create time, so a rate change between publish
              // and first sync silently repriced the video. Measured on
              // production 2026-08-25: 4 of the 273 merge-eligible pairs
              // already disagree on `paymentPerVideoSnapshot`.
              const linked = await tx.platformPost.updateMany({
                where: { id: c.twinId, scheduledPostTargetId: null },
                data: {
                  scheduledPostTargetId: c.phantom.scheduledPostTargetId,
                  ...inheritedPaySnapshot(c.phantom),
                },
              });
              // Roll the delete back rather than lose the other link. The
              // pair heals on the next sync if it is still genuinely one.
              if (linked.count === 0) throw new Error(PHANTOM_MERGE_RACE_LOST);
            }
          };
          if (options.recovery) {
            if (!options.recovery.runFinal) throw new Error("Missing recovery finalization fence");
            await options.recovery.runFinal(merge);
          } else await prisma.$transaction(merge);
        } catch (err) {
          if (err instanceof Error && err.message === PHANTOM_MERGE_RACE_LOST) {
            console.warn(
              `[POST_FOR_ME sync] account=${account.id} skip phantom merge ` +
                `phantom=${c.phantom.id} twin=${c.twinId} ` +
                `reason=twin-linked-concurrently`,
            );
            continue;
          }
          if (
            err instanceof Error &&
            err.message === PHANTOM_MERGE_PHANTOM_CHANGED
          ) {
            console.warn(
              `[POST_FOR_ME sync] account=${account.id} skip phantom merge ` +
                `phantom=${c.phantom.id} twin=${c.twinId} ` +
                `reason=phantom-changed-concurrently`,
            );
            continue;
          }
          // P2025 = phantom already gone; P2002 = twin already linked.
          // Either way the native row was upserted above — do not fail the sync.
          if (options.recovery) throw err;
          if (
            !(
              err instanceof Prisma.PrismaClientKnownRequestError &&
              (err.code === "P2025" || err.code === "P2002")
            )
          ) {
            console.error(
              `[POST_FOR_ME sync] account=${account.id} phantom merge failed ` +
                `phantom=${c.phantom.id} twin=${c.twinId}:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      }
    }

    // Keep the stored TikTok @handle current. PFM never sends one, so the
    // newest post's permalink (`tiktok.com/@handle/video/…`) is the only
    // source. Best effort: never fails the sync, no provider call.
    //
    // The incremental drain DROPS known posts older than 30 days, so the
    // feed alone misses a creator who renamed and then stopped posting, and
    // can let an older unknown post beat a newer known one. So the newest
    // stored permalinks (one indexed read) compete with the feed.
    if (account.platform === "TIKTOK") {
      try {
        const stored = await prisma.platformPost.findMany({
          where: {
            connectedAccountId: account.id,
            platform: "TIKTOK",
            permalinkUrl: { contains: "tiktok.com/@" },
          },
          select: { permalinkUrl: true, postedAt: true },
          orderBy: { postedAt: "desc" },
          take: 5,
        });
        let newest: { at: number; handle: string } | null = null;
        const candidates = [
          ...feed.map((item) => ({
            url: item.platform_url,
            at: item.posted_at ? Date.parse(item.posted_at) : NaN,
          })),
          ...stored.map((row) => ({ url: row.permalinkUrl, at: row.postedAt.getTime() })),
        ];
        for (const { url, at } of candidates) {
          const handle = extractTikTokHandle(url);
          if (handle && Number.isFinite(at) && (!newest || at > newest.at)) {
            newest = { at, handle };
          }
        }
        if (newest) {
          await applyObservedHandle({
            accountId: account.id,
            userId: account.userId,
            platform: "TIKTOK",
            observed: newest.handle,
            source: "tiktok-permalink",
          });
        }
      } catch (err) {
        console.warn(
          `[POST_FOR_ME sync] account=${account.id} observed handle failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    console.log(
      `[POST_FOR_ME sync] account=${account.id} synced=${synced} errors=${errors}`,
    );
    return {
      synced,
      errors,
      ...(options.includeFeedCoverage
        ? {
            feedCoverage: {
              complete: feedDrain.complete,
              observedAt: observedAt.toISOString(),
              platformPostIds: [...seenPostIds],
              refreshedPlatformPostIds: cutoff
                ? [...new Set(feed.map((item) => pfmCanonicalPostId(item, account.platform, account.platformUserId)))]
                    .filter((id): id is string => id !== null)
                : [...feedDrain.refreshedPostIds],
            },
          }
        : {}),
    };
  },
};

export async function getPostForMePublishStatus(
  socialPostId: string,
  providerAccountId?: string,
): Promise<PostForMePublishStatus> {
  // One-shot (cron recovery + retry adoption) — resilient to a transient
  // 429/5xx so a rate-limit blip doesn't strand a stuck target. When a
  // providerAccountId is given (a BATCHED post — N targets share one
  // social_post_id) it resolves THIS account's row by social_account_id.
  const result = await pfmRequest(() =>
    fetchPostForMePublishResult(socialPostId, providerAccountId),
  );
  if (!result) return { status: "pending" };

  if (result.success === false || result.error) {
    return { status: "failed", error: pfmFailureDetail(result) };
  }

  const platformPostId = result.platform_data?.id;
  if (result.success === true && platformPostId) {
    return { status: "published", platformPostId };
  }

  return { status: "pending" };
}

/**
 * Look up an existing PFM social post by the `external_id` we stamp on every
 * publish (`post-target-<targetId>`). external_id is NOT a server-side
 * idempotency key — re-POSTing the same one creates a SECOND live post (PFM
 * OpenAPI documents no idempotency field; multiple posts may share an
 * external_id). So a retry whose prior attempt's HTTP response was lost (the
 * POST succeeded on PFM but we never recorded the providerPostId) MUST check
 * here before re-posting, or it double-posts. Returns the most-recent matching
 * social-post id, or null when none exists.
 */
export async function findExistingPfmPostByExternalId(
  externalId: string,
): Promise<string | null> {
  const res = await pfmRequest(() =>
    axios.get<{ data?: { id?: string; created_at?: string }[] }>(
      `${getApiBase()}/v1/social-posts`,
      {
        headers: pfmHeaders(),
        timeout: REQUEST_TIMEOUT_MS,
        params: { external_id: externalId },
      },
    ),
  );
  const items = res.data?.data ?? [];
  if (items.length === 0) return null;
  // Most-recent first: prefer created_at, else the lexically-greatest id
  // (PFM ids share a prefix and sort by creation time).
  items.sort((a, b) => {
    const at = a.created_at ?? "";
    const bt = b.created_at ?? "";
    if (at && bt && at !== bt) return bt.localeCompare(at);
    return (b.id ?? "").localeCompare(a.id ?? "");
  });
  return items[0]?.id ?? null;
}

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
        status: "connected",
      },
    },
  );
  const items = res.data?.data ?? [];
  // PFM's API doesn't promise sort order — sort defensively by id (PFM
  // prefixes like sa_ / spc_ sort lexicographically by creation when
  // prefix is constant).
  items.sort((a, b) => (b.id ?? "").localeCompare(a.id ?? ""));
  return items[0] ?? null;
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

    let result: PfmSocialPostResult | null;
    try {
      result = await fetchPostForMePublishResult(socialPostId);
    } catch (err) {
      // A transient error WHILE POLLING (typically a 429 from the poll itself
      // saturating the shared per-project key) must NOT fail an already-
      // accepted post — the POST already succeeded, so the post lives on PFM.
      // The 5s cadence IS the backoff: keep polling. If the whole window is
      // saturated we fall through to PfmPublishPendingError below and the
      // reconciliation cron settles it. Marking FAILED here is exactly the
      // "posted to Instagram but shown FAILED" bug.
      if (isRetryablePfmError(err)) continue;
      throw err;
    }
    if (!result) continue; // not yet recorded — keep polling

    if (result.success === false || result.error) {
      throw new Error(
        `POST_FOR_ME publish failed: ${pfmFailureDetail(result)}`,
      );
    }

    const platformPostId = result.platform_data?.id;
    if (result.success === true && platformPostId) {
      return platformPostId;
    }
    // success undefined + no platform_data.id yet → still processing.
  }
  // One final check before giving up: a failure reason may have landed just
  // before the deadline. Surface it instead of a bare "timeout" so the cause
  // (often a corrupt/rejected video) isn't lost.
  const last = await fetchPostForMePublishResult(socialPostId).catch(
    () => null,
  );
  const lastInfo = last?.error
    ? `; last status: ${pfmFailureDetail(last)}`
    : last?.success === false
      ? "; last status: failed (no detail)"
      : "";
  throw new PfmPublishPendingError(
    `POST_FOR_ME publish ${socialPostId} did not complete within timeout${lastInfo}`,
  );
}

async function fetchPostForMePublishResult(
  socialPostId: string,
  providerAccountId?: string,
): Promise<PfmSocialPostResult | null> {
  // PFM filters by `post_id` (not `social_post_id`). The result row
  // exposes success: bool + platform_data.id, not status enum.
  const resultsRes = await axios.get<{ data?: PfmSocialPostResult[] }>(
    `${getApiBase()}/v1/social-post-results`,
    {
      headers: pfmHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
      params: { post_id: socialPostId },
    },
  );

  const rows = (resultsRes.data?.data ?? []).filter(
    (r) => r.post_id === socialPostId,
  );
  if (providerAccountId) {
    const match = rows.find((r) => r.social_account_id === providerAccountId);
    if (match) return match;
    // No row for our account yet. If OTHER accounts already have rows, this is
    // a BATCH and our result simply hasn't landed → pending. Otherwise treat
    // the lone/unattributed row as ours — covers a SINGLE post whose account
    // was disconnected+reconnected to a new sa_* after publish (so the result's
    // social_account_id no longer equals the current providerAccountId), and
    // results that carry no social_account_id at all. This keeps the flag-OFF
    // single path backward-compatible while staying correct for batches.
    const hasOtherAccountRow = rows.some(
      (r) => r.social_account_id && r.social_account_id !== providerAccountId,
    );
    if (hasOtherAccountRow) return null;
    return rows[0] ?? null;
  }
  return rows[0] ?? null;
}

// ─── Batched cross-post (PR2) ────────────────────────────────────────────────
//
// PFM's native cross-post: ONE POST /v1/social-posts with social_accounts:[…]
// publishes to every account in a single call (it costs 1 against the 5/sec key,
// not N), and per-account results land on /v1/social-post-results keyed by
// social_account_id. The worker batches when a ScheduledPost's targets are
// batch-eligible (all POST_FOR_ME, each platform at most once — see
// lib/posting/batch-eligibility.ts); otherwise it falls back to per-target.

export interface BatchPublishResult {
  providerPostId: string;
  /** Per-providerAccountId outcome (published / failed / still pending). */
  results: Map<string, DemuxedBatchResult>;
}

export async function publishBatchPostForMe(params: {
  targets: BatchPublishTarget[];
  /**
   * Rail evidence for every target. REQUIRED, never optional: a
   * `BatchPublishTarget` carries only a `providerAccountId`, and this module
   * reads `accessToken` nowhere at all, so without the rows the guard below
   * would have nothing to check and would be satisfied by silence.
   */
  accounts: RailEvidenceAccount[];
  caption: string;
  platformCaption?: string;
  videoUrl: string;
  cover?: MediaCover;
  externalId: string;
  onProviderPostCreated?: (providerPostId: string) => Promise<void>;
}): Promise<BatchPublishResult> {
  // The SECOND real-publish edge. This function does NOT go through
  // `publishForAccount` (lib/posting/batch-publish.ts imports it directly), so
  // the kill switch has to be repeated here — guarding only the provider seam
  // would leave batch/Drive posting live. Checked before the body is built so
  // a blocked attempt does no work.
  assertRealPublishAllowed("publishBatchPostForMe");
  // Rail guard, beside the kill switch and for the same reason. This module
  // publishes off `providerAccountId` plus the PFM API key and never reads
  // `accessToken`, so a partner-delivered (token-less) row would publish FOR
  // REAL here — the one silent-publish vector in the codebase. Also before the
  // body is built, so a refused attempt does no work.
  assertApiRailForProviderAccountIds(
    params.targets.map((t) => t.providerAccountId),
    params.accounts,
    "publishBatchPostForMe",
  );
  const body = buildBatchPublishBody(
    params.targets,
    params.caption,
    params.videoUrl,
    params.externalId,
    { platformCaption: params.platformCaption, cover: params.cover },
  );

  // Same non-idempotent create semantics as the single publish: retry ONLY on
  // 429 (rejected → no post created). A 5xx/timeout is ambiguous and is NOT
  // retried — the recovery/retry path adopts by external_id instead.
  const res = await pfmRequest(
    () =>
      axios.post<PfmSocialPostResponse>(
        `${getApiBase()}/v1/social-posts`,
        body,
        { headers: pfmHeaders(), timeout: REQUEST_TIMEOUT_MS },
      ),
    { shouldRetry: isPfm429 },
  );

  const postId = res.data?.id;
  if (!postId) {
    throw new Error(
      `POST_FOR_ME batch publish returned no post ID: ${JSON.stringify(res.data)}`,
    );
  }
  // Meter one publish per target (parity with the per-target path's metering).
  for (let i = 0; i < params.targets.length; i++) meterPostForMePublish();
  await params.onProviderPostCreated?.(postId);

  const accountIds = params.targets.map((t) => t.providerAccountId);
  const results = await pollBatchPostForMe(postId, accountIds);
  return { providerPostId: postId, results };
}

/**
 * Poll until EVERY account in the batch has a terminal (success/failure) row,
 * or the window elapses. Transient poll errors keep polling (the post is
 * already accepted on PFM). On timeout, returns the partial demux — the caller
 * leaves still-pending targets PUBLISHING for the reconciliation cron.
 */
async function pollBatchPostForMe(
  socialPostId: string,
  accountIds: string[],
): Promise<Map<string, DemuxedBatchResult>> {
  const POLL_INTERVAL_MS = 5_000;
  const POLL_MAX_ATTEMPTS = 60; // 5 minutes

  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);

    let rows: PfmBatchResult[];
    try {
      rows = await fetchAllPostForMeResults(socialPostId);
    } catch (err) {
      // Transient (a 429 from the poll itself) — keep polling; the 5s cadence
      // is the backoff and the post is already live on PFM.
      if (isRetryablePfmError(err)) continue;
      throw err;
    }

    const demuxed = demuxBatchResults(rows, accountIds);
    const allResolved = accountIds.every((id) => {
      const r = demuxed.get(id);
      return r !== undefined && r.success !== null;
    });
    if (allResolved) return demuxed;
  }

  // Timed out: return whatever resolved (best-effort). Unresolved accounts stay
  // `{ success: null }` and the caller leaves those targets PUBLISHING.
  const finalRows = await fetchAllPostForMeResults(socialPostId).catch(
    () => [] as PfmBatchResult[],
  );
  return demuxBatchResults(finalRows, accountIds);
}

async function fetchAllPostForMeResults(
  socialPostId: string,
): Promise<PfmBatchResult[]> {
  const res = await axios.get<{ data?: PfmBatchResult[] }>(
    `${getApiBase()}/v1/social-post-results`,
    {
      headers: pfmHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
      params: { post_id: socialPostId },
    },
  );
  return (res.data?.data ?? []).filter((r) => r.post_id === socialPostId);
}

/** Inline wait budget. Longer server deadlines defer to the durable account
 * retry lane, never an early request that ignores Retry-After. */
const MAX_FEED_PAGE_RETRY_WAIT_MS = 5_000;
/** Fallback wait when PFM 429s/5xxs with no (or unparseable) `Retry-After`. */
const DEFAULT_FEED_PAGE_RETRY_WAIT_MS = 1_000;

/**
 * One drained feed, plus EVERY canonical post id the drain saw.
 *
 * `seenPostIds` is deliberately a superset of `items`: it also carries the
 * ids the incremental cutoff dropped. It is the answer to "does the feed
 * know this id?", and phantom promotion needs that answer over the WHOLE
 * feed — a candidate filtered out by the cutoff is still a joinable row and
 * must never be promoted onto some other post's id.
 */
interface PfmFeedDrain {
  items: PfmFeedItem[];
  seenPostIds: Set<string>;
  refreshedPostIds: Set<string>;
  complete: boolean;
}

async function fetchSocialAccountFeed(
  providerAccountId: string,
  platform: string,
  platformUserId: string | null,
  incremental?: IncrementalSyncOptions,
  signal?: AbortSignal,
): Promise<PfmFeedDrain> {
  const items: PfmFeedItem[] = [];
  const seenPostIds = new Set<string>();
  const refreshedPostIds = new Set<string>();
  let cursor: string | null = null;
  // PFM doesn't promise sort order on the feed endpoint (see comment on
  // findRecentSocialAccount), so we can't assume "new videos always land on
  // page 1". For accounts with long histories (e.g. heavy Liftoff campaign
  // accounts) we have to actually drain the cursor or recent videos can
  // silently fall outside the window. Old cap of 6×50=300 was too low — it
  // produced "I hit Sync but not all new vids showed up" reports.
  //
  // Bound is still finite so a runaway/buggy PFM response can't pin a Vercel
  // serverless function: 40 pages × 50 = up to 2000 items, ~40 sequential
  // HTTP calls in the worst case. If a real account ever exceeds this, the
  // warning log below makes it visible instead of failing silently.
  const PAGE_LIMIT = 50;
  const MAX_PAGES = incremental?.maxPages ?? 40;

  // Incremental-sync filter (see lib/scrape/incremental-sync.ts). When the
  // caller passes a `knownPlatformPostIds` set, we DROP items that are
  // BOTH > cutoffDays old AND already in the set so the downstream upsert
  // loop is shorter and we don't burn DB write quota on stable metadata.
  //
  // IMPORTANT: We do NOT stop pagination on the cutoff for PFM. The feed
  // endpoint doesn't promise newest-first order (see the comment block
  // above), so an unsynced fresh upload could legitimately appear on a
  // page AFTER a known-old post. Breaking on the first known-old hit
  // would silently miss those uploads. The win here is reduced upsert
  // traffic, not page-count reduction — full feed drain still happens.
  const cutoffEnabled = incremental !== undefined;
  const knownIds = incremental?.knownPlatformPostIds ?? new Set<string>();
  const cutoffBoundary = cutoffEnabled
    ? cutoffDateFor(incremental?.cutoffDays ?? DEFAULT_CUTOFF_DAYS)
    : null;
  let skippedByCutoff = 0;

  let lastHasMore: boolean | undefined;
  let page = 0;

  for (; page < MAX_PAGES; page++) {
    assertSyncNotCancelled(signal);
    const params: Record<string, string> = {
      expand: "metrics",
      limit: String(PAGE_LIMIT),
    };
    if (cursor) params.cursor = cursor;
    const getPage = () =>
      axios.get<PfmFeedResponse>(
        `${getApiBase()}/v1/social-account-feeds/${encodeURIComponent(providerAccountId)}`,
        {
          headers: pfmHeaders(),
          timeout: REQUEST_TIMEOUT_MS,
          signal,
          params,
        },
      );

    // ONE bounded retry per page on a transient error (429 / 5xx / network —
    // the feed GET is idempotent, so a retry can't duplicate anything). The
    // prod PFM key 429s constantly, and before this a single 429 anywhere in
    // an up-to-40-page drain aborted the ENTIRE account sync — in both the
    // brand "Refresh views" path and the nightly worker. Honors `Retry-After`
    // capped at {@link MAX_FEED_PAGE_RETRY_WAIT_MS}; a second failure on the
    // SAME page propagates and aborts the account sync exactly as before
    // The daily worker persists long waits or a second transient failure into
    // a failed-account-only delayed queue. Other callers receive the refusal.
    let res: Awaited<ReturnType<typeof getPage>>;
    try {
      res = await getPage();
    } catch (err) {
      assertSyncNotCancelled(signal);
      if (!isPfm429(err) && !isRetryablePfmError(err)) throw err;

      const retryAfterMs = isAxiosError(err)
        ? parseRetryAfterMs(err.response?.headers?.["retry-after"], Date.now())
        : null;
      if (retryAfterMs !== null && retryAfterMs > MAX_FEED_PAGE_RETRY_WAIT_MS) {
        throw new PfmFeedRetryDeferred(Date.now() + retryAfterMs);
      }
      const waitMs = Math.min(
        MAX_FEED_PAGE_RETRY_WAIT_MS,
        retryAfterMs ?? DEFAULT_FEED_PAGE_RETRY_WAIT_MS,
      );
      console.warn(
        `[POST_FOR_ME sync] account=${providerAccountId} feed page ${page} transient error — one bounded retry`,
        {
          status: isAxiosError(err) ? (err.response?.status ?? null) : null,
          waitMs,
        },
      );
      await syncPreparation(() => sleep(waitMs), signal);
      try {
        res = await getPage();
      } catch (retryError) {
        assertSyncNotCancelled(signal);
        if (!isPfm429(retryError) && !isRetryablePfmError(retryError)) throw retryError;
        const advised = isAxiosError(retryError)
          ? parseRetryAfterMs(retryError.response?.headers?.["retry-after"], Date.now()) : null;
        throw new PfmFeedRetryDeferred(Date.now() + Math.max(15 * 60_000, advised ?? 0));
      }
    }
    const pageItems = res.data?.data ?? [];

    for (const item of pageItems) {
      // Record BEFORE the cutoff filter — see PfmFeedDrain.
      const canonical = pfmCanonicalPostId(item, platform, platformUserId);
      if (canonical) seenPostIds.add(canonical);
      // Compare the CANONICAL id to knownPlatformPostIds. Stored Facebook
      // rows are bare (normalizeFacebookPlatformPostId strips the page-id
      // prefix); the feed item's platform_post_id is the raw composite
      // `pageId_postId`. Using the raw value here meant no Facebook item
      // ever matched the cutoff, so every FB row was upserted every sync.
      if (cutoffBoundary && canonical && item.posted_at) {
        const postedAt = new Date(item.posted_at);
        if (
          shouldStopAtPost(
            postedAt,
            canonical,
            knownIds,
            cutoffBoundary,
          )
        ) {
          // Filter-only (no break) — see the long comment block above for
          // why we can't stop pagination on unordered PFM feeds.
          skippedByCutoff++;
          continue;
        }
      }
      if (canonical) refreshedPostIds.add(canonical);
      items.push(item);
    }

    // Pagination: meta.cursor + meta.has_more (NOT next_cursor).
    cursor = res.data?.meta?.cursor ?? null;
    lastHasMore = res.data?.meta?.has_more;
    if (!cursor || lastHasMore === false) break;
  }

  // If we exited because we hit the cap (cursor still present and PFM still
  // reports more), surface it so it's diagnosable in logs instead of users
  // wondering why recent uploads went missing.
  const truncated = page >= MAX_PAGES && !!cursor && lastHasMore !== false;
  if (truncated) {
    console.warn(
      `[POST_FOR_ME sync] account=${providerAccountId} feed truncated at MAX_PAGES=${MAX_PAGES} (${items.length} items fetched, PFM still has more). Bump MAX_PAGES if this account is real and not an API loop.`,
    );
  }
  if (skippedByCutoff > 0) {
    console.log(
      `[POST_FOR_ME sync] account=${providerAccountId} incremental-sync filter ` +
        `(known + > ${incremental?.cutoffDays ?? DEFAULT_CUTOFF_DAYS}d) — ` +
        `skipped upserting ${skippedByCutoff} stable item(s); ${items.length} to upsert`,
    );
  }

  // `has_more=true` without a cursor is contradictory and cannot prove the
  // account feed is complete. Missing metadata with no cursor is the legacy
  // single-page completion shape.
  const complete = !truncated &&
    (lastHasMore === false || (!cursor && lastHasMore !== true));
  return { items, seenPostIds, refreshedPostIds, complete };
}

/**
 * PFM returns platform-specific metric shapes — normalize to our internal
 * PlatformPost column names. IG and TikTok Business use long names
 * (likes/comments/views/shares/saved), TikTok consumer uses _count
 * suffixes (like_count/etc). saved isn't exposed for TikTok.
 *
 * YouTube (verified against PFM OpenAPI YouTubePostMetricsDto, 2026-05-20)
 * uses views/likes/comments/shares — no "saved".
 *
 * Facebook (verified against PFM OpenAPI FacebookPostMetricsDto, 2026-06-09)
 * uses video_views/media_views for views, reactions_total/reactions_like for
 * likes, comments + shares verbatim — no "saved".
 */
function normalizeMetrics(
  item: PfmFeedItem,
  platform: Platform,
): {
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
} {
  const m = (item.metrics ?? {}) as Record<string, number | undefined>;
  if (platform === "INSTAGRAM") {
    return {
      viewCount: m.views ?? 0,
      likeCount: m.likes ?? 0,
      commentCount: m.comments ?? 0,
      shareCount: m.shares ?? 0,
      savedCount: m.saved ?? 0,
    };
  }
  if (platform === "YOUTUBE") {
    // YouTubePostMetricsDto: views / likes / comments / shares (no saved).
    return {
      viewCount: m.views ?? 0,
      likeCount: m.likes ?? 0,
      commentCount: m.comments ?? 0,
      shareCount: m.shares ?? 0,
      savedCount: 0,
    };
  }
  if (platform === "FACEBOOK") {
    // FacebookPostMetricsDto: `video_views` (3s+ views) is the canonical
    // video counter; `media_views` covers the photo-or-video counter as a
    // fallback. Likes = FB reactions (`reactions_total`, falling back to
    // `reactions_like`). No "saved" metric exists on FB.
    return {
      viewCount: m.video_views ?? m.media_views ?? 0,
      likeCount: m.reactions_total ?? m.reactions_like ?? 0,
      commentCount: m.comments ?? 0,
      shareCount: m.shares ?? 0,
      savedCount: 0,
    };
  }
  // TikTok — consumer-API shape with _count suffix. If user is on
  // TikTok Business, PFM returns video_views/likes/comments/shares; pick
  // up either shape with the OR-chain below.
  return {
    viewCount: m.view_count ?? m.video_views ?? 0,
    likeCount: m.like_count ?? m.likes ?? 0,
    commentCount: m.comment_count ?? m.comments ?? 0,
    shareCount: m.share_count ?? m.shares ?? 0,
    savedCount: m.favorites ?? 0,
  };
}

/**
 * Build the metric-column portion of a PFM sync UPDATE payload (used by BOTH
 * the ordinary upsert-update branch and the phantom-promotion claim).
 *
 * ALL PLATFORMS — sparse zero-guard. `normalizeMetrics` zero-fills any
 * absent field, so a half-empty provider refresh (any platform, any
 * provider) must never clobber a stored positive counter with that zero. So
 * EVERY counter (view/like/comment/share/saved) is written only when it is
 * `> 0`; a zero/absent incoming value is OMITTED from the update entirely,
 * leaving whatever is already stored untouched. `viewsSyncedAt` (the
 * freshness watermark) is likewise stamped ONLY when a positive `viewCount`
 * is actually written — a sparse item that carries no view data must not
 * look "freshly synced". Positive values — including a DECREASE to a
 * smaller positive number, which platforms do legitimately report — always
 * write; this is a zero/absent guard, never a monotonic-increase clamp. A
 * row with no prior stored value (first CREATE) is unaffected by any of
 * this — the `create` branch below writes provider values verbatim,
 * including legitimate zeros, exactly as it always has.
 *
 * A FROZEN post short-circuits all of the above: past the campaign's counting
 * window the stored `viewCount` is final, so the payload writes `viewsFrozen:
 * true` and NO view columns at all (no `viewCount`, no `viewsSyncedAt`, and
 * never an un-freeze), while the non-pay-counted engagement counters keep
 * refreshing. That mirrors lib/sync/instagram-sync.ts exactly.
 *
 * `viewsFrozen` un-freezing (reset to `false`) stays FACEBOOK-ONLY, gated to
 * the same positive-view-write condition as `viewsSyncedAt`. That gate was
 * introduced because Facebook had a real DUAL WRITER: the Apify
 * `facebook-metrics-refresh` worker wrote these SAME columns from a different
 * source, and un-freezing on a sparse write would hide the row from that
 * worker's stale cohort. THAT WORKER IS GONE — the whole Apify integration was
 * deleted, so this feed sync is now the ONLY writer of Facebook view metrics.
 * The gate is KEPT anyway and deliberately: it is a strictly-safer no-op in the
 * single-writer world (it only declines to un-freeze on a sparse write, which
 * can never fabricate a number), and dropping it would be an unrequested
 * behavior change on the money rail. IG/TikTok/YouTube have NO
 * second writer of these columns for a POST_FOR_ME-routed row — direct-
 * provider syncs (lib/sync/instagram-sync.ts, tiktok-sync.ts, youtube-sync.ts)
 * run only for META_DIRECT/TIKTOK_DIRECT/YOUTUBE_DIRECT-routed accounts,
 * never these — so there is nothing for a gated un-freeze to protect against.
 * Extending the FB gate to non-FB would therefore be undefended new
 * behavior, not a fix for an observed hazard — so non-FB keeps the
 * historical UNCONDITIONAL un-freeze (`viewsFrozen: false` on every update,
 * sparse or not), untouched by this change.
 */
function buildPfmMetricsUpdate(
  platform: Platform,
  metrics: {
    viewCount: number;
    likeCount: number;
    commentCount: number;
    shareCount: number;
    savedCount: number;
  },
  now: Date,
  isFrozen: boolean,
): Prisma.PlatformPostUpdateManyMutationInput {
  const payload: Prisma.PlatformPostUpdateManyMutationInput = {};
  if (isFrozen) {
    // Past the counting window: the stored viewCount is FINAL. Write no
    // viewCount, no viewsSyncedAt (a frozen pass ingests nothing, so it must
    // not look freshly synced), and never un-freeze. Likes/comments/shares/
    // saves keep refreshing — only VIEWS are pay-counted, and the direct
    // syncs freeze exactly the same narrow set.
    payload.viewsFrozen = true;
    if (metrics.likeCount > 0) payload.likeCount = metrics.likeCount;
    if (metrics.commentCount > 0) payload.commentCount = metrics.commentCount;
    if (metrics.shareCount > 0) payload.shareCount = metrics.shareCount;
    if (metrics.savedCount > 0) payload.savedCount = metrics.savedCount;
    return payload;
  }
  if (metrics.viewCount > 0) {
    payload.viewCount = metrics.viewCount;
    payload.viewsSyncedAt = now;
    payload.viewsFrozen = false;
  }
  if (metrics.likeCount > 0) payload.likeCount = metrics.likeCount;
  if (metrics.commentCount > 0) payload.commentCount = metrics.commentCount;
  if (metrics.shareCount > 0) payload.shareCount = metrics.shareCount;
  if (metrics.savedCount > 0) payload.savedCount = metrics.savedCount;
  if (platform !== "FACEBOOK") {
    // Non-FB: always un-freeze, unconditionally — NOT gated on a positive
    // view write. See docstring: no dual-writer hazard exists to defend
    // against here, so this is intentionally left as the pre-existing
    // behavior rather than extended to match FB's gate.
    payload.viewsFrozen = false;
  }
  return payload;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
