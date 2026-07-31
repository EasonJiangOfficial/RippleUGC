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
 * That guarantee briefly stopped resting on this module's own restraint.
 * When `isPopular` became a DERIVED column recomputed for every row by the
 * daily reconcile pass, a `ref:` stub — which defaults to `source: ADMIN` and
 * isolates one real, often high-view video — promoted ITSELF onto Popular
 * Creators without this module ever writing the column: 33 of 44 production
 * `ref:` rows were found live `isPopular: true` that way. The owner then
 * reversed view-based promotion entirely (2026-07-26), so `deriveAutoIsPopular`
 * now reads `promotedByAdmin` and nothing else, and that specific escape route
 * is closed for every row, placeholder or not.
 *
 * Two guards remain, because "nothing auto-promotes" is not the same as "a
 * broken card can never appear":
 *   - `listPopularCreators` (lib/inspiration/popular-creators.ts) filters
 *     `ref:` handles out of the public page outright, so neither a not-yet-
 *     reconciled legacy row nor an admin's stray click on the review queue can
 *     put a dead profile link in front of a user.
 *   - The real fix is upstream, below: a pasted reference now finds-or-creates
 *     under the video's REAL author handle whenever the scrape recovers one,
 *     so new `ref:` stubs are only minted when no author is recoverable at all.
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
  InstagramMetadataUnavailableError,
  type ParsedVideoUrl,
  type VideoPlatform,
} from "@/lib/scrape/fetch-single-video";
import {
  canonicalPostUrlCandidates,
  mediaKeyFromUrl,
} from "@/lib/inspiration/media-key";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { classifyScrapeError } from "@/lib/scrape/scrape-alert-severity";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";
import { extractTikTokHandle } from "@/lib/platform-display";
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
 * Derive a SYNTHETIC PublicCreator username for a *newly created*
 * (library-miss) pasted video whose REAL author handle could not be
 * recovered from the scrape. This is now a FALLBACK, not the always-taken
 * path — see {@link resolvePublicCreatorVideoFromUrl}, which prefers the
 * video's real author handle whenever `fetchSingleVideo` recovers one.
 *
 * Pollution guard (codex HIGH-1) — why it no longer needs to be universal
 * ────────────────────────────────────────────────────────────────────────
 * Until 2026-07-26 the CREATE path ALWAYS isolated the pasted video under a
 * synthetic creator — even for TikTok, whose permalink carries the real
 * author handle — specifically so a paste of some popular creator's clip
 * could never attach a PublicCreatorVideo to that creator's row (which could
 * later be picked up by the popular-creator enrich / metric-refresh /
 * format-discovery surfaces). The cost of that blanket rule was the bug this
 * change fixes: every paste minted a handle-less stub whose Creator Card
 * links to a profile that 404s.
 *
 * What made the blanket rule affordable to drop is that popularity is no
 * longer inferable from corpus membership. `deriveAutoIsPopular` now returns
 * true for `promotedByAdmin` and nothing else (owner ruling 2026-07-26 killed
 * the >=10k view bar), so attaching a pasted video to a real creator's row
 * cannot promote that creator — an admin has to click. The enrich /
 * metric-refresh surfaces the guard was really protecting are all gated on
 * `isPopular` / `popularNicheId`, which that click alone controls.
 *
 * This function therefore now covers only the residual case: a video whose
 * author genuinely cannot be recovered (the Instagram fetch surfaced no
 * `owner`, or a TikTok short link with no `@handle` in the URL). Those rows
 * still get the `ref:<platform>:<id>` handle below, and
 * `listPopularCreators` filters them off the public page outright so a dead
 * profile link can never render. (`scripts/repair-ref-placeholder-creators.ts`
 * retroactively resolves the `ref:` rows minted before this fix landed.)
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
      parsed.platform,
      parsed.platformVideoId,
      parsed.normalizedUrl,
    );
    if (existing) return existing;
  }

  // ── Miss (or no id yet) → scrape once. ──
  let metadata;
  try {
    metadata = await fetchSingleVideo(rawUrl);
  } catch (err) {
    // Until 2026-07-30 this path recorded NOTHING — no alert, no
    // console.error — so a provider outage was invisible until a user
    // complained, and diagnosing it meant spending a metered call to
    // reproduce. Fire-and-forget, deduped per (platform, mode).
    await reportReferenceScrapeFailure(parsed, err);
    throw new ReferenceScrapeError(userFacingScrapeMessage(err));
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
    const existing = await findExistingReference(
      metadata.platform,
      platformVideoId,
      parsed.normalizedUrl,
    );
    if (existing) return existing;
  }

  // Find-or-create the creator. We still never WRITE isPopular / popular*
  // here, and under the admin-only promotion rule (deriveAutoIsPopular reads
  // `promotedByAdmin` and nothing else) no downstream pass can set it either
  // — becoming popular now takes an explicit admin click, never a view count.
  //
  // Prefer the video's REAL author handle when the scrape recovered one —
  // Instagram's `/post?url=` `owner`, or TikTok's permalink `@handle` (see
  // fetch-single-video.ts's SingleVideoAuthor). A resolved paste finds-or-
  // creates under THAT handle and behaves like any other corpus row from here
  // on; deriveCreatorUsername's synthetic `ref:` handle is now only the
  // fallback for the residual case where no real handle is recoverable at all.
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
 * Look for an existing library row covering this video, cheapest rung first.
 * Prefers an existing PublicCreatorVideo; falls back to a TrendVideo so a
 * paste that matches the discovered corpus reuses it rather than creating a
 * duplicate creator row.
 *
 * ─── Why there is a SECOND rung (the Instagram id-space bug) ────────────────
 * Rung 1 matches on the `platformVideoId` COLUMN. For TikTok that is exactly
 * right: TikTok's id is the same number in the URL and in the row.
 *
 * For Instagram the two id spaces DO NOT MEET. A pasted IG link yields the
 * **shortcode** (`parseVideoUrl`'s `/(reel|reels|p|tv)/([\w-]+)` capture, e.g.
 * `DVg3qhmDzH4`), while the library stores IG rows under the **numeric media
 * pk** (`igMediaIdOf`, lib/scrape/instagram-inspiration.ts, e.g.
 * `3900557621921709539`). A production count taken 2026-07-29:
 *
 *     PublicCreatorVideo INSTAGRAM: numeric-pk 11,754 / non-numeric 55
 *     TrendVideo         INSTAGRAM: numeric-pk  2,562 / non-numeric 55
 *     PublicCreatorVideo TIKTOK:    numeric     3,255 / non-numeric  0
 *
 * So rung 1 could never match ~99.5% of the Instagram library, and EVERY IG
 * paste — including one for a video we already hold, already mirrored and
 * already transcribed — fell through to a live, metered, fallback-less
 * RapidAPI scrape. Rung 2 closes that: the shortcode IS present in `postUrl`
 * on 100% of those rows (11,809/11,809 sampled), and both tables carry
 * `@@index([postUrl])`.
 *
 * CORRECTNESS BEFORE COST. Rung 2 is an EXACT `postUrl IN (…)` over a closed
 * candidate set, then re-verified by re-normalizing the matched row's OWN
 * postUrl — see canonicalPostUrlCandidates. A substring/`contains` match would
 * be both a full table scan and, far worse, WRONG: `/reel/ABC` is a substring
 * of `/reel/ABCDEF`, and attaching someone else's video to a user's post is a
 * much bigger failure than paying for a scrape we didn't need.
 */
async function findExistingReference(
  platform: VideoPlatform,
  platformVideoId: string,
  normalizedUrl: string,
): Promise<ResolvedReference | null> {
  const prismaPlatform = toPrismaPlatform(platform);

  // ── Rung 1: the platformVideoId column ──
  // PublicCreatorVideo has no (platform, platformVideoId) index — it's keyed
  // on (creatorId, platformVideoId) — so match through the parent creator's
  // platform. platformVideoId is unique enough across creators in practice;
  // we still scope by platform to avoid a TikTok id colliding with an IG id.
  const pcv = await prisma.publicCreatorVideo.findFirst({
    where: { platformVideoId, creator: { platform: prismaPlatform } },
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
    where: {
      platform_platformVideoId: { platform: prismaPlatform, platformVideoId },
    },
    select: { id: true },
  });
  if (trend) {
    return {
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: trend.id,
      created: false,
    };
  }

  // ── Rung 2: normalized URL identity (indexed, exact, then verified) ──
  return findExistingReferenceByUrl(
    prismaPlatform,
    platform,
    platformVideoId,
    normalizedUrl,
  );
}

/**
 * Rung 2 of {@link findExistingReference} — match on the row's `postUrl`
 * rather than its `platformVideoId` column.
 *
 * Bounded by construction: at most 8 exact string literals (4 IG path kinds ×
 * trailing-slash) against an indexed column, `take: 5` per table, two queries,
 * and only ever on the path that was otherwise about to buy a scrape.
 *
 * Returns null rather than guessing whenever the URL can't be safely keyed
 * (`mediaKeyFromUrl` rejects leaked numeric pks, truncated ids, and malformed
 * YouTube ids) — a miss costs one redundant scrape, a false match corrupts a
 * user's post.
 */
async function findExistingReferenceByUrl(
  prismaPlatform: Platform,
  platform: VideoPlatform,
  platformVideoId: string,
  normalizedUrl: string,
): Promise<ResolvedReference | null> {
  const candidates = canonicalPostUrlCandidates(
    platform,
    platformVideoId,
    normalizedUrl,
  );
  if (candidates.length === 0) return null;

  // The authoritative identity for this request. Derived through the SAME
  // guard-carrying function every candidate row is re-checked with, so the
  // comparison below is apples-to-apples.
  const requestedKey = mediaKeyFromUrl(candidates[0]);
  if (requestedKey === null) return null;

  const [pcvRows, trendRows] = await Promise.all([
    prisma.publicCreatorVideo.findMany({
      where: {
        postUrl: { in: candidates },
        creator: { platform: prismaPlatform },
      },
      select: { id: true, postUrl: true },
      take: 5,
    }),
    prisma.trendVideo.findMany({
      where: { postUrl: { in: candidates }, platform: prismaPlatform },
      select: { id: true, postUrl: true },
      take: 5,
    }),
  ]);

  // Re-normalization is the authority; the IN list was only a cheap filter.
  const verify = (row: { id: string; postUrl: string }): boolean =>
    mediaKeyFromUrl(row.postUrl)?.key === requestedKey.key;

  const pcvHit = pcvRows.find(verify);
  if (pcvHit) {
    return {
      type: ReferenceVideoType.PUBLIC_CREATOR_VIDEO,
      referenceVideoId: pcvHit.id,
      created: false,
    };
  }

  const trendHit = trendRows.find(verify);
  if (trendHit) {
    return {
      type: ReferenceVideoType.TREND_VIDEO,
      referenceVideoId: trendHit.id,
      created: false,
    };
  }

  return null;
}

// ─── Failure reporting + user-facing copy ───────────────────────────────────

/**
 * Translate a scrape failure into something a creator can act on.
 *
 * The default (`err.message`) is preserved for TikTok / YouTube and for
 * genuinely unexpected errors. The two overrides exist because their native
 * messages describe OUR vendor relationship, not the user's link:
 *   - {@link InstagramMetadataUnavailableError} carries purpose-built per-mode
 *     copy (see INSTAGRAM_FAILURE_COPY) whose retry advice is only present
 *     where retrying can actually work.
 *   - {@link Looter2BudgetExhaustedError} names our internal daily spend gate.
 *     A creator neither caused it nor can clear it; they just need to know the
 *     link is fine and to come back later.
 */
function userFacingScrapeMessage(err: unknown): string {
  if (err instanceof InstagramMetadataUnavailableError) return err.userMessage;
  if (err instanceof Looter2BudgetExhaustedError) {
    return (
      "We've hit today's limit for looking up videos. Your link is fine — " +
      "try attaching it again later."
    );
  }
  return err instanceof Error
    ? err.message
    : "Could not fetch video metadata for that link.";
}

/**
 * Record ONE alert for a failed paste-and-attach, so "is this a 402, a dead
 * endpoint, or a dead post?" is answerable from the alert feed instead of by
 * spending a metered call to reproduce it.
 *
 * NOT one alert per paste. `recordAlert` fingerprints on
 * (source, code, entityType, entityId), and entityId here is
 * `<platform>:<mode>` — never the URL — so a provider outage collapses into a
 * single row with a rising occurrenceCount no matter how many users paste how
 * many different links. The URL is kept in `context` for triage only.
 *
 * Severity comes from `classifyScrapeError`, the same classifier the scrape
 * worker uses, so a 402 files as SCRAPE_PROVIDER_PAYMENT_REQUIRED / ERROR
 * (owner action) and a 429 as SCRAPE_RATE_LIMITED / WARN — the distinction
 * that this endpoint's untyped `/post` failures made impossible until now.
 * A confirmed-gone post is NOT an operational problem, so it stays WARN and
 * never pages anyone.
 *
 * Never throws: a telemetry failure must not turn a 422 into a 500.
 */
async function reportReferenceScrapeFailure(
  parsed: ParsedVideoUrl,
  err: unknown,
): Promise<void> {
  try {
    const mode =
      err instanceof InstagramMetadataUnavailableError
        ? err.mode
        : err instanceof Looter2BudgetExhaustedError
          ? "our-daily-budget"
          : "unclassified";
    const classified = classifyScrapeError(err);
    const isGone =
      err instanceof InstagramMetadataUnavailableError &&
      err.mode === "post-gone";

    console.error(
      `[reference-from-url] scrape failed platform=${parsed.platform} ` +
        `mode=${mode} url=${parsed.normalizedUrl}: ` +
        (err instanceof InstagramMetadataUnavailableError
          ? err.diagnostic
          : err instanceof Error
            ? err.message
            : String(err)),
    );

    await recordAlert({
      severity: classified?.severity ?? (isGone ? "WARN" : "ERROR"),
      source: ALERT_SOURCES.API_REFERENCE_ATTACH,
      code: classified?.code ?? ALERT_CODES.SCRAPE_FAILED,
      message: `Reference attach failed for ${parsed.platform} (${mode})`,
      error: err,
      entityType: "reference-attach",
      entityId: `${parsed.platform}:${mode}`,
      context: {
        platform: parsed.platform,
        mode,
        url: parsed.normalizedUrl,
        diagnostic:
          err instanceof InstagramMetadataUnavailableError
            ? err.diagnostic
            : undefined,
      },
    });
  } catch {
    // Telemetry is best-effort — the caller's 422 is the real answer.
  }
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
