/**
 * Reference-video-from-URL — turn a pasted TikTok / Instagram / YouTube
 * link into a PublicCreatorVideo the planner can attach as a post's
 * reference, scraping it inline only when it's not already in the library.
 *
 * Flow (see resolvePublicCreatorVideoFromUrl):
 *   1. Parse the URL → platform + platformVideoId (reuses
 *      lib/scrape/fetch-single-video#parseVideoUrl). Unparseable URLs and
 *      Instagram links whose shortcode can't be extracted are rejected with
 *      an InvalidReferenceUrlError so the route can map them to a 400.
 *   2. Library check — reuse an existing PublicCreatorVideo (or a TrendVideo)
 *      that already covers this (platform, platformVideoId). No scrape, no
 *      new rows. The reference points at whichever table holds it.
 *   3. Miss → scrape once via fetch-single-video#fetchSingleVideo, find-or-
 *      create the PublicCreator for the video's author, then upsert the
 *      PublicCreatorVideo (idempotent on the (creatorId, platformVideoId)
 *      unique constraint so a double-paste doesn't duplicate).
 *
 * IMPORTANT — manual references must NOT pollute the popular-creators /
 * trending surfaces. We never set `isPopular` (or any popular-* field) on
 * the find-or-created PublicCreator, and we never write to TrendVideo. A
 * paste only ever *reads* TrendVideo (step 2) or *creates* a plain
 * PublicCreatorVideo (step 3).
 *
 * The route layer attaches the resolved row to the post by calling the same
 * `linkReferenceVideo` helper the existing PATCH route uses, so the snapshot
 * shape stays byte-identical across both flows.
 */
import { Platform, ReferenceVideoType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  fetchSingleVideo,
  parseVideoUrl,
  type ParsedVideoUrl,
  type VideoPlatform,
} from "@/lib/scrape/fetch-single-video";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import { fastFields } from "@/lib/inspiration/fast-fields";
import { enqueueAutoEnrich } from "@/lib/inspiration/auto-enrich";
import { warmMirrorPastedReference } from "@/lib/inspiration/warm-mirror";

// ─── Errors ──────────────────────────────────────────────────────────────────

/** The pasted URL is not a recognised TikTok / IG / YouTube video URL. */
export class InvalidReferenceUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidReferenceUrlError";
  }
}

/** Scraping the (otherwise-valid) URL failed — maps to a 422 in the route. */
export class ReferenceScrapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferenceScrapeError";
  }
}

// ─── Result ────────────────────────────────────────────────────────────────

export interface ResolvedReference {
  /** Which library table the reference points at. */
  readonly type: ReferenceVideoType;
  /** The row id in that table. */
  readonly referenceVideoId: string;
  /** True when we scraped + created a new row, false on a library hit. */
  readonly created: boolean;
}

// ─── Platform mapping ────────────────────────────────────────────────────────

/** Map the scraper's VideoPlatform string to the Prisma Platform enum. */
function toPrismaPlatform(platform: VideoPlatform): Platform {
  // VideoPlatform and Platform share identical members ("INSTAGRAM" |
  // "TIKTOK" | "YOUTUBE") — the cast is safe and exhaustive.
  return Platform[platform];
}

// ─── Creator handle derivation ───────────────────────────────────────────────

/**
 * Derive a stable PublicCreator username for a *newly created* (library-miss)
 * pasted video.
 *
 * Pollution guard (codex HIGH-1)
 * ──────────────────────────────
 * On the CREATE path we ALWAYS isolate the video under a synthetic creator —
 * even for TikTok, whose permalink carries the real author handle. If we
 * find-or-created under the real handle, a paste of some popular creator's
 * clip would attach a PublicCreatorVideo to that creator's row, where it
 * could later be picked up by the popular-creator enrich / metric-refresh /
 * format-discovery surfaces (or surface in listPopularCreators if an admin
 * ever flags that creator). Those surfaces are gated on `isPopular` /
 * `popularNicheId`, which a synthetic creator never has — so keying every
 * pasted ref to a synthetic creator keeps manual refs fully out of the
 * trending/popular pipeline regardless of who the original author was.
 *
 * The synthetic handle is intentionally namespaced (`ref:<platform>:<id>`)
 * so it can never collide with a real scraped handle and is obvious in the
 * DB as an inline-reference placeholder. It's keyed on the platform video id
 * so it's stable across re-pastes: the (platform, username) unique constraint
 * keeps the find-or-create idempotent rather than spawning a new creator row
 * each time, and — because the username is identical for a short-link and a
 * canonical paste of the same video — collapses the short-link/canonical race
 * (codex LOW-5) onto a single creator + video row.
 *
 * NOTE: the library-HIT reuse path never calls this — a paste that matches an
 * existing PublicCreatorVideo / TrendVideo is resolved by findExistingReference
 * and returns before we ever create a creator. Referencing a real creator's
 * already-ingested video is fine; we only avoid *inserting* under one.
 */
export function deriveCreatorUsername(
  parsed: ParsedVideoUrl,
  platformVideoId: string,
): string {
  const idPart = platformVideoId.trim() || "unknown";
  return `ref:${parsed.platform.toLowerCase()}:${idPart}`;
}

/** Pull the `@username` author handle out of a TikTok permalink, sans `@`. */
function extractTikTokHandle(url: string): string | null {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/@([^/]+)\/video\/\d+/);
    if (m && m[1]) return m[1];
    return null;
  } catch {
    return null;
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Resolve a pasted URL into a library reference, scraping inline on a miss.
 *
 * Does NOT touch the post — the caller attaches the returned reference via
 * `linkReferenceVideo`. Throws:
 *   * InvalidReferenceUrlError — unparseable URL / IG without a shortcode.
 *   * ReferenceScrapeError — the scrape failed or returned no usable id.
 */
export async function resolvePublicCreatorVideoFromUrl(
  rawUrl: string,
): Promise<ResolvedReference> {
  const parsed = parseVideoUrl(rawUrl);
  if (!parsed) {
    throw new InvalidReferenceUrlError(
      "Unrecognized video URL. Paste a TikTok, Instagram, or YouTube link.",
    );
  }

  // The library check needs a concrete platformVideoId. TikTok short links
  // (vm./vt.) and any URL without an extractable id can only be resolved by
  // scraping, so skip the cheap lookup and go straight to the scrape path —
  // it returns the resolved id, after which the upsert dedupes anyway.
  if (parsed.platformVideoId) {
    const existing = await findExistingReference(
      toPrismaPlatform(parsed.platform),
      parsed.platformVideoId,
    );
    if (existing) return existing;
  }

  // ── Miss (or no id yet) → scrape once. ──
  let metadata;
  try {
    metadata = await fetchSingleVideo(rawUrl);
  } catch (err) {
    throw new ReferenceScrapeError(
      err instanceof Error
        ? err.message
        : "Could not fetch video metadata for that link.",
    );
  }

  const platformVideoId = metadata.platformVideoId ?? parsed.platformVideoId;
  if (!platformVideoId) {
    throw new ReferenceScrapeError(
      "Could not determine the video id for that link.",
    );
  }

  const prismaPlatform = toPrismaPlatform(metadata.platform);

  // A short link may have resolved to an id we already hold — re-check
  // before creating so the (creator, id) upsert isn't the only dedupe.
  if (!parsed.platformVideoId) {
    const existing = await findExistingReference(prismaPlatform, platformVideoId);
    if (existing) return existing;
  }

  // Find-or-create the creator. NEVER set isPopular / popular* — these
  // manual refs must not surface on the popular-creators / trending pages.
  const username = deriveCreatorUsername(parsed, platformVideoId);
  const creator = await prisma.publicCreator.upsert({
    where: { platform_username: { platform: prismaPlatform, username } },
    create: { platform: prismaPlatform, username },
    update: {},
    select: { id: true },
  });

  // Upsert the video — idempotent on (creatorId, platformVideoId) so a
  // double-paste updates the metrics in place instead of duplicating.
  const postUrl = metadata.platformVideoId
    ? canonicalPostUrl(parsed, metadata.platformVideoId)
    : parsed.normalizedUrl;

  // Mirror the (signed, soon-to-expire) IG/TikTok CDN thumbnail to durable
  // storage so a pasted reference's card stays renderable after the signature
  // expires. /api/proxy/thumbnail does NOT re-sign these, so a stored signed
  // URL renders blank once it expires. Skip re-mirroring when the URL is null
  // or already durable (no network). Best-effort: the mirror never throws and
  // reports `durable: false` (carrying the original URL) on any failure, so a
  // storage hiccup can never abort the reference resolution — the failure is
  // recorded as a null `thumbnailMirroredAt` rather than vanishing.
  const [thumbnail] = await mirrorThumbnails([
    { key: `reference-${platformVideoId}`, url: metadata.thumbnailUrl },
  ]);

  const video = await prisma.publicCreatorVideo.upsert({
    where: {
      creatorId_platformVideoId: {
        creatorId: creator.id,
        platformVideoId,
      },
    },
    create: {
      creatorId: creator.id,
      platformVideoId,
      caption: metadata.caption,
      ...thumbnailMirrorFields(thumbnail),
      // Phase-1 (fast path) enrichment scalars — `hook` + `format` are PURE
      // functions of the caption (no I/O, no provider, no cost), so there is
      // no reason to make this card wait up to 15 min for them. Create-branch
      // only: the background pass recomputes both from the TRANSCRIPT later,
      // and a re-paste must never clobber that better value with a
      // caption-derived guess. Does NOT set `enrichedAt` — the row still owes
      // a transcript + embedding and must stay claimable.
      ...fastFields({ caption: metadata.caption }),
      // No direct CDN URL from the single-video fetch — leave null. The
      // viewer falls back to the post-URL embed via the snapshot.
      mediaUrl: null,
      postUrl,
      viewCount: metadata.viewCount,
      likeCount: metadata.likeCount,
      commentCount: metadata.commentCount,
      // postedAt is a required DateTime — fall back to now() when the
      // scraper couldn't recover the original publish time.
      postedAt: metadata.postedAt ?? new Date(),
    },
    update: {
      caption: metadata.caption,
      ...thumbnailMirrorFields(thumbnail),
      viewCount: metadata.viewCount,
      likeCount: metadata.likeCount,
      commentCount: metadata.commentCount,
    },
    select: {
      id: true,
      enrichedAt: true,
      unEnrichable: true,
      postUrl: true,
      mediaUrl: true,
      mirroredVideoKey: true,
      videoMirrorAttemptedAt: true,
      videoMirrorWarmAttemptedAt: true,
    },
  });

  // ── Phase 2: automatic background enrichment ("from any source") ──────────
  //
  // THIS WAS THE ONE REAL PRODUCER GAP. A pasted reference link creates a
  // PublicCreatorVideo under a find-or-created creator that deliberately never
  // sets `isPopular` (see the module doc), and it is not campaign-linked
  // either — so it matches NEITHER arm of the recurring enrich poll's creator
  // scope in worker/popular-creator-enrich.ts. With nothing enqueueing it, a
  // pasted video could never be transcribed, embedded, or vector-indexed, ever
  // (1,231 such rows in production at the time of writing, 686 of which
  // already have a usable mediaUrl). The `videoIds` job branch bypasses that
  // scope filter, which makes this enqueue ONE path to enrichment for this row
  // — but, on its own, a ONE-SHOT path: nothing before FINDING 1's fix below
  // could ever re-reach this row a second time (a re-paste short-circuits on
  // findExistingReference above, before this code even runs again).
  //
  // Best-effort and non-blocking by construction: `enqueueAutoEnrich` never
  // throws and never waits longer than AUTO_ENRICH_ENQUEUE_TIMEOUT_MS, because
  // a Redis hiccup must not fail — or stall — a user's paste. Losing THIS
  // enqueue costs latency only, not correctness: the row stays
  // `enrichedAt = null`, and — FINDING 1 fix, post-#1103 repair — is
  // re-discovered and re-enqueued by the low-frequency repeatable stray sweep
  // (`lib/inspiration/auto-enrich-sweep.ts`, registered as
  // `STRAY_SWEEP_JOB_NAME` in worker/popular-creator-enrich.ts), which is the
  // thing that actually makes this safety net real. (The recurring 15-minute
  // poll and `scripts/backfill-auto-enrich.ts` do NOT cover this population —
  // the former by design, per its creator-scope comment; the latter because
  // it is a human-run CLI script wired into no worker, cron, or queue.)
  await enqueueAutoEnrich({
    jobName: "reference-enrich",
    logPrefix: "[reference-from-url]",
    jobIdPrefix: `reference-enrich-${prismaPlatform}-${platformVideoId}`,
    platform: prismaPlatform,
    videoIds: [video.id],
    // Re-paste of an already-finished (or terminally dead) row: nothing to do.
    // `undefined` (a partial select in a test double) reads as NOT resolved,
    // which is the safe direction — the worker's claim query re-checks
    // `enrichedAt IS NULL AND unEnrichable = false` and no-ops authoritatively.
    alreadyResolved: Boolean(video.enrichedAt) || Boolean(video.unEnrichable),
  });

  // Start the mirror at PASTE time rather than at PLAY time. This is the
  // highest-intent surface in the product — someone pasting a reference link
  // is usually watching it within seconds — so it buys most or all of the
  // ~10 s first-play resolve as head start.
  //
  // Deliberately on the LIVE queue at the INTERACTIVE tier, NOT the warm one:
  // pacing a video a user is actively waiting for behind the warm limiter, and
  // billing it to a tier that cuts off at 45% of the day, would be exactly
  // backwards. See warmMirrorPastedReference's doc.
  //
  // Never throws (enqueueVideoMirror races a 1s timeout and swallows errors),
  // and nothing below depends on it.
  await warmMirrorPastedReference(
    { ...video, platform: prismaPlatform },
    "PUBLIC_CREATOR_VIDEO",
  );

  return {
    type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
    referenceVideoId: video.id,
    created: true,
  };
}

/**
 * Look for an existing library row covering (platform, platformVideoId).
 * Prefers an existing PublicCreatorVideo; falls back to a TrendVideo so a
 * paste that matches the discovered corpus reuses it rather than creating a
 * duplicate creator row.
 */
async function findExistingReference(
  platform: Platform,
  platformVideoId: string,
): Promise<ResolvedReference | null> {
  // PublicCreatorVideo has no (platform, platformVideoId) index — it's keyed
  // on (creatorId, platformVideoId) — so match through the parent creator's
  // platform. platformVideoId is unique enough across creators in practice;
  // we still scope by platform to avoid a TikTok id colliding with an IG id.
  const pcv = await prisma.publicCreatorVideo.findFirst({
    where: { platformVideoId, creator: { platform } },
    select: { id: true },
  });
  if (pcv) {
    return {
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: pcv.id,
      created: false,
    };
  }

  const trend = await prisma.trendVideo.findUnique({
    where: { platform_platformVideoId: { platform, platformVideoId } },
    select: { id: true },
  });
  if (trend) {
    return {
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: trend.id,
      created: false,
    };
  }

  return null;
}

/**
 * Build a clean canonical post URL for the resolved video. For TikTok and
 * YouTube the normalized URL already points at the right video; for short
 * links we rebuild from the resolved id when possible.
 */
function canonicalPostUrl(
  parsed: ParsedVideoUrl,
  resolvedId: string,
): string {
  switch (parsed.platform) {
    case "YOUTUBE":
      return `https://www.youtube.com/watch?v=${resolvedId}`;
    case "TIKTOK": {
      const handle = extractTikTokHandle(parsed.normalizedUrl);
      return handle
        ? `https://www.tiktok.com/@${handle}/video/${resolvedId}`
        : parsed.normalizedUrl;
    }
    case "INSTAGRAM":
      return parsed.normalizedUrl;
  }
}
