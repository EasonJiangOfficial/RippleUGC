/**
 * Fetch view counts for published Instagram Reels.
 *
 * Uses the `ig_reels_video_view_count` field on the media object.
 * Requires: instagram_basic or instagram_content_publish scope (no insights scope needed).
 *
 * Docs: https://developers.facebook.com/docs/instagram-api/reference/ig-media/
 */
import axios from "axios";

const GRAPH = "https://graph.instagram.com/v21.0";

/**
 * Fetch view count for a single Instagram Reel.
 * Returns null if the field is unavailable (e.g. not a Reel, or API error).
 */
export async function fetchInstagramReelViews(
  mediaId: string,
  accessToken: string
): Promise<number | null> {
  try {
    const res = await axios.get(`${GRAPH}/${mediaId}`, {
      params: {
        fields: "ig_reels_video_view_count",
        access_token: accessToken,
      },
      timeout: 10_000,
    });
    const count = res.data?.ig_reels_video_view_count;
    return typeof count === "number" ? count : null;
  } catch {
    return null;
  }
}
