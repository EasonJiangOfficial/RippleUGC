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
 * (`media.code`/`shortcode`, ~line 486-488) is USUALLY trustworthy because it
 * skips that numeric round-trip — but NOT always: when `code`/`shortcode` is
 * absent, `instagram-inspiration.ts`'s (and `pfm-preferred.ts`'s) fallback
 * `postUrl` construction embeds the SAME corrupted numeric `pk` directly in
 * the URL (`/reel/${media.pk ?? media.id}/`), so the URL-derived id inherits
 * the precision damage in that branch. See the numeric-id guard below — that
 * is what closes this hole rather than trusting the URL-derived id
 * unconditionally. Therefore: key the cache on the URL-derived identity,
 * NEVER on the stored `platformVideoId` column, AND reject any URL-derived id
 * that looks like a leaked numeric pk rather than a real shortcode.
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
 * structurally impossible rather than merely unlikely. Reusing the already-
 * tested `parseVideoUrl` (lib/scrape/fetch-single-video.ts) is convenient for
 * EXTRACTING an id, but it was never hardened against a DIFFERENT url
 * producing the SAME id — that gap is what the three guards below close:
 *
 *   1. YouTube ids must be exactly 11 chars of [A-Za-z0-9_-] (real YouTube
 *      ids always are). `parseVideoUrl`'s `youtu.be` branch takes the URL's
 *      first path segment with NO validation, so
 *      `youtu.be/shorts/AAAAAAAAAAA` and `youtu.be/shorts/BBBBBBBBBBB` both
 *      "extract" the id `shorts` — two different videos collapsing onto
 *      `YOUTUBE:shorts`. Same for `/live/...` and `/watch?...`-shaped
 *      youtu.be paths.
 *   2. An Instagram id that's a run of 15+ pure digits is rejected — see the
 *      docstring above; that shape is a leaked numeric `pk`, never a real
 *      shortcode, and two different corrupted pks can share the same
 *      (lossy) digits. TikTok ids ARE long digit strings from a genuine
 *      `/video/(\d+)` url segment, so this guard is INSTAGRAM-only.
 *   3. The id must exactly match the raw path segment in the ORIGINAL url —
 *      catches `parseVideoUrl`'s character-class regexes silently
 *      truncating at the first disallowed char (e.g. Instagram's `[\w-]+`
 *      stopping at `.`, so `/reel/ABC.123/` and `/reel/ABC/` both "extract"
 *      `ABC`).
 */
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import type { VideoPlatform } from "@/lib/scrape/fetch-single-video";

export type Platform = VideoPlatform;

export interface MediaKey {
  key: string;
  platform: Platform;
}

// ─── Anti-false-match guards (see module docstring above) ──────────────────

/**
 * A real YouTube video id is ALWAYS exactly 11 chars of [A-Za-z0-9_-].
 * Applied to every YouTube id regardless of which parseVideoUrl branch
 * produced it — the invariant is universal, not just a youtu.be quirk.
 */
function isValidYouTubeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(id);
}

/**
 * A run of 15+ pure digits is a leaked numeric Instagram `pk`/`id` — never a
 * real shortcode (~11 chars of base64url, essentially never all-digit at
 * that length). This id shape only reaches here via
 * lib/scrape/instagram-inspiration.ts's / lib/scrape/pfm-preferred.ts's
 * fallback `postUrl` construction (no `code`/`shortcode` available), which
 * embeds the JS-number-rounded `pk` straight into the URL. Two different
 * rounded pks CAN collide on the same digits, so this shape must never key a
 * cache row. INSTAGRAM-only: TikTok ids are genuinely long digit strings
 * pulled from a real `/video/(\d+)` url segment.
 */
function looksLikeLeakedInstagramNumericId(id: string): boolean {
  return /^\d{15,}$/.test(id);
}

/**
 * Re-extract the id segment directly from the ORIGINAL (unnormalized) url
 * and require EXACT equality with what `parseVideoUrl` returned — catches
 * silent truncation (see guard 3 in the module docstring). A trailing
 * slash, a query string, or a fragment after the id is fine (this only
 * compares up to the next `/`, `?`, or `#`, exactly what `parseVideoUrl`
 * itself strips), so legitimate URLs are never over-rejected.
 */
function rawIdSegmentMatches(
  rawUrl: string,
  platform: Platform,
  platformVideoId: string,
): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    // Unreachable in practice — parseVideoUrl already parsed this exact
    // string successfully — but a safe reject if it ever isn't.
    return false;
  }

  let rawSegment: string | null;
  if (platform === "TIKTOK") {
    rawSegment = url.pathname.match(/\/video\/([^/?#]+)/)?.[1] ?? null;
  } else if (platform === "INSTAGRAM") {
    rawSegment =
      url.pathname.match(/\/(?:reel|reels|p|tv)\/([^/?#]+)/)?.[1] ?? null;
  } else {
    // YOUTUBE
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      rawSegment = url.pathname.match(/^\/+([^/?#]+)/)?.[1] ?? null;
    } else {
      rawSegment =
        url.pathname.match(/\/shorts\/([^/?#]+)/)?.[1] ??
        url.searchParams.get("v");
    }
  }

  return rawSegment === platformVideoId;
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

  const { platform, platformVideoId } = parsed;

  // Guard 1 — YouTube ids must be exactly 11 chars of [A-Za-z0-9_-].
  if (platform === "YOUTUBE" && !isValidYouTubeId(platformVideoId)) {
    return null;
  }

  // Guard 2 — reject a leaked numeric Instagram pk masquerading as a URL id.
  if (
    platform === "INSTAGRAM" &&
    looksLikeLeakedInstagramNumericId(platformVideoId)
  ) {
    return null;
  }

  // Guard 3 — reject silent truncation by re-verifying against the raw url.
  if (!rawIdSegmentMatches(postUrl, platform, platformVideoId)) {
    return null;
  }

  return {
    key: `${platform}:${platformVideoId}`,
    platform,
  };
}

// ─── Indexed candidate lookup by postUrl ────────────────────────────────────

/** Toggle the trailing slash on a URL — returns `[as-is, toggled]`. */
function withSlashVariants(url: string): string[] {
  return url.endsWith("/") ? [url, url.slice(0, -1)] : [url, `${url}/`];
}

/**
 * Build the small, CLOSED set of exact `postUrl` strings that could hold this
 * media, for an `postUrl IN (...)` probe against `TrendVideo` /
 * `PublicCreatorVideo` (both carry `@@index([postUrl])` — see the schema).
 *
 * WHY EXACT EQUALITY AND NOT `contains`
 * ─────────────────────────────────────
 * Two independent reasons, and the second is the load-bearing one:
 *
 *  1. Cost. An unanchored `contains` over a ~15k-row `@db.Text` column is a
 *     full sequential scan with a substring search per row, on a request a
 *     user is waiting on. An `IN` over ≤8 literals is an index probe.
 *
 *  2. CORRECTNESS. Instagram shortcodes are not self-delimiting: `ABC` is a
 *     PREFIX of `ABCDEF`, so `postUrl contains "ABC"` happily matches
 *     `https://www.instagram.com/reel/ABCDEF/` — a DIFFERENT video. Attaching
 *     the wrong reference to someone's post is far worse than paying for a
 *     scrape we didn't need to make. Exact equality on a full canonical URL
 *     makes that class of false match structurally impossible.
 *
 * Callers MUST still re-verify a returned row by re-normalizing its OWN
 * `postUrl` through {@link mediaKeyFromUrl} and requiring key equality. This
 * list is a cheap pre-filter, never the authority: an incomplete variant list
 * can only cost a MISS (one redundant scrape), never a wrong match.
 *
 * Instagram is probed across all four path kinds (`reel` / `reels` / `p` /
 * `tv`) because which one a row stored depends on which scrape wrote it. For
 * TikTok / YouTube the stored URL carries segments that can't be rebuilt from
 * the id alone (TikTok's `@username`), so the REQUEST's own already-canonical
 * `normalizedUrl` is used rather than a guess.
 */
export function canonicalPostUrlCandidates(
  platform: Platform,
  platformVideoId: string,
  normalizedUrl: string,
): string[] {
  if (platform === "INSTAGRAM") {
    const kinds = ["reel", "reels", "p", "tv"] as const;
    return [
      ...new Set(
        kinds.flatMap((kind) =>
          withSlashVariants(
            `https://www.instagram.com/${kind}/${platformVideoId}`,
          ),
        ),
      ),
    ];
  }
  return [...new Set(withSlashVariants(normalizedUrl))];
}
