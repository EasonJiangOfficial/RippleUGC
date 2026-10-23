import type { MediaCover } from "./types";

// `tiktok_business` is PFM's SECOND TikTok connection type, not a second
// platform — see lib/providers/pfm-tiktok-business.ts. Its posting payload is
// identical: PFM's PostConfigurationsDto points BOTH the `tiktok` key and the
// `tiktok_business` key at the same TiktokConfigurationDto (verified against
// api.postforme.dev/docs, 2026-09-01), so there is one config builder below,
// only the KEY differs.
type PfmPlatform =
  | "instagram"
  | "tiktok"
  | "tiktok_business"
  | "youtube"
  | "facebook";

/**
 * The ONE place a PFM `media[]` item is built, for both the single and the
 * batched create. `SocialPostMediaDto` (verified against the live spec at
 * https://api.postforme.dev/docs, 2026-08-31) carries `thumbnail_url` and
 * `thumbnail_timestamp_ms` on the MEDIA object — not per platform — so a cover
 * set here applies wherever the media is attached.
 *
 * No cover => the object is `{ url }` and nothing else, byte-identical to what
 * we sent before covers existed. The two fields are mutually exclusive and the
 * union type makes both-at-once unrepresentable; do not widen it to a plain
 * object with two optional fields.
 */
export function buildPfmMediaItem(
  url: string,
  cover?: MediaCover,
): Record<string, unknown> {
  if (cover?.imageUrl) return { url, thumbnail_url: cover.imageUrl };
  if (typeof cover?.frameMs === "number") {
    return { url, thumbnail_timestamp_ms: cover.frameMs };
  }
  return { url };
}

type PlatformInput =
  | "INSTAGRAM"
  | "TIKTOK"
  | "YOUTUBE"
  | "FACEBOOK"
  | PfmPlatform;

type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY"
  | "public"
  | "private";

export interface BatchPublishOptions {
  instagram?: {
    trialReelType?: "manual" | "performance" | null;
  };
  tiktok?: {
    privacyLevel: TikTokPrivacyLevel;
    allowComment?: boolean | null;
    allowDuet?: boolean | null;
    allowStitch?: boolean | null;
    isBrandOrganic?: boolean | null;
    isBrandedContent?: boolean | null;
  };
  youtube?: {
    title: string;
    privacyStatus: "public" | "unlisted" | "private";
    madeForKids: boolean;
  };
}

export interface BatchPublishTarget {
  providerAccountId: string;
  platform: PlatformInput;
  options?: BatchPublishOptions;
}

export interface PfmSocialPostResult {
  id?: string;
  social_account_id?: string | null;
  post_id?: string | null;
  success?: boolean;
  error?: unknown;
  platform_data?: { id?: string | null; url?: string | null } | null;
  details?: {
    error?: {
      message?: string;
      response?: {
        data?: { error?: { code?: string; message?: string } };
      };
    };
  } | null;
}

export type DemuxedBatchResult =
  | { success: true; platformPostId: string }
  | { success: false; error: string }
  | { success: null };

function platformSlug(platform: PlatformInput): PfmPlatform {
  const normalized = platform.toLowerCase();
  if (
    normalized === "instagram" ||
    normalized === "tiktok" ||
    normalized === "tiktok_business" ||
    normalized === "youtube" ||
    normalized === "facebook"
  ) {
    return normalized;
  }
  throw new Error(`POST_FOR_ME does not support platform ${platform}`);
}

function mapTikTokPrivacy(privacyLevel: TikTokPrivacyLevel): "public" | "private" {
  return privacyLevel === "SELF_ONLY" || privacyLevel === "private"
    ? "private"
    : "public";
}

function platformConfiguration(
  target: BatchPublishTarget,
  caption: string,
): Record<string, unknown> {
  const platform = platformSlug(target.platform);
  const options = target.options ?? {};

  if (platform === "instagram") {
    const trialReelType = options.instagram?.trialReelType ?? undefined;
    return {
      caption,
      placement: "reels",
      ...(trialReelType ? { trial_reel_type: trialReelType } : { share_to_feed: true }),
    };
  }

  if (platform === "tiktok" || platform === "tiktok_business") {
    if (!options.tiktok) {
      throw new Error("TikTok batch publish requires options.tiktok");
    }
    return {
      caption,
      privacy_status: mapTikTokPrivacy(options.tiktok.privacyLevel),
      allow_comment: options.tiktok.allowComment,
      allow_duet: options.tiktok.allowDuet,
      allow_stitch: options.tiktok.allowStitch,
      disclose_branded_content: options.tiktok.isBrandedContent,
      disclose_your_brand: options.tiktok.isBrandOrganic,
    };
  }

  if (platform === "youtube") {
    if (!options.youtube) {
      throw new Error("YouTube batch publish requires options.youtube");
    }
    return {
      title: options.youtube.title,
      privacy_status: options.youtube.privacyStatus,
      made_for_kids: options.youtube.madeForKids,
    };
  }

  return {
    caption,
    placement: "reels",
  };
}

export function buildBatchPublishBody(
  targets: BatchPublishTarget[],
  caption: string,
  videoUrl: string,
  externalId: string,
  options?: { platformCaption?: string; cover?: MediaCover },
): object {
  const platformCaption = options?.platformCaption ?? caption;
  if (targets.length === 0) {
    throw new Error("Batch publish requires at least one target");
  }

  const socialAccounts = targets.map((target) => {
    if (!target.providerAccountId.trim()) {
      throw new Error("Batch publish target is missing providerAccountId");
    }
    return target.providerAccountId;
  });

  const platform_configurations: Record<PfmPlatform, Record<string, unknown>> =
    {} as Record<PfmPlatform, Record<string, unknown>>;

  for (const target of targets) {
    platform_configurations[platformSlug(target.platform)] = platformConfiguration(
      target,
      platformCaption,
    );
  }

  return {
    caption,
    social_accounts: socialAccounts,
    media: [buildPfmMediaItem(videoUrl, options?.cover)],
    external_id: externalId,
    platform_configurations,
  };
}

function failureDetail(result: PfmSocialPostResult): string {
  const base =
    typeof result.error === "string"
      ? result.error
      : JSON.stringify(result.error ?? "unknown");
  const platformErr = result.details?.error?.response?.data?.error;
  const codeOrMessage = platformErr?.code ?? platformErr?.message;
  if (codeOrMessage && !base.includes(codeOrMessage)) {
    return `${base} (${codeOrMessage})`;
  }
  const detailMessage = result.details?.error?.message;
  if (detailMessage && !base.includes(detailMessage)) {
    return `${base} (${detailMessage})`;
  }
  return base;
}

function demuxOne(result: PfmSocialPostResult): DemuxedBatchResult {
  if (result.success === false || result.error) {
    return { success: false, error: failureDetail(result) };
  }

  const platformPostId = result.platform_data?.id?.trim();
  if (result.success === true && platformPostId) {
    return { success: true, platformPostId };
  }

  return { success: null };
}

export function demuxBatchResults(
  results: PfmSocialPostResult[],
  accountIds: string[],
): Map<string, DemuxedBatchResult> {
  const expected = new Set(accountIds);
  const demuxed = new Map<string, DemuxedBatchResult>(
    accountIds.map(
      (accountId): [string, DemuxedBatchResult] => [
        accountId,
        { success: null },
      ],
    ),
  );

  for (const result of results) {
    const accountId = result.social_account_id ?? undefined;
    if (!accountId || !expected.has(accountId)) continue;

    const next = demuxOne(result);
    const current = demuxed.get(accountId);
    if (!current || current.success === null || next.success === false) {
      demuxed.set(accountId, next);
    }
  }

  return demuxed;
}
