/**
 * Deep link into the Inspiration library that opens the Trending Now
 * slide-out on one video: `/inspiration?video=<id>`.
 *
 * `<id>` is the row id of EITHER source the feed shows — a TrendVideo or a
 * PublicCreatorVideo. The by-id route (`/api/inspiration/trending/[id]`)
 * tries both tables, so the link needs no source tag. Used by the Discord
 * trending drop (worker/trending-drops.ts) so a click on the embed lands on
 * that exact post; a logged-out click goes through /login and comes back here,
 * because middleware keeps the query string in `callbackUrl`.
 */
import { appUrl } from "@/lib/email/app-url";

export const INSPIRATION_VIDEO_PARAM = "video";

/** Relative path — for in-app links. */
export function inspirationVideoPath(videoId: string): string {
  return `/inspiration?${INSPIRATION_VIDEO_PARAM}=${encodeURIComponent(videoId)}`;
}

/** Absolute URL — for links rendered outside a request (Discord, email). */
export function inspirationVideoUrl(videoId: string): string {
  return `${appUrl()}${inspirationVideoPath(videoId)}`;
}
