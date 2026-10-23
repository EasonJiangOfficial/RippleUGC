import type { Platform } from "@prisma/client";
import { createBoostedFeedScraper } from "@/lib/scrape/boosted-public-feed";
import { createFacebookResourceScraper } from "@/lib/scrape/facebook-scraper3";

export interface BoostedReadability { status: "readable" | "unknown"; message: string }
export const UNKNOWN_BOOSTED_READABILITY: BoostedReadability = {
  status: "unknown",
  message: "Saved, but public posts could not be verified. Check the handle and privacy settings. The next scheduled refresh will try again.",
};

/** Advisory only, after attachment commits. Uses the workers' metering and
 * budgets, never writes metrics or converts an outage/empty account to private.
 * One resolver and one page at most; cancellation also fences later requests. */
export async function probeBoostedReadability(
  platform: Platform, handle: string, facebookResourceKind: "PAGE" | "PROFILE" = "PAGE",
): Promise<BoostedReadability> {
  // No public Snapchat feed is read, so there is nothing to probe. Without this
  // the scraper's host ternary would send a Snapchat handle to YouTube.
  if (platform === "SNAPCHAT") return UNKNOWN_BOOSTED_READABILITY;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = async (): Promise<BoostedReadability> => {
      const client = platform === "FACEBOOK"
        ? createFacebookResourceScraper(facebookResourceKind, { signal: controller.signal })
        : createBoostedFeedScraper(platform, { signal: controller.signal, maxRequests: 3 });
      const identity = "resolveAccount" in client
        ? await client.resolveAccount(handle) : await client.resolve(handle);
      controller.signal.throwIfAborted();
      const page = await client.posts(identity, null);
      return page.posts.length > 0
        ? { status: "readable", message: "Public posts verified. View counts update on the scheduled refresh." }
        : UNKNOWN_BOOSTED_READABILITY;
    };
    return await Promise.race([
      probe(),
      new Promise<BoostedReadability>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(UNKNOWN_BOOSTED_READABILITY); }, 4000);
      }),
    ]);
  } catch {
    return UNKNOWN_BOOSTED_READABILITY;
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}
