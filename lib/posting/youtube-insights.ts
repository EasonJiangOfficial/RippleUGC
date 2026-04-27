/**
 * Fetch view / like / comment statistics for published YouTube videos.
 *
 * Uses YouTube Data API v3 — `videos.list?part=statistics`.
 * Requires: youtube.readonly scope.
 *
 * Docs: https://developers.google.com/youtube/v3/docs/videos/list
 */
import axios from "axios";

const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

interface YouTubeInsights {
  viewCount: number;
  likeCount: number;
  commentCount: number;
}

interface YouTubeStatistics {
  viewCount?: string;
  likeCount?: string;
  commentCount?: string;
}

interface YouTubeVideoItem {
  id: string;
  statistics?: YouTubeStatistics;
}

/**
 * Fetch insights for a single YouTube video.
 * Returns null if the video is unavailable or the API call fails.
 */
export async function fetchYouTubeInsights(
  videoId: string,
  accessToken: string,
): Promise<YouTubeInsights | null> {
  try {
    const res = await axios.get<{ items?: YouTubeVideoItem[] }>(YT_VIDEOS_URL, {
      params: { part: "statistics", id: videoId },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 10_000,
    });

    const item = res.data?.items?.[0];
    if (!item?.statistics) return null;

    return {
      viewCount: parseStatNumber(item.statistics.viewCount),
      likeCount: parseStatNumber(item.statistics.likeCount),
      commentCount: parseStatNumber(item.statistics.commentCount),
    };
  } catch {
    return null;
  }
}

function parseStatNumber(value: string | undefined): number {
  if (typeof value !== "string") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
