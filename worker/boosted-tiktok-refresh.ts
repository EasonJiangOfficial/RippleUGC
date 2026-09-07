import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { runBoostedFeedRefresh } from "./boosted-feed-refresh";
export async function runBoostedTikTokRefresh() {
  return runBoostedFeedRefresh({ scraper: createBoostedFeedScraper("TIKTOK") });
}
