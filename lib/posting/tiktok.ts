/**
 * TikTok video publishing service using the Content Posting API v2.
 *
 * Per TikTok's Content Sharing Guidelines, the user must explicitly select
 * privacy + interaction settings in the UI before publishing — none of the
 * fields below have safe defaults at this layer. The caller (worker) is
 * responsible for passing the user's choices verbatim.
 *
 * Flow (PULL_FROM_URL — server-side, no upload session needed):
 *  1. POST /v2/post/publish/video/init/
 *  2. Poll /v2/post/publish/status/fetch/ until PUBLISH_COMPLETE or FAILED
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 */
import axios from "axios";

const TIKTOK_API = "https://open.tiktokapis.com/v2";
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 72; // 6 minutes max

export type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

export interface TikTokPublishOptions {
  /** User-chosen privacy level. Must match one of the privacyLevelOptions
   *  returned by the creator_info query for this account. Required — no
   *  app default per TikTok guidelines. */
  privacyLevel: TikTokPrivacyLevel;
  /** True if the user manually toggled "Allow Comment" on. Off by default
   *  per guidelines. */
  allowComment: boolean;
  /** True if "Allow Duet" is toggled on. */
  allowDuet: boolean;
  /** True if "Allow Stitch" is toggled on. */
  allowStitch: boolean;
  /** Commercial Content Disclosure → "Your brand" (organic promotion) */
  isBrandOrganic: boolean;
  /** Commercial Content Disclosure → "Branded content" (paid partnership) */
  isBrandedContent: boolean;
}

interface PublishResult {
  platformPostId: string;
}

export async function publishToTikTok(
  accessToken: string,
  videoUrl: string,
  description: string,
  options: TikTokPublishOptions,
): Promise<PublishResult> {
  // Compliance check: branded content can't be private. Mirrors the UI
  // disabled-state and stops bad payloads server-side too.
  if (options.isBrandedContent && options.privacyLevel === "SELF_ONLY") {
    throw new Error(
      "TikTok rejects branded content with private (SELF_ONLY) visibility — choose a public privacy level or turn off branded content.",
    );
  }

  // CSG defense-in-depth: when privacy is SELF_ONLY no one but the creator
  // can see the video, so comment/duet/stitch don't apply. Force the
  // disable_* flags to true regardless of stored values — this guarantees
  // the wire payload matches the UI gating even if an older PostTarget row
  // (from before the SELF_ONLY lock shipped) has stale allow* values.
  const selfOnly = options.privacyLevel === "SELF_ONLY";
  const disableComment = selfOnly || !options.allowComment;
  const disableDuet = selfOnly || !options.allowDuet;
  const disableStitch = selfOnly || !options.allowStitch;

  // 1. Initiate publish — pass user's exact selections
  const initRes = await axios.post(
    `${TIKTOK_API}/post/publish/video/init/`,
    {
      post_info: {
        title: description.slice(0, 2200),
        privacy_level: options.privacyLevel,
        // TikTok's API uses negative naming (`disable_*`) — invert from our
        // positive UI naming (`allow*`).
        disable_comment: disableComment,
        disable_duet: disableDuet,
        disable_stitch: disableStitch,
        brand_content_toggle: options.isBrandedContent,
        brand_organic_toggle: options.isBrandOrganic,
      },
      source_info: {
        source: "PULL_FROM_URL",
        video_url: videoUrl,
      },
    },
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
    },
  );

  const publishId: string = initRes.data.data?.publish_id;
  if (!publishId) {
    throw new Error(
      `TikTok init failed: ${JSON.stringify(initRes.data)}`,
    );
  }

  const postId = await pollPublishStatus(publishId, accessToken);
  return { platformPostId: postId };
}

async function pollPublishStatus(
  publishId: string,
  accessToken: string,
): Promise<string> {
  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);

    const res = await axios.post(
      `${TIKTOK_API}/post/publish/status/fetch/`,
      { publish_id: publishId },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
      },
    );

    const data = res.data.data;
    const status: string = data?.status;

    if (status === "PUBLISH_COMPLETE") {
      return data.publicaly_available_post_id?.[0] ?? publishId;
    }

    if (status === "FAILED") {
      throw new Error(
        `TikTok publish ${publishId} failed: ${data.fail_reason ?? "unknown"}`,
      );
    }
  }

  throw new Error(`TikTok publish ${publishId} did not complete within timeout`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
