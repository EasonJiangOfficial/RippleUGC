/**
 * Turn a pasted public video link into a URL the Sapient API can actually fetch
 * and scan.
 *
 *   - Instagram reel/post PAGE urls → the direct CDN video url via RapidAPI.
 *     Sapient can't fetch an IG page (it's HTML + bot-walled), but it CAN fetch
 *     the underlying `…cdninstagram.com/…mp4` (verified — prior scans used those).
 *   - Google Drive share links → a direct-download url.
 *   - TikTok / YouTube page urls + already-direct urls → passed through
 *     unchanged (Sapient resolves TikTok/YouTube itself; a direct file is ready).
 *
 * Throws a user-facing Error when an Instagram link can't be resolved so the
 * route can surface a helpful message instead of a generic Sapient failure.
 */
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";

/** Google Drive share url → direct-download url, or null if not a Drive link. */
export function driveDirectUrl(url: string): string | null {
  const m =
    url.match(/drive\.google\.com\/file\/d\/([\w-]+)/) ||
    url.match(/drive\.google\.com\/open\?id=([\w-]+)/) ||
    url.match(/[?&]id=([\w-]+)/);
  if (m && /drive\.google\.com/.test(url)) {
    return `https://drive.google.com/uc?export=download&id=${m[1]}`;
  }
  return null;
}

export async function resolveScanVideoUrl(raw: string): Promise<string> {
  const url = raw.trim();

  const drive = driveDirectUrl(url);
  if (drive) return drive;

  const parsed = parseVideoUrl(url);
  if (parsed?.platform === "INSTAGRAM") {
    // The looter2 layer THROWS typed denials (our daily budget, and — since
    // /post started typing them — a provider 402 / 429) rather than returning
    // null. None of those are actionable by the person pasting the link, and
    // their messages name the provider and its billing state, so they must not
    // escape as-is: collapse them into this surface's own guidance, which was
    // already the answer for every other failure here.
    let post: Awaited<ReturnType<typeof fetchInstagramPostViaRapidApi>> = null;
    try {
      post = await fetchInstagramPostViaRapidApi(parsed.normalizedUrl);
    } catch (err) {
      console.warn(
        `[sapient/resolve-video-url] instagram lookup failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (post?.mediaUrl) return post.mediaUrl;
    throw new Error(
      "Couldn't pull that Instagram video. Use the “Your posts” tab, upload the file, or paste a direct video URL / Google Drive link.",
    );
  }

  // TikTok / YouTube page urls: Sapient resolves these itself. Direct video
  // urls (mp4 / CDN / public) pass straight through.
  return url;
}
