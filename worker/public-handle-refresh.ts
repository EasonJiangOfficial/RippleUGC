// One tick of public posts and views for tracking-only (PUBLIC_HANDLE) accounts.
// The engine is import-safe in lib/; this file only picks the metering key.
import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import {
  PUBLIC_HANDLE_FEED_ATTRIBUTION,
  runPublicHandleFeedRefresh,
} from "@/lib/sync/public-handle-refresh";

export function runPublicHandleRefresh() {
  return runPublicHandleFeedRefresh({
    createScraper: (platform) =>
      createBoostedFeedScraper(platform, {
        attributionKey: PUBLIC_HANDLE_FEED_ATTRIBUTION,
      }),
  });
}
