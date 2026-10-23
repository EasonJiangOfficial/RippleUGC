/** Resumes the full public uploads history; only a terminal page completes it.
 * Old capped boostedScanCompletedAt markers are deliberately not trusted: the
 * new checkpoint performs one complete repair walk, preserving existing rows. */
import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { runBoostedFeedRefresh } from "./boosted-feed-refresh";
export async function runBoostedYouTubeRefresh() {
  const result = await runBoostedFeedRefresh({
    scraper: createBoostedFeedScraper("YOUTUBE"),
  });
  return {
    ...result,
    postsDiscovered: result.discovered,
    postsUpdated: result.updated,
  };
}
