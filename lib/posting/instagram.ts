/**
 * Instagram Reels publishing service.
 *
 * Flow:
 *  1. Create a Reels media container (returns container ID)
 *  2. Poll until container status is FINISHED
 *  3. Publish the container
 *
 * Docs: https://developers.facebook.com/docs/instagram-api/guides/reels-publishing
 */
import axios from "axios";

const GRAPH = "https://graph.instagram.com/v25.0";
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_ATTEMPTS = 36; // 3 minutes max

interface PublishResult {
  platformPostId: string;
}

export async function publishToInstagram(
  igUserId: string,
  accessToken: string,
  videoUrl: string,
  description: string
): Promise<PublishResult> {
  console.log("[instagram] Publishing reel:", {
    igUserId,
    videoUrl: videoUrl.substring(0, 120) + "...",
    captionLength: description.length,
  });

  // 1. Create media container (JSON body + Bearer auth per Meta docs)
  let containerRes;
  try {
    containerRes = await axios.post(
      `${GRAPH}/${igUserId}/media`,
      { media_type: "REELS", video_url: videoUrl, caption: description },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
    console.log("[instagram] Container created:", containerRes.data);
  } catch (err: unknown) {
    const axErr = err as { response?: { status: number; data: unknown } };
    console.error("[instagram] Container creation failed:", axErr.response?.status, JSON.stringify(axErr.response?.data));
    throw err;
  }

  const containerId: string = containerRes.data.id;

  // 2. Poll for container status
  await pollContainerStatus(containerId, accessToken);

  // 3. Publish
  const publishRes = await axios.post(
    `${GRAPH}/${igUserId}/media_publish`,
    { creation_id: containerId },
    {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  console.log("[instagram] Published:", publishRes.data);
  return { platformPostId: publishRes.data.id };
}

async function pollContainerStatus(
  containerId: string,
  accessToken: string
): Promise<void> {
  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);

    // Pull `status` (legacy free-text), `status_code` (state machine), and
    // `error` (object with details when status_code=ERROR). Without `error`
    // we get a useless "No response body" log on failure.
    const res = await axios.get(`${GRAPH}/${containerId}`, {
      params: {
        fields: "status_code,status,error",
        access_token: accessToken,
      },
    });

    const statusCode: string = res.data.status_code;
    console.log(`[instagram] Poll #${attempt + 1}: ${statusCode}`, res.data);

    if (statusCode === "FINISHED") return;

    if (statusCode === "ERROR" || statusCode === "EXPIRED") {
      // Instagram stuffs the actual reason into `error` (or the legacy
      // `status` text field). Surface it so the user knows whether it's
      // duration, aspect ratio, codec, unreachable URL, etc.
      const errorObj = res.data.error;
      const errorDetail =
        (typeof errorObj === "object" && errorObj !== null
          ? (errorObj as { error_user_msg?: string; message?: string; code?: number }).error_user_msg ??
            (errorObj as { message?: string }).message
          : null) ??
        (typeof res.data.status === "string" && res.data.status !== statusCode
          ? res.data.status
          : null) ??
        "no error detail returned by Instagram";
      throw new Error(
        `Instagram container ${containerId} failed (${statusCode}): ${errorDetail}`
      );
    }
    // IN_PROGRESS or PUBLISHED — keep polling
  }

  throw new Error(
    `Instagram container ${containerId} did not finish within timeout`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
