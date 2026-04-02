/**
 * Fetch view counts for published TikTok videos.
 *
 * Uses the Video Query API v2.
 * Requires: video.list scope on the TikTok app.
 *
 * Docs: https://developers.tiktok.com/doc/video-query-api-get-video-info
 */
import axios from "axios";

const TIKTOK_API = "https://open.tiktokapis.com/v2";

/**
 * Fetch view count for a single TikTok video.
 * Returns null if the video is unavailable or the API call fails.
 */
export async function fetchTikTokVideoViews(
  videoId: string,
  accessToken: string
): Promise<number | null> {
  try {
    const res = await axios.post(
      `${TIKTOK_API}/video/query/`,
      {
        filters: { video_ids: [videoId] },
      },
      {
        params: { fields: "id,view_count" },
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        timeout: 10_000,
      }
    );
    const videos: any[] = res.data?.data?.videos ?? [];
    const video = videos.find((v) => String(v.id) === String(videoId));
    const count = video?.view_count;
    return typeof count === "number" ? count : null;
  } catch {
    return null;
  }
}
