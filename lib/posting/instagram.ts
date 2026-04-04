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

const GRAPH = "https://graph.instagram.com/v21.0";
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

  // 1. Create media container
  let containerRes;
  try {
    containerRes = await axios.post(
      `${GRAPH}/${igUserId}/media`,
      null,
      {
        params: {
          media_type: "REELS",
          video_url: videoUrl,
          caption: description,
          access_token: accessToken,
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
    null,
    {
      params: {
        creation_id: containerId,
        access_token: accessToken,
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

    const res = await axios.get(`${GRAPH}/${containerId}`, {
      params: {
        fields: "status_code,status",
        access_token: accessToken,
      },
    });

    const statusCode: string = res.data.status_code;
    console.log(`[instagram] Poll #${attempt + 1}: ${statusCode}`, res.data);

    if (statusCode === "FINISHED") return;

    if (statusCode === "ERROR" || statusCode === "EXPIRED") {
      // Fetch detailed error info including the actual error message/type
      let detail = JSON.stringify(res.data);
      try {
        const detailRes = await axios.get(`${GRAPH}/${containerId}`, {
          params: { fields: "status_code,status,id,copyright_check_status", access_token: accessToken },
        });
        detail = JSON.stringify(detailRes.data);
      } catch { /* ignore */ }
      throw new Error(
        `Instagram container ${containerId} failed with status: ${statusCode} | ${detail}`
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
