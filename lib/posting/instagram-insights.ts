/**
 * Fetch view counts for published Instagram Reels.
 *
 * Uses the `view_count` field on the media object (v25.0+).
 * Requires: instagram_business_basic scope.
 *
 * Docs: https://developers.facebook.com/docs/instagram-platform/reference/ig-media
 */
import axios from "axios";

const GRAPH = "https://graph.instagram.com/v25.0";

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
        fields: "view_count",
        access_token: accessToken,
      },
      timeout: 10_000,
    });
    const count = res.data?.view_count;
    return typeof count === "number" ? count : null;
  } catch {
    return null;
  }
}
