/**
 * Server-side inline-playback resolution for trending/popular inspiration
 * videos — the data layer behind `app/api/inspiration/video/[id]/play/route.ts`
 * and, transitively, `components/inspiration/InlineVideoPlayer.tsx`.
 *
 * The owner's ask: a trending/popular video must be PLAYABLE ON RIPPLEUGC —
 * no "View on Instagram/TikTok" link, no leaving the app. That requires an
 * actual playable CDN video URL, which is NOT what `TrendVideo.mediaUrl` /
 * `PublicCreatorVideo.mediaUrl` reliably contain:
 *
 *   - INSTAGRAM: `mediaUrl` is a signed CDN URL (video_versions[0].url) that
 *     EXPIRES within hours (same signed-URL problem as thumbnails — see
 *     lib/inspiration/heal-thumbnail.ts's module doc — except there is no free
 *     oEmbed recovery for VIDEO bytes, only the paid single-post RapidAPI
 *     re-scrape already built for transcript recovery
 *     (lib/inspiration/transcript-recovery.ts#recoverFreshMediaUrl)). A
 *     production sample of the 500 most-recent TrendVideo rows (2026-07-24)
 *     showed `mediaUrl` populated for 100% of Instagram rows but DEAD (HTTP
 *     403, or DNS failure on a retired CDN host) for every one HEAD-checked —
 *     confirming the stored value can't be served as-is; it must be re-
 *     resolved close to request time.
 *
 *   - TIKTOK: no scrape path anywhere in the codebase (lib/scrape/
 *     tiktok-inspiration.ts, lib/scrape/hashtag-discovery.ts) ever captures a
 *     playable CDN URL (no playAddr/downloadAddr extraction exists) — TikTok's
 *     oEmbed also never returns one. `PublicCreatorVideo.mediaUrl` is 0%
 *     populated for TikTok in the same sample; some legacy `TrendVideo` TikTok
 *     rows (36.5% in the sample) DO have `mediaUrl` set, but it is a byte-for-
 *     byte copy of `postUrl` (the tiktok.com PAGE url — confirmed via a direct
 *     row read and a HEAD check returning `text/html`), not media. There is
 *     also no TikTok analog of Instagram's single-post re-scrape
 *     (`recoverFreshMediaUrl` explicitly returns `unsupported` for any
 *     non-Instagram platform). TikTok inline playback is therefore an honest
 *     "not currently resolvable" gap, not a bug to paper over with a link out.
 *
 * Resolution order (cheapest first, to protect the RapidAPI budget — which has
 * hit 402/billing issues before):
 *   0. OUR OWN S3 MIRROR, when `row.mirroredVideoKey` is set: a presigned GET
 *      against bytes we already copied. Free, never expires, and the reason
 *      steps 1–2 are now the exception rather than the rule. The mirror is
 *      written lazily in the background on the FIRST successful play — see
 *      lib/inspiration/video-mirror.ts for the full design and
 *      `ResolvePlaybackDeps.presignMirroredVideo` below. A presign failure
 *      falls THROUGH to the steps below rather than failing playback.
 *   1. The stored `mediaUrl`, IF it looks like a real Instagram CDN URL (passes
 *      the same host allowlist the thumbnail proxy uses) AND a cheap HEAD probe
 *      says it's still alive right now. Free when it works.
 *   2. A fresh single-post RapidAPI re-scrape (Instagram only), persisted back
 *      so a later open within its lifetime can skip straight to step 1.
 *   3. `unsupported` (any non-Instagram platform) or `unavailable` (Instagram
 *      re-scrape failed / budget-exhausted / post gone) — the caller (the
 *      play route below, and transitively InlineVideoPlayer) degrades to a
 *      poster + retry state. For an INSTAGRAM caller that supplied a
 *      `postUrl` (VideoPreviewSlideout does), that degraded state ALSO
 *      offers an "Open on Instagram" fallback link — an `unavailable`
 *      Instagram result must not be a dead end now that the originating tile
 *      no longer links out on the working path (owner's ruling). This is
 *      NOT a general "the app never links out" guarantee: the browse-only
 *      Popular Creators / Trending Formats tiles gate on platform BEFORE
 *      ever reaching this function — only an INSTAGRAM tile calls this
 *      route at all, TIKTOK/YOUTUBE tiles link out directly from the tile
 *      instead (see PopularCreatorCard.tsx / TrendingFormatCard.tsx's
 *      VideoThumb docs) — so `unsupported` is reached in practice only via
 *      AddToPlannerSlideout's separate any-platform flow, which doesn't pass
 *      `postUrl` and keeps its plain poster+retry degrade unchanged.
 */
import {
  recoverFreshMediaUrl,
  type RecoverMediaUrlDeps,
} from "@/lib/inspiration/transcript-recovery";
import { isAllowlistedThumbnailHost } from "@/lib/inspiration/thumbnail-proxy";
import { createSignedDownloadUrl } from "@/lib/storage";

export interface PlaybackRow {
  readonly id: string;
  /** Platform enum value, e.g. "INSTAGRAM" | "TIKTOK". */
  readonly platform: string | null;
  readonly postUrl: string | null;
  readonly mediaUrl: string | null;
  readonly platformVideoId: string | null;
  /**
   * S3 object key of our durable mirror, or null/undefined when this row has
   * never been mirrored. Optional so existing callers/tests that predate the
   * mirror keep compiling and behave exactly as before (undefined => no
   * mirror => the original stored-then-rescrape order).
   */
  readonly mirroredVideoKey?: string | null;
}

export type PlaybackResolution =
  | {
      readonly status: "playable";
      readonly url: string;
      /**
       * "mirror"   — served from our own S3 copy (free, durable, no scrape).
       * "stored"   — the stored CDN URL was still alive (free, ephemeral).
       * "refreshed"— a paid RapidAPI single-post re-scrape produced it.
       *
       * The route uses this to decide whether a background mirror is worth
       * enqueuing: anything other than "mirror" means we are serving an
       * expiring URL that we would rather own a copy of.
       */
      readonly origin: "mirror" | "stored" | "refreshed";
    }
  | { readonly status: "unsupported"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

export interface ResolvePlaybackDeps {
  /** Injectable liveness probe. Default = a real HEAD fetch, 4s timeout. */
  probeAlive?: (url: string) => Promise<boolean>;
  /**
   * Mint a short-lived presigned GET for a mirrored object key. Default wires
   * to `lib/storage.ts#createSignedDownloadUrl` (1 hour). Injectable so tests
   * never construct an S3 client or touch the bucket.
   *
   * A presigned GET (rather than a public URL) keeps the play route's session
   * gate meaningful for re-hosted third-party video, and S3 serves HTTP Range
   * on it natively so `<video>` seeking works without any extra code.
   */
  presignMirroredVideo?: (key: string) => Promise<string>;
  /** Forwarded verbatim to `recoverFreshMediaUrl` (its scrapeInstagramPost /
   *  hasRapidApiKey / logger seams) so tests never touch the network. */
  recoveryDeps?: RecoverMediaUrlDeps;
  /** Best-effort persist of a freshly-resolved mediaUrl. Table-aware — the
   *  route wires this to `prisma.trendVideo.update` or
   *  `prisma.publicCreatorVideo.update` depending on the source model.
   *  Failures are swallowed: a failed cache-write must never fail playback. */
  persistMediaUrl?: (id: string, mediaUrl: string) => Promise<void>;
}

/** True when `url` is an absolute http(s) URL on the same CDN allowlist the
 *  thumbnail proxy trusts. Rejects the TikTok-page-URL anomaly (tiktok.com is
 *  not a CDN host) and anything malformed, as defense-in-depth — the platform
 *  gate below already excludes TikTok from this path entirely. */
function isPlayableStoredUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return isAllowlistedThumbnailHost(parsed.hostname);
}

async function defaultProbeAlive(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return false;
    const contentType = res.headers.get("content-type") ?? "";
    // A "successful" HEAD on the TikTok postUrl-as-mediaUrl anomaly (or any
    // page url that slipped in) returns text/html, not media — reject it.
    if (contentType.includes("text/html")) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a playable video URL for one inspiration row, or explain why it
 * can't be played right now. Never throws — every failure mode (network,
 * budget-exhausted, unsupported platform, dead post) resolves to a typed
 * `unsupported` / `unavailable` result so the route can respond cleanly.
 */
export async function resolvePlayableVideoUrl(
  row: PlaybackRow,
  deps: ResolvePlaybackDeps = {},
): Promise<PlaybackResolution> {
  const platform = (row.platform ?? "").toUpperCase();

  // No playable-media scrape/recovery path exists for anything but Instagram
  // today (see module doc). Fail honestly rather than serving a page URL.
  if (platform !== "INSTAGRAM") {
    return {
      status: "unsupported",
      reason: `no-playable-media-for-${platform || "unknown"}`,
    };
  }

  // Step 0 — our own durable mirror. Deliberately placed AFTER the platform
  // gate, not before it: a non-Instagram row must keep returning `unsupported`
  // even in the impossible case that it somehow carries a mirror key, so this
  // change cannot quietly open a TikTok playback path (nothing enqueues TikTok
  // mirrors, and this ordering means nothing could serve one either).
  if (row.mirroredVideoKey) {
    const presign = deps.presignMirroredVideo ?? ((key: string) => createSignedDownloadUrl(key));
    try {
      const signed = await presign(row.mirroredVideoKey);
      if (signed) {
        return { status: "playable", url: signed, origin: "mirror" };
      }
    } catch {
      // Presign failure (missing creds, S3 blip) must never be fatal: fall
      // through to the pre-existing stored-URL / re-scrape path so playback
      // degrades to exactly the behavior we had before mirroring existed.
    }
  }

  const probeAlive = deps.probeAlive ?? defaultProbeAlive;

  if (row.mediaUrl && isPlayableStoredUrl(row.mediaUrl) && (await probeAlive(row.mediaUrl))) {
    return { status: "playable", url: row.mediaUrl, origin: "stored" };
  }

  const recovery = await recoverFreshMediaUrl(
    {
      id: row.id,
      platform: row.platform,
      postUrl: row.postUrl,
      platformVideoId: row.platformVideoId,
    },
    deps.recoveryDeps ?? {},
  );

  if (recovery.status === "refreshed") {
    // The recovery transcript re-scrape returns whatever RapidAPI handed
    // back — same untrusted-origin shape as the stored `mediaUrl` above, so
    // it gets the identical host/protocol allowlist check before a <video>
    // is ever pointed at it. A refreshed URL that fails this is treated the
    // same as any other unresolvable playback: `unavailable`, never a
    // redirect to an unvetted host.
    if (isPlayableStoredUrl(recovery.mediaUrl)) {
      if (deps.persistMediaUrl) {
        await deps.persistMediaUrl(row.id, recovery.mediaUrl).catch(() => {
          // Best-effort cache write — a failure here only costs a future
          // re-scrape, never today's playback.
        });
      }
      return { status: "playable", url: recovery.mediaUrl, origin: "refreshed" };
    }
    return { status: "unavailable", reason: "refreshed-url-off-allowlist" };
  }

  if (recovery.status === "unsupported") {
    return { status: "unsupported", reason: recovery.reason };
  }

  // "dead" | "transient" — both mean "can't play it right now"; the caller's
  // poster+retry state doesn't need the finer distinction.
  return { status: "unavailable", reason: recovery.reason };
}
