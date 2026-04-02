/**
 * TikTok video publishing service using the Content Posting API v2.
 *
 * Flow (PULL_FROM_URL method — simplest for server-side):
 *  1. POST /v2/post/publish/video/init/ with VIDEO_URL source
 *  2. Poll /v2/post/publish/status/fetch/ until status is PUBLISH_COMPLETE
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-post-video
 */
import axios from "axios";

const TIKTOK_API = "https://open.tiktokapis.com/v2";
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 72; // 6 minutes max

interface PublishResult {
  platformPostId: string;
}

export async function publishToTikTok(
  accessToken: string,
  videoUrl: string, // publicly accessible S3 presigned URL
  description: string
): Promise<PublishResult> {
  // 1. Initiate publish
  const initRes = await axios.post(
    `${TIKTOK_API}/post/publish/video/init/`,
    {
      post_info: {
        title: description.slice(0, 2200), // TikTok title limit
        privacy_level: "PUBLIC_TO_EVERYONE",
        disable_duet: false,
        disable_comment: false,
        disable_stitch: false,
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
    }
  );

  const publishId: string = initRes.data.data?.publish_id;
  if (!publishId) {
    throw new Error(
      `TikTok init failed: ${JSON.stringify(initRes.data)}`
    );
  }

  // 2. Poll for publish status
  const postId = await pollPublishStatus(publishId, accessToken);

  return { platformPostId: postId };
}

async function pollPublishStatus(
  publishId: string,
  accessToken: string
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
      }
    );

    const data = res.data.data;
    const status: string = data?.status;

    if (status === "PUBLISH_COMPLETE") {
      return data.publicaly_available_post_id?.[0] ?? publishId;
    }

    if (status === "FAILED") {
      throw new Error(
        `TikTok publish ${publishId} failed: ${data.fail_reason ?? "unknown"}`
      );
    }
    // PROCESSING_DOWNLOAD, PROCESSING_UPLOAD, SENDING_TO_USER_INBOX — keep polling
  }

  throw new Error(`TikTok publish ${publishId} did not complete within timeout`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
