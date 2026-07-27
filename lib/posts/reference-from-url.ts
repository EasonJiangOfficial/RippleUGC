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
 * trending surfaces. We never SET `isPopular` (or any popular-* field) on
 * the find-or-created PublicCreator, and we never write to TrendVideo. A
 * paste only ever *reads* TrendVideo (step 2) or *creates* a plain
 * PublicCreatorVideo (step 3).
 *
 * That guarantee used to rest entirely on this module's own restraint —
 * simply never writing `isPopular` here. It stopped being sufficient
 * 2026-07-26, when `isPopular` became a DERIVED column that OTHER code
 * (deriveAutoIsPopular / the daily reconcile pass) recomputes for every
 * PublicCreator row regardless of who created it or why: a `ref:` stub
 * defaults to `source: ADMIN`, and once ADMIN rows stopped being exempt from
 * the >=10k view-count bar, a stub that isolates one real high-view video
 * (exactly the case this module exists to handle) auto-promoted itself onto
 * Popular Creators despite never being WRITTEN `isPopular` here — 33 of 44
 * production `ref:` rows were found live `isPopular: true` this way. This
 * module's omission is now enforced STRUCTURALLY instead: `isPlaceholderHandle`
 * (lib/inspiration/placeholder-handle.ts) recognizes the `ref:` prefix minted
 * below, and `deriveAutoIsPopular` treats that as its highest-precedence rung
 * — a data-integrity fact about the row, not a curation choice this module (or
 * an admin override) could accidentally or deliberately undo. See that
 * function's PRECEDENCE doc in lib/inspiration/popular-view-threshold.ts.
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
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";
import { extractTikTokHandle } from "@/lib/platform-display";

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
 * Derive a SYNTHETIC PublicCreator username for a *newly created*
 * (library-miss) pasted video whose REAL author handle could not be
 * recovered from the scrape. This is now a FALLBACK, not the always-taken
 * path — see {@link resolvePublicCreatorVideoFromUrl}, which prefers the
 * video's real author handle whenever `fetchSingleVideo` recovers one.
 *
 * Pollution guard (codex HIGH-1) — historical, now structural
 * ─────────────────────────────────────────────────────────────
 * Until 2026-07-26 the CREATE path ALWAYS isolated the pasted video under a
 * synthetic creator — even for TikTok, whose permalink carries the real
 * author handle — specifically so a paste of some popular creator's clip
 * could never attach a PublicCreatorVideo to that creator's row (which could
 * later be picked up by the popular-creator enrich / metric-refresh /
 * format-discovery surfaces). That guarantee is no longer achieved by
 * ALWAYS minting a synthetic handle: `resolvePublicCreatorVideoFromUrl` now
 * prefers the video's REAL author handle whenever `fetchSingleVideo` can
 * recover one (Instagram's `/post?url=` `owner`, TikTok's permalink
 * `@handle`) — a resolved paste is INTENDED to behave like any other corpus
 * row from here on, including becoming eligible for the same >=10k
 * auto-promotion every other creator gets (owner ruling, 2026-07-26). The
 * isolation guarantee that used to rest on "this row's handle is synthetic"
 * now rests STRUCTURALLY on rung 0 of `deriveAutoIsPopular`
 * (lib/inspiration/popular-view-threshold.ts) for the residual case this
 * function still covers: a video whose author genuinely cannot be recovered
 * (the Instagram fetch didn't surface an `owner`, or a TikTok short link
 * with no `@handle` in the URL). That row still gets the
 * `ref:<platform>:<id>` synthetic handle below, and `isPlaceholderHandle` +
 * rung 0 keep it off Popular Creators forever regardless of view count — see
 * that function's PRECEDENCE doc in lib/inspiration/popular-view-threshold.ts.
 * (`scripts/repair-ref-placeholder-creators.ts` retroactively resolves the
 * `ref:` rows this function minted before this fix landed.)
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

  // Find-or-create the creator. We still never WRITE isPopular / popular*
  // here — but as of 2026-07-26 that omission alone is no longer what keeps
  // an UNRESOLVED row off Popular Creators. isPopular is now DERIVED
  // elsewhere (deriveAutoIsPopular) for every PublicCreator regardless of
  // provenance; a synthetic `ref:` username is structurally ineligible there
  // (rung 0) — see the module docstring above and popular-view-threshold.ts's
  // PRECEDENCE doc.
  //
  // 2026-07-26: prefer the video's REAL author handle when the scrape
  // recovered one — Instagram's `/post?url=` `owner`, or TikTok's permalink
  // `@handle` (see fetch-single-video.ts's SingleVideoAuthor). A resolved
  // paste finds-or-creates under THAT handle and is intentionally treated
  // like any other corpus row from here on (including normal auto-promotion
  // eligibility) — deriveCreatorUsername's synthetic `ref:` handle is now
  // only the fallback for the residual case where no real handle is
  // recoverable at all.
  const authorUsername = metadata.author?.username?.trim();
  const hasRealHandle = Boolean(authorUsername) && !isPlaceholderHandle(authorUsername);
  const username = hasRealHandle
    ? authorUsername!
    : deriveCreatorUsername(parsed, platformVideoId);

  // Only fill displayName/profilePicUrl/igUserId when we actually have a
  // value — the `update` branch must never clobber an existing non-null
  // value with null (a sibling fix elsewhere is closing the general
  // displayName gap and must not be stomped by this path).
  const creatorCreateData: {
    platform: Platform;
    username: string;
    displayName?: string;
    profilePicUrl?: string;
    igUserId?: string;
    igUserIdResolvedAt?: Date;
  } = { platform: prismaPlatform, username };
  const creatorUpdateData: {
    displayName?: string;
    profilePicUrl?: string;
    igUserId?: string;
    igUserIdResolvedAt?: Date;
  } = {};

  if (hasRealHandle) {
    const displayName = metadata.author?.displayName?.trim();
    if (displayName) {
      creatorCreateData.displayName = displayName;
      creatorUpdateData.displayName = displayName;
    }
    const profilePicUrl = metadata.author?.profilePicUrl?.trim();
    if (profilePicUrl) {
      creatorCreateData.profilePicUrl = profilePicUrl;
      creatorUpdateData.profilePicUrl = profilePicUrl;
    }
    // igUserId is Instagram-only (see PublicCreator.igUserId's schema doc) —
    // caches the numeric user id resolveInstagramUserId would otherwise
    // spend a billed /id?username= call to recover.
    const platformUserId = metadata.author?.platformUserId?.trim();
    if (platformUserId && prismaPlatform === Platform.INSTAGRAM) {
      const resolvedAt = new Date();
      creatorCreateData.igUserId = platformUserId;
      creatorCreateData.igUserIdResolvedAt = resolvedAt;
      creatorUpdateData.igUserId = platformUserId;
      creatorUpdateData.igUserIdResolvedAt = resolvedAt;
    }
  }

  const creator = await prisma.publicCreator.upsert({
    where: { platform_username: { platform: prismaPlatform, username } },
    create: creatorCreateData,
    update: creatorUpdateData,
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
    select: { id: true },
  });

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
