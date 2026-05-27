/**
 * Smoke test the TikTok inspiration scraper end-to-end.
 *
 * Usage:
 *   npx tsx scripts/smoke-tiktok-scrape.ts [username] [limit]
 *
 * Defaults to scraping @tiktok with limit 5. Tries every strategy in
 * order (yt-dlp → RapidAPI → profile HTML → web API) and reports
 * which one succeeded.
 */
import { scrapeTikTokInspiration } from "@/lib/scrape/tiktok-inspiration";

async function main(): Promise<void> {
  const username = process.argv[2] ?? "tiktok";
  const limit = Number(process.argv[3] ?? 5);
  // eslint-disable-next-line no-console
  console.log(`[smoke] Scraping TikTok @${username} (limit=${limit})`);
  const start = Date.now();
  try {
    const videos = await scrapeTikTokInspiration(username, limit);
    const ms = Date.now() - start;
    // eslint-disable-next-line no-console
    console.log(`[smoke] OK — ${videos.length} videos in ${ms}ms`);
    for (const v of videos.slice(0, 3)) {
      // eslint-disable-next-line no-console
      console.log({
        id: v.platformVideoId,
        views: v.viewCount,
        likes: v.likeCount,
        comments: v.commentCount,
        postedAt: v.postedAt.toISOString(),
        caption: v.caption?.slice(0, 60) ?? "(no caption)",
      });
    }
    if (videos.length === 0) {
      // eslint-disable-next-line no-console
      console.error("[smoke] WARNING: zero videos returned");
      process.exit(2);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      "[smoke] FAIL:",
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  }
}

void main();
