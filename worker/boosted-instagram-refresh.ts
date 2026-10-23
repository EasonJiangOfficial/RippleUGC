import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { runBoostedFeedRefresh } from "./boosted-feed-refresh";
export async function runBoostedInstagramRefresh() {
  return runBoostedFeedRefresh({
    scraper: createBoostedFeedScraper("INSTAGRAM"),
  });
}
