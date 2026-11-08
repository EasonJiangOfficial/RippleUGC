/**
 * Provider abstraction for IG/TikTok posting + sync.
 *
 * The app supports multiple "providers" because Meta + TikTok app review is
 * pending. Until those approvals land:
 *   - Admins + reviewers post through our own Meta/TikTok apps directly
 *     (so the review screencast demonstrates our integration working).
 *   - Everyone else posts through a third-party publishing API (Post for Me
 *     or similar) which holds approved Meta/TikTok credentials of its own.
 *
 * After approval lands we can flip the active third-party provider to
 * `meta-direct` / `tiktok-direct` for everyone via env var.
 *
 * One ConnectedAccount belongs to exactly one provider — the choice is
 * locked in at OAuth-connect time and stored on the row.
 */
import type { ConnectedAccount, Platform, Prisma } from "@prisma/client";

export type ProviderName =
  | "META_DIRECT"
  | "TIKTOK_DIRECT"
  | "YOUTUBE_DIRECT"
  | "POST_FOR_ME"
  | "OUTSTAND";

/**
 * Exported so the support-matrix guard
 * (lib/accounts/__tests__/no-unusable-live-accounts-guard.test.ts) can sweep
 * EVERY provider rather than a hand-copied list that silently goes stale the
 * next time one is added.
 */
export const PROVIDER_NAMES: readonly ProviderName[] = [
  "META_DIRECT",
  "TIKTOK_DIRECT",
  "YOUTUBE_DIRECT",
  "POST_FOR_ME",
  "OUTSTAND",
];

/**
 * Single source of truth for "is this string a provider we can route to".
 * ConnectedAccount.provider is a plain String column, so every read of it has
 * to be validated; before this existed the list was duplicated in
 * lib/providers/index.ts and adding a provider there was easy to forget.
 */
export function isProviderName(value: unknown): value is ProviderName {
  return (
    typeof value === "string" &&
    (PROVIDER_NAMES as readonly string[]).includes(value)
  );
}

/**
 * Providers we have STOPPED publishing through. The name stays in
 * {@link ProviderName} because stored `ConnectedAccount.provider` rows still
 * carry it and every read of that column has to stay valid — retiring a
 * provider is not the same as forgetting it ever existed.
 *
 * OUTSTAND (2026-08-24): the owner cancelled the subscription. The API answers
 * HTTP 402 `subscription_inactive` on every route, so every stored row against
 * it is dead regardless of what its timestamps say.
 *
 * Two things consult this, and both must:
 *   - `lib/accounts/token-expired.ts` — a retired row reads as expired, so the
 *     creator is told to reconnect instead of discovering it at publish time.
 *   - `lib/accounts/retire-superseded.ts` — a retired row can never be the
 *     SURVIVOR of a cross-provider duplicate. Without that clause the
 *     "newest row wins" rule keeps the dead row and retires the working one.
 *
 * Remove a name from here only when the provider comes back, never to quieten
 * a banner.
 */
const RETIRED_PROVIDERS: readonly string[] = ["OUTSTAND"];

export function isRetiredProvider(provider: string): boolean {
  return RETIRED_PROVIDERS.includes(provider);
}

/** YouTube privacy values — match the YouTube Data API `privacyStatus` enum
 *  and Post for Me's `privacy_status` enum exactly. */
export type YouTubePrivacy = "public" | "unlisted" | "private";

/**
 * Instagram Trial Reel graduation strategy — matches Post for Me's
 * `InstagramConfigurationDto.trial_reel_type` enum exactly (lowercase;
 * verified against https://api.postforme.dev/docs/json, 2026-06-09).
 *   - "manual":      the creator graduates the trial reel in the IG app.
 *   - "performance": Instagram auto-graduates it if it performs well.
 * (IG's underlying Graph API calls these `trial_params.graduation_strategy`
 * MANUAL / SS_PERFORMANCE — PFM maps for us.)
 */
export type IgTrialReelType = "manual" | "performance";

/**
 * The creator's chosen cover image for the video — the still a platform shows
 * before playback. Exactly ONE branch may be set on any media item.
 *
 * `undefined` (no cover) is the honest default and MUST stay the default: we
 * then send neither `thumbnail_url` nor `thumbnail_timestamp_ms` and the
 * platform picks its own frame, exactly as it did before this feature.
 * Never synthesize a cover from `Video.thumbnailPath` — that column is our own
 * in-app card image, auto-captured, and was never a creator decision.
 */
export type MediaCover =
  /** Use the frame this many milliseconds into the video. Needs no storage. */
  | { frameMs: number; imageUrl?: never }
  /** Use this already-public image URL. */
  | { imageUrl: string; frameMs?: never };

export interface PublishOptions {
  videoUrl: string;
  caption: string;
  /**
   * Optional cover for the video. Honored by the POST_FOR_ME provider only —
   * the direct paths (meta/tiktok/youtube) publish through each platform's own
   * API, which takes a cover by a different mechanism entirely, and wiring
   * those is a separate piece of work.
   */
  cover?: MediaCover;
  /**
   * Stable caller-owned id for provider-side dedupe/correlation. Publish
   * paths should pass the PostTarget id so retries reuse the same value.
   */
  idempotencyKey?: string;
  /** Called after an aggregator creates its upstream post, before polling. */
  onProviderPostCreated?: (providerPostId: string) => Promise<void> | void;
  /**
   * Optional Instagram per-post settings, ignored for other platforms.
   * Unlike tiktok/youtube there are no REQUIRED IG fields — absence means
   * "publish a normal reel" (the pre-Trial-Reels behavior, unchanged).
   * Only the POST_FOR_ME provider acts on this; META_DIRECT ignores it
   * (v1 — reviewers don't publish trial reels, see meta-direct.ts).
   */
  instagram?: {
    /** When set, publish as an IG Trial Reel with this graduation strategy. */
    trialReelType?: IgTrialReelType;
  };
  /** Required for TikTok, ignored for Instagram. */
  tiktok?: {
    privacyLevel:
      | "PUBLIC_TO_EVERYONE"
      | "MUTUAL_FOLLOW_FRIENDS"
      | "FOLLOWER_OF_CREATOR"
      | "SELF_ONLY";
    allowComment: boolean;
    allowDuet: boolean;
    allowStitch: boolean;
    isBrandOrganic: boolean;
    isBrandedContent: boolean;
  };
  /** Required for YouTube, ignored for other platforms. */
  youtube?: {
    title: string;
    privacyStatus: YouTubePrivacy;
    /** YouTube videoCategory id (direct path only — PFM has no category field). */
    categoryId: string;
    /** COPPA self-declared made-for-kids flag — must be explicit, no default. */
    madeForKids: boolean;
  };
}

export interface PublishResult {
  platformPostId: string;
  providerPostId?: string;
}

export interface SyncOptions {
  viewFreezeDays?: number;
  /** Organization refresh start. The provider derives the lookback from the account’s pay window. */
  orgRefreshAt?: Date;
  force?: boolean;
  /** Interactive-only request cache and PARTNER read dispatcher. */
  manualContext?: import("@/lib/sync/manual-account-refresh").ManualRefreshContext;
  /** PFM preparation only: once metric writes begin they must drain. */
  signal?: AbortSignal;
  /** PFM durable ownership/checkpoint fence before the first post mutation. */
  beforeMetricsWrite?: () => Promise<void>;
  /** Internal manual-refresh bridge. Returned only when the provider can prove
   * a bounded feed drain completed and name every native post it observed. */
  includeFeedCoverage?: boolean;
  /** Private failed-account lane. Legacy/manual refreshes do not use this. */
  recovery?: {
    prepared?: string;
    savePrepared(snapshot: string): Promise<void>;
    runItem(index: number, platformPostId: string, observedAt: Date,
      persist: (tx: Prisma.TransactionClient, receipt: string) => Promise<void>): Promise<void>;
    runFinal?: (persist: (tx: Prisma.TransactionClient) => Promise<void>) => Promise<void>;
  };
}

export interface SyncResult {
  synced: number;
  errors: number;
  /** The provider never contacted the platform (nothing to sync with): not a sync, so no health record. */
  skipped?: true;
  feedCoverage?: {
    complete: boolean;
    observedAt: string;
    /** Every canonical post id observed while draining the account feed. */
    platformPostIds: string[];
    /** IDs selected for durable persistence from this exact observation. */
    refreshedPlatformPostIds: string[];
  };
}

/**
 * One ConnectedAccount = one provider. The PostingProvider interface is the
 * single seam every publish + sync call goes through.
 *
 * Implementations live in:
 *   - lib/providers/meta-direct.ts        — direct IG Graph API
 *   - lib/providers/tiktok-direct.ts      — direct TikTok Content Posting API
 *   - lib/providers/post-for-me.ts        — Post for Me (postforme.dev)
 */
export interface PostingProvider {
  readonly name: ProviderName;

  /**
   * Whether this provider can publish to the given platform. Direct
   * providers are platform-locked; aggregator providers (Post for Me)
   * support both.
   */
  supportsPlatform(platform: Platform): boolean;

  /**
   * Build the URL the user is redirected to in order to authorize their
   * social account. The callback URL inside the provider is provider-
   * specific (each provider owns one callback route).
   */
  buildAuthRedirectUrl(args: {
    userId: string;
    platform: Platform;
    campaignId?: string | null;
    /** Where to redirect the user after the provider's callback finishes. */
    returnUrl: string;
  }): Promise<string>;

  /**
   * Publish a video. Returns the platform-native post ID (IG media ID or
   * TikTok video ID) so the rest of the app can keep using `platformPostId`
   * as the canonical reference.
   */
  publish(
    account: ConnectedAccount,
    options: PublishOptions,
  ): Promise<PublishResult>;

  /**
   * Backfill / refresh PlatformPost rows for this account. Each provider
   * decides what "sync" means — direct providers paginate the platform API,
   * Post for Me hits its own /accounts/{id}/posts endpoint. Both upsert
   * PlatformPost rows in this app's DB.
   */
  syncPosts(
    account: ConnectedAccount,
    options?: SyncOptions,
  ): Promise<SyncResult>;
}
