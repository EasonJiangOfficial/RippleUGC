/**
 * The tracking-only (PUBLIC_HANDLE) feed cron: registered every 30 minutes on
 * the enrich role (the role that ran the retired boosted feed crons), under its
 * own cron lock, and its tick meters under its own attribution key.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ scraper: vi.fn(), run: vi.fn() }));
vi.mock("@/lib/scrape/boosted-public-feed", () => ({ createBoostedFeedScraper: mocks.scraper }));
vi.mock("@/lib/sync/public-handle-refresh", () => ({
  PUBLIC_HANDLE_FEED_ATTRIBUTION: "system:public-handle-feed",
  runPublicHandleFeedRefresh: mocks.run,
}));
import { runPublicHandleRefresh } from "../public-handle-refresh";

describe("public-handle-feed-refresh cron", () => {
  const src = readFileSync("worker/index.ts", "utf8");

  it("is registered on enrich every 30 minutes under the public-handle-feed-refresh lock", () => {
    const block =
      /if \(roles\.has\("enrich"\)\) cron\.schedule\("\*\/30 \* \* \* \*", \(\) => \{\s*void safeWithCronLock\("public-handle-feed-refresh", 55 \* 60 \* 1000, async \(\) => \{\s*console\.log\("\[public-handle-feed\]", await runPublicHandleRefresh\(\)\);\s*\}\);\s*\}, \{ name: "public-handle-feed-refresh" \}\);/;
    expect(src).toMatch(block);
    expect(src.match(/name: "public-handle-feed-refresh"/g)).toHaveLength(1);
    expect(src).toContain('import { runPublicHandleRefresh } from "./public-handle-refresh";');
  });

  it("the tick builds each platform's scraper with the tracking-only metering key", async () => {
    mocks.run.mockResolvedValue({ accounts: 0 });
    await runPublicHandleRefresh();
    const { createScraper } = mocks.run.mock.calls[0][0];
    createScraper("INSTAGRAM");
    expect(mocks.scraper).toHaveBeenCalledWith("INSTAGRAM", { attributionKey: "system:public-handle-feed" });
  });
});
