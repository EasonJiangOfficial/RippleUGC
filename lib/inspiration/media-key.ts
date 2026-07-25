/**
 * Normalized media identity for the cross-table transcript cache
 * (see lib/inspiration/transcript-lookup.ts and prisma/schema.prisma's
 * TranscriptCache model).
 *
 * THE KEY DESIGN FACT
 * ────────────────────
 * The same real-world Instagram/TikTok post exists as rows in MORE THAN ONE
 * table (`TrendVideo`, `PublicCreatorVideo`) and even multiple times WITHIN
 * one table — a production audit found 5,500 duplicate `(creatorId, postUrl)`
 * groups in `PublicCreatorVideo` (~31%), caused by Instagram's 19-digit media
 * ids being read as JS numbers and losing precision (see
 * lib/scrape/instagram-inspiration.ts:~439, `platformVideoId = String(media.pk
 * ?? media.id ?? "")` — the corrupted numeric column). The URL-derived id
 * (`media.code`/`shortcode`, ~line 486-488) never goes through that numeric
 * round-trip, so it is the trustworthy identity. Therefore: key the cache on
 * the URL-derived identity, NEVER on the stored `platformVideoId` column.
 *
 * `lookupCachedEnrichment` (lib/inspiration/transcript-cache.ts) queries BY
 * that corrupted `platformVideoId` column and can never match an Instagram
 * row against a URL-derived shortcode — it solves a different problem
 * (same-table / cross-table match when the column happens to agree, e.g.
 * TikTok, whose id IS the URL id) and its behavior/tests are untouched here.
 *
 * Anti-false-match invariant
 * ──────────────────────────
 * Returning `null` means "not cacheable" → always a cache miss, NEVER a
 * guess. A wrong match would serve one video's transcript for a DIFFERENT
 * video — far worse than a miss (a miss just costs one redundant ASR call;
 * a false match silently corrupts a caption/hook/format pipeline downstream
 * with someone else's audio). Every rule below exists to make a false match
 * structurally impossible rather than merely unlikely.
 */
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import type { VideoPlatform } from "@/lib/scrape/fetch-single-video";

export type Platform = VideoPlatform;

export interface MediaKey {
  key: string;
  platform: Platform;
}

/**
 * Derive the normalized cache key for a post URL, or `null` when the URL
 * can't be safely keyed.
 *
 * Reuses the existing, already-tested `parseVideoUrl` (see
 * lib/scrape/fetch-single-video.ts) rather than duplicating URL regexes — it
 * already lowercases the host, strips `www.`, drops query params/fragments
 * by reconstructing the URL, folds `/reels/` → `/reel/`, and extracts the id
 * for IG (`/(reel|reels|p|tv)/([\w-]+)`), TikTok (`/video/(\d+)`), and
 * YouTube.
 *
 * Returns `null` (never a key) when:
 *   - the URL doesn't parse as a recognized TikTok/Instagram/YouTube video
 *     URL (`parseVideoUrl` returns `null`), or
 *   - the id isn't extractable from the URL itself — e.g. a TikTok
 *     `vm.`/`vt.` short link, whose real id needs a network resolve. A miss
 *     here is correct and safe; guessing would risk a false match.
 *
 * Key shape: `${platform}:${platformVideoId}`. The platform is folded into
 * the key so an Instagram id can never collide with a TikTok id that
 * happens to share the same digits.
 *
 * CASE SENSITIVITY — do NOT "fix": the id is NEVER lowercased, trimmed, or
 * otherwise altered here. Instagram shortcodes and YouTube ids are
 * case-sensitive — `ABC123` and `abc123` are DIFFERENT videos. Only the
 * *host* is case-normalized, and `parseVideoUrl` already does that before
 * this function ever sees the id. Lowercasing the id would make two
 * different videos collide into the same cache row — exactly the false
 * match this whole module exists to prevent.
 */
export function mediaKeyFromUrl(postUrl: string): MediaKey | null {
  const parsed = parseVideoUrl(postUrl);
  if (parsed === null) return null;
  if (parsed.platformVideoId === null) return null;

  return {
    key: `${parsed.platform}:${parsed.platformVideoId}`,
    platform: parsed.platform,
  };
}
