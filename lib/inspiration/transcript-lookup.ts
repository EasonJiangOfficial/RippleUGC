/**
 * Cross-table transcript CACHE read/write — the actual cost-saving lookup
 * used by POST /api/transcribe and lib/transcription.ts's transcribeFromMedia.
 *
 * Keyed on the NORMALIZED MEDIA IDENTITY (lib/inspiration/media-key.ts), not
 * on any row id or the (corrupted, for Instagram) `platformVideoId` column —
 * see that module's docstring for the full rationale. This is a DIFFERENT
 * mechanism from `lookupCachedEnrichment` (lib/inspiration/transcript-cache.ts),
 * which matches on `(platform, platformVideoId)` and can never bridge an
 * Instagram row to a URL-derived shortcode; that function's behavior and
 * tests are untouched by this module.
 *
 * Two layers, cheapest first:
 *   1. `TranscriptCache` table — O(1) unique lookup by mediaKey. Durable
 *      (survives Redis eviction; transcripts are expensive and permanently
 *      valid, which is exactly why this lives in a table, not Redis).
 *   2. Harvest probe — the cache table starts EMPTY, but the existing corpus
 *      (TrendVideo, PublicCreatorVideo) already holds thousands of paid-for
 *      transcripts. A cheap EXACT `postUrl IN (<canonical variants>)` filter
 *      narrows the candidates; a candidate is only ever trusted after its own
 *      postUrl is re-normalized and found to produce the EXACT SAME mediaKey
 *      as the request. The `IN` list is a performance filter, never the
 *      authority — re-normalization is. A harvest hit is written into
 *      `TranscriptCache` so the next lookup for that media is O(1).
 */
import { prisma } from "@/lib/prisma";
import { parseVideoUrl } from "@/lib/scrape/fetch-single-video";
import { mediaKeyFromUrl, type Platform } from "@/lib/inspiration/media-key";

export type TranscriptCacheSourceType = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";

export interface CachedTranscriptResult {
  transcript: string;
  via: "cache-table" | "harvest";
}

/** Row shape shared by the TrendVideo / PublicCreatorVideo harvest queries. */
interface HarvestCandidate {
  id: string;
  postUrl: string;
  transcript: string | null;
}

/** Toggle the trailing slash on a URL — returns `[as-is, toggled]`. */
function withSlashVariants(url: string): string[] {
  return url.endsWith("/") ? [url, url.slice(0, -1)] : [url, `${url}/`];
}

/**
 * Build the small set of exact candidate `postUrl` strings to probe the
 * corpus with. Purely a cheap pre-filter — every candidate that comes back
 * from the DB is re-verified via `mediaKeyFromUrl` before being trusted (see
 * module doc), so an incomplete variant list only risks a MISS, never a
 * false match.
 */
function candidateVariants(
  platform: Platform,
  platformVideoId: string,
  normalizedUrl: string,
): string[] {
  if (platform === "INSTAGRAM") {
    // The same reel can be stored under any of these path kinds depending on
    // which scrape wrote the row — probe all four.
    const kinds = ["reel", "reels", "p", "tv"] as const;
    const variants = kinds.flatMap((kind) =>
      withSlashVariants(`https://www.instagram.com/${kind}/${platformVideoId}`),
    );
    return [...new Set(variants)];
  }

  // TikTok / YouTube — TikTok's stored postUrl always carries the @username
  // segment (`https://www.tiktok.com/@user/video/<id>`), which can't be
  // reconstructed from the id alone, so we reuse the REQUEST's own
  // normalizedUrl (already the canonical stored shape for that platform)
  // rather than guessing one.
  return [...new Set(withSlashVariants(normalizedUrl))];
}

/**
 * Look up a cached transcript for `postUrl`, checking the durable
 * `TranscriptCache` table first, then harvesting the existing corpus.
 *
 * Returns `null` when:
 *   - `postUrl` isn't cacheable (`mediaKeyFromUrl` returns `null`) — never a
 *     guess;
 *   - no cache-table row and no verified harvest candidate exist.
 *
 * NEVER makes an ASR call — this is the free, pre-rate-limit path.
 */
export async function findCachedTranscript(
  postUrl: string,
): Promise<CachedTranscriptResult | null> {
  const mediaKey = mediaKeyFromUrl(postUrl);
  if (mediaKey === null) return null;

  // ── 1. Durable O(1) cache-table lookup ──
  const cached = await prisma.transcriptCache.findUnique({
    where: { mediaKey: mediaKey.key },
    select: { transcript: true },
  });
  if (cached) {
    return { transcript: cached.transcript, via: "cache-table" };
  }

  // ── 2. Harvest probe across the existing corpus ──
  // Re-parse for the raw id/normalizedUrl (mediaKeyFromUrl only exposes the
  // combined key), needed to build the candidate variant list.
  const parsed = parseVideoUrl(postUrl);
  // Can't happen — mediaKeyFromUrl already succeeded via the same parser —
  // but keeps this function independently null-safe if that ever changes.
  if (parsed === null || parsed.platformVideoId === null) return null;

  const variants = candidateVariants(
    mediaKey.platform,
    parsed.platformVideoId,
    parsed.normalizedUrl,
  );

  const [trendRow, publicRow] = await Promise.all([
    prisma.trendVideo.findFirst({
      where: { postUrl: { in: variants }, transcript: { not: null } },
      select: { id: true, postUrl: true, transcript: true },
    }),
    prisma.publicCreatorVideo.findFirst({
      where: { postUrl: { in: variants }, transcript: { not: null } },
      select: { id: true, postUrl: true, transcript: true },
    }),
  ]);

  // ── 3. Verification — the ONLY step that makes a match trustworthy ──
  // The `IN` list above is a cheap candidate filter; re-normalizing each
  // candidate's OWN postUrl and requiring STRICT equality to the requested
  // key is the authoritative test. Anything that fails is rejected outright
  // — a wrong match would serve one video's transcript for another.
  const verified = verifyHarvestCandidate(mediaKey.key, trendRow, "TREND_VIDEO")
    ?? verifyHarvestCandidate(mediaKey.key, publicRow, "PUBLIC_CREATOR_VIDEO");

  if (!verified) return null;

  // Best-effort write-through so the next lookup for this media is O(1).
  // Never let a cache-write failure surface to the caller — the transcript
  // was already found and is returned regardless.
  await prisma.transcriptCache
    .upsert({
      where: { mediaKey: mediaKey.key },
      create: {
        mediaKey: mediaKey.key,
        platform: mediaKey.platform,
        transcript: verified.transcript,
        sourceType: verified.sourceType,
        sourceId: verified.sourceId,
      },
      update: {},
    })
    .catch(() => {});

  return { transcript: verified.transcript, via: "harvest" };
}

/**
 * Verify one harvest candidate row against the requested `mediaKey`. Returns
 * `null` when the row is absent, has no transcript, or — critically — its
 * OWN postUrl re-normalizes to a DIFFERENT key than what was requested.
 */
function verifyHarvestCandidate(
  requestedKey: string,
  row: HarvestCandidate | null,
  sourceType: TranscriptCacheSourceType,
): { transcript: string; sourceType: TranscriptCacheSourceType; sourceId: string } | null {
  // `!row.transcript.trim()` (not just the falsy `!row.transcript` check)
  // rejects a whitespace-only corpus transcript too — otherwise a blank
  // string would be harvested into TranscriptCache and served on the next
  // lookup as a "cached transcript". Mirrors saveCachedTranscript's own
  // `!transcript.trim()` guard below so the harvest and write paths agree on
  // what counts as "nothing useful to cache."
  if (!row || !row.transcript || !row.transcript.trim()) return null;
  const candidateKey = mediaKeyFromUrl(row.postUrl);
  if (candidateKey === null || candidateKey.key !== requestedKey) return null;
  return { transcript: row.transcript, sourceType, sourceId: row.id };
}

/**
 * Write a freshly-produced transcript into the cache table, keyed on the
 * NORMALIZED media identity derived from `postUrl` — never a caller-supplied
 * platform/id, so a mismatch between "what a row claims" and "what the URL
 * actually is" can never poison the cache (see media-key.ts).
 *
 * `update: {}` — an existing row is left untouched. The FIRST transcript to
 * land for a given media wins and stays stable; a later re-run (or a
 * concurrent writer) can't churn it.
 *
 * Best-effort by design: wrapped so a write failure NEVER fails the caller's
 * transcription — the caller already has the transcript in hand. Never
 * writes an empty/whitespace-only transcript (nothing useful to cache, and a
 * blank row would falsely read as "cached" on the next lookup).
 */
export async function saveCachedTranscript(
  postUrl: string,
  transcript: string,
  sourceType: TranscriptCacheSourceType,
  sourceId: string,
): Promise<void> {
  if (!transcript || !transcript.trim()) return;

  const mediaKey = mediaKeyFromUrl(postUrl);
  if (mediaKey === null) return; // never invent a key

  try {
    await prisma.transcriptCache.upsert({
      where: { mediaKey: mediaKey.key },
      create: {
        mediaKey: mediaKey.key,
        platform: mediaKey.platform,
        transcript,
        sourceType,
        sourceId,
      },
      update: {},
    });
  } catch {
    // Best-effort — a lost cache write only costs a future redundant ASR
    // call, never the current caller's success.
  }
}

/**
 * Evict a single cached transcript by its exact `mediaKey`, so the next
 * `findCachedTranscript` for that media MISSES and re-harvests/re-
 * transcribes instead of continuing to serve the evicted text.
 *
 * There is no automatic detector for "this cached transcript is wrong" —
 * TranscriptCache only ever gets a WRITE from a fresh ASR result or a
 * re-verified harvest match (see `saveCachedTranscript` / `findCachedTranscript`
 * above), so absent an explicit eviction the table is a correct-once,
 * append-only store forever. Two real reasons to call this:
 *
 *   1. The row it was harvested FROM (or produced by) is deleted — see
 *      `invalidateCachedTranscriptsForSource` below, wired into
 *      `DELETE /api/admin/inspiration`'s creator-deletion branch. A cached
 *      transcript should not outlive the content it came from.
 *   2. An operator manually confirms a specific cached transcript is wrong
 *      (mis-transcribed audio, wrong language, garbled ASR output) and needs
 *      the next lookup to re-harvest/re-transcribe rather than keep serving
 *      the bad text. No admin UI surfaces this today — reach for this
 *      function directly (e.g. a one-off script) rather than building one;
 *      see the module-level "don't over-build" note in the PR that added
 *      this (transcript-cache invalidation).
 *
 * Idempotent: evicting an absent key is a no-op (`false`), not an error —
 * Prisma's delete throws P2025 ("record not found") when the row is already
 * gone, which is exactly the case a caller like a bulk cleanup path hits
 * constantly (most deleted videos never had a cache entry).
 */
export async function invalidateCachedTranscript(mediaKey: string): Promise<boolean> {
  try {
    await prisma.transcriptCache.delete({ where: { mediaKey } });
    return true;
  } catch {
    // Not found (already evicted / never cached) or a transient DB error —
    // either way there is nothing more this caller can do; treat as a no-op
    // rather than propagating a delete failure into an unrelated flow (e.g.
    // an admin deleting a creator's videos should not fail on this).
    return false;
  }
}

/**
 * Evict every TranscriptCache row that was produced BY (or harvested from)
 * one of the given source rows — e.g. a batch of PublicCreatorVideo ids about
 * to be deleted. Unlike {@link invalidateCachedTranscript}, this doesn't need
 * the media key recomputed per row: TranscriptCache already carries
 * `sourceType`/`sourceId` as provenance (see the column comment on the
 * model), so a single `deleteMany` covers the whole batch.
 *
 * Returns the number of rows evicted (0 when none of the sources ever
 * produced a cache entry — the common case, since most videos are never
 * harvested/transcribed). Best-effort: a DB error is swallowed so a caller
 * deleting the SOURCE content (which is the real intent) never fails on the
 * cache cleanup being merely best-effort tidiness, not correctness-critical
 * (a dangling TranscriptCache row pointing at a deleted source is inert; it
 * only actually returns to a client if ANOTHER live row shares its mediaKey
 * and would still have to pass `verifyHarvestCandidate`-equivalent scrutiny
 * on the write side — the eviction just closes that window, it never opens
 * one that wasn't already there before this function existed).
 */
export async function invalidateCachedTranscriptsForSource(
  sourceType: TranscriptCacheSourceType,
  sourceIds: readonly string[],
): Promise<number> {
  if (sourceIds.length === 0) return 0;
  try {
    const result = await prisma.transcriptCache.deleteMany({
      where: { sourceType, sourceId: { in: [...sourceIds] } },
    });
    return result.count;
  } catch {
    return 0;
  }
}
