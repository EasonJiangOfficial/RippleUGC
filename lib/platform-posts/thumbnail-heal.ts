/**
 * PlatformPost thumbnail SELF-HEAL-ON-VIEW (B4).
 *
 * TikTok `cover_image_url` and Instagram CDN thumbnail URLs are SIGNED and
 * EXPIRE within hours/days; the stored PlatformPost.mediaUrl then 403s and
 * the UI shows a broken image. This mirrors the proven /api/thumbnail
 * pattern (the inspiration/format self-heal route):
 *   1. Try the stored mediaUrl first (fast if still valid).
 *   2. On failure, re-fetch a FRESH thumbnail URL per platform:
 *        - TikTok    → free oEmbed (tiktok.com/oembed?url=<canonical URL> —
 *                      the canonical URL comes from the stored permalink (B3)
 *                      or the id+username construction).
 *        - Instagram → Graph media endpoint via the account's own token
 *                      (direct accounts), else free IG oEmbed via the app
 *                      token when a permalink is stored (PFM accounts).
 *        - YouTube   → deterministic i.ytimg.com URL (never expires).
 *        - Facebook  → no public recovery path; fails to the placeholder.
 *   3. PERSIST the fresh URL back to the row before returning the bytes.
 *   4. MIRROR the bytes we just fetched to our own storage and repoint the row
 *      at the durable URL, so the heal is permanent rather than a swap of one
 *      expiring URL for another.
 *
 * Step 4 REPLACES a previously-documented divergence from the format route
 * ("no durable byte mirror — every feed sync overwrites PlatformPost.mediaUrl
 * with the platform's latest CDN URL, so a mirrored copy would be clobbered on
 * the next sync pass anyway"). That premise no longer holds: the feed syncs
 * (lib/sync/instagram-sync.ts, tiktok-sync.ts, youtube-sync.ts and
 * lib/providers/post-for-me.ts) now mirror at ingest themselves, and the PFM
 * sync explicitly SKIPS overwriting a `mediaUrl` that is already ours. A
 * mirrored copy therefore survives the next sync pass, which turns this heal
 * from a per-view repair loop into a one-time fix.
 *
 * Rate-limit sanity:
 *   - IN-FLIGHT DEDUPE: concurrent heals for one post share one refresh
 *     promise (a grid of broken thumbnails must not fan out N oEmbed calls
 *     for the same post).
 *   - FAILURE CACHE: a failed heal is remembered in-memory for a few
 *     minutes; repeat views 404 instantly instead of hammering oEmbed.
 *   Both caches are per-process (serverless instance) — best-effort by
 *   design, same as the format route's behavior.
 *
 * AUTH IS THE CALLER'S JOB. This module never checks sessions — the brand
 * route (requireBrandSession + member-visibility) and the creator route
 * (ownership) gate access before calling in. Keep it that way.
 */
import axios, { type AxiosHeaderValue } from "axios";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { getPlatformPostUrl } from "@/lib/platform-display";
import { normalizeStoredMediaUrl } from "@/lib/storage-url";
import {
  mirrorThumbnails,
  mirrorThumbnailBytes,
} from "@/lib/inspiration/thumbnail-mirror";

const IG_GRAPH = "https://graph.instagram.com/v25.0";
const FB_GRAPH = "https://graph.facebook.com/v25.0";
const TIKTOK_OEMBED = "https://www.tiktok.com/oembed";

const FETCH_TIMEOUT_MS = 8_000;
const CACHE_SECONDS = 3600; // browser-cache healed images for 1 hour
/** How long a failed heal is negative-cached before oEmbed may be retried. */
export const HEAL_FAILURE_TTL_MS = 5 * 60 * 1000;

/** The PlatformPost fields the heal needs — routes select these for auth anyway. */
export interface HealablePost {
  id: string;
  platform: string;
  /** Platform-EXTERNAL post id (IG numeric media id, TikTok video id, …). */
  platformPostId: string;
  mediaUrl: string | null;
  permalinkUrl: string | null;
  account: {
    username: string;
    /** Provider routing — only META_DIRECT tokens are IG Graph tokens. */
    provider: string;
    /** AES-256-GCM-encrypted token (ConnectedAccount.accessToken). */
    accessToken: string | null;
  };
}

interface FreshThumbnail {
  thumbnailUrl: string;
  /** IG Graph also returns the canonical permalink — persisted as a bonus
   *  B3 heal for legacy rows with no stored permalink. */
  permalinkUrl?: string | null;
}

interface HealOutcome {
  data: ArrayBuffer;
  contentType: string;
}

// ── Per-process guards ───────────────────────────────────────────────────────

/** postId → in-flight refresh, so concurrent requests share ONE upstream call. */
const inFlightHeals = new Map<string, Promise<HealOutcome | null>>();
/** postId → epoch-ms until which heal attempts fail fast (negative cache). */
const healFailureUntil = new Map<string, number>();

/** Test-only: reset module-level caches between cases. */
export function __resetThumbnailHealStateForTests(): void {
  inFlightHeals.clear();
  healFailureUntil.clear();
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Narrow an axios response header value down to the `Content-Type` string we
 * actually want. Response `Content-Type` is always either a single string or
 * absent — never a number/boolean/array/AxiosHeaders instance in practice —
 * but axios's `AxiosHeaderValue` type is a union of all of those, so this
 * narrows explicitly rather than assuming the shape.
 */
function resolveContentType(value: AxiosHeaderValue | undefined): string {
  return typeof value === "string" ? value : "image/jpeg";
}

/** Fetch image bytes; null on any failure (expired signature, 4xx, timeout). */
async function fetchImage(url: string): Promise<HealOutcome | null> {
  try {
    const res = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: FETCH_TIMEOUT_MS,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      },
    });
    if (res.status === 200 && res.data) {
      return {
        data: res.data,
        contentType: resolveContentType(res.headers["content-type"]),
      };
    }
  } catch {
    // expired / blocked — caller decides the fallback
  }
  return null;
}

/** Decrypt the account token; null when absent or undecryptable (fail-soft). */
function decryptToken(accessToken: string | null): string | null {
  if (!accessToken) return null;
  try {
    return decrypt(accessToken);
  } catch {
    return null;
  }
}

/**
 * Per-platform fresh-thumbnail strategies. Free/owned endpoints ONLY — this
 * must never call paid scrapers (mirrors the format route's invariant).
 */
async function fetchFreshThumbnail(
  post: HealablePost,
): Promise<FreshThumbnail | null> {
  const platform = post.platform.toUpperCase();

  if (platform === "TIKTOK") {
    // oEmbed needs the CANONICAL video URL: stored permalink (B3) or the
    // id+username construction (TikTok URLs accept the numeric video id).
    const videoUrl = getPlatformPostUrl(
      "TIKTOK",
      post.platformPostId,
      post.account.username,
      post.permalinkUrl,
    );
    if (!videoUrl) return null;
    try {
      const res = await axios.get(TIKTOK_OEMBED, {
        params: { url: videoUrl },
        timeout: FETCH_TIMEOUT_MS,
      });
      const fresh: unknown = res.data?.thumbnail_url;
      return typeof fresh === "string" && fresh
        ? { thumbnailUrl: fresh }
        : null;
    } catch {
      return null;
    }
  }

  if (platform === "INSTAGRAM") {
    // Strategy 1 — the account's OWN Graph token (direct accounts): the
    // media endpoint takes the numeric media id straight, no permalink
    // needed, and returns a fresh permalink too (bonus B3 heal).
    if (post.account.provider === "META_DIRECT") {
      const token = decryptToken(post.account.accessToken);
      if (token) {
        try {
          const res = await axios.get(
            `${IG_GRAPH}/${encodeURIComponent(post.platformPostId)}`,
            {
              params: {
                fields: "thumbnail_url,media_url,permalink",
                access_token: token,
              },
              timeout: FETCH_TIMEOUT_MS,
            },
          );
          const fresh: unknown =
            res.data?.thumbnail_url ?? res.data?.media_url;
          if (typeof fresh === "string" && fresh) {
            const permalink: unknown = res.data?.permalink;
            return {
              thumbnailUrl: fresh,
              permalinkUrl:
                typeof permalink === "string" && permalink ? permalink : null,
            };
          }
        } catch {
          // token expired / media gone — fall through to oEmbed
        }
      }
    }
    // Strategy 2 — free IG oEmbed via the app token. Needs the canonical
    // post URL, so only rows with a stored permalink (B3) qualify.
    const postUrl = post.permalinkUrl;
    const appId = process.env.INSTAGRAM_APP_ID;
    const appSecret = process.env.INSTAGRAM_APP_SECRET;
    if (!postUrl || !appId || !appSecret) return null;
    try {
      const res = await axios.get(`${FB_GRAPH}/instagram_oembed`, {
        params: { url: postUrl, access_token: `${appId}|${appSecret}` },
        timeout: FETCH_TIMEOUT_MS,
      });
      const fresh: unknown = res.data?.thumbnail_url;
      return typeof fresh === "string" && fresh
        ? { thumbnailUrl: fresh }
        : null;
    } catch {
      return null;
    }
  }

  if (platform === "YOUTUBE") {
    // i.ytimg.com thumbnails are deterministic and never expire — a broken
    // stored URL just means a legacy/odd row; repoint at the canonical one.
    return {
      thumbnailUrl: `https://i.ytimg.com/vi/${encodeURIComponent(post.platformPostId)}/hqdefault.jpg`,
    };
  }

  // FACEBOOK (and anything unknown): no free public thumbnail recovery.
  return null;
}

/**
 * Refresh path: fetch a fresh URL, PERSIST it to the row (best-effort, never
 * blocks the response), then fetch its bytes. Null when anything fails —
 * the failure is negative-cached by the caller.
 */
async function refreshAndFetch(post: HealablePost): Promise<HealOutcome | null> {
  const fresh = await fetchFreshThumbnail(post);
  if (!fresh) return null;

  // Persist BEFORE the byte fetch (mirrors the format route): the row must
  // stop pointing at a known-dead URL even if this byte fetch hiccups.
  // `thumbnailMirroredAt: null` is the TRUTH at this instant — this url is a
  // fresh but still EPHEMERAL platform CDN url, so the row is a blank tile
  // waiting to happen until the durable mirror below lands.
  try {
    await prisma.platformPost.update({
      where: { id: post.id },
      data: {
        mediaUrl: fresh.thumbnailUrl,
        thumbnailMirroredAt: null,
        // Bonus B3 heal: only ever FILL a missing permalink (IG Graph path);
        // never overwrite a stored one from here.
        ...(fresh.permalinkUrl && !post.permalinkUrl
          ? { permalinkUrl: fresh.permalinkUrl }
          : {}),
      },
    });
  } catch {
    // best-effort — still serve the bytes
  }

  const outcome = await fetchImage(fresh.thumbnailUrl);

  // Durable mirror, from the bytes we JUST fetched — no second download.
  // Without this the heal only ever swapped one expiring url for another, so
  // the same post rotted again on the next signature expiry and needed
  // healing forever. This is the same `persistDurable` pattern the inspiration
  // heal core (lib/inspiration/heal-thumbnail.ts) already uses; PlatformPost
  // was the model it didn't cover. Best-effort — never blocks the response.
  if (outcome) {
    await persistDurableFromBytes(post.id, outcome.data, outcome.contentType);
  }

  return outcome;
}

/**
 * Mirror already-fetched thumbnail bytes to durable storage and repoint the
 * PlatformPost at the durable url. Never throws — a storage hiccup just leaves
 * the row on its (working, but expiring) platform url.
 */
async function persistDurableFromBytes(
  postId: string,
  data: ArrayBuffer,
  contentType: string,
): Promise<void> {
  try {
    const durable = await mirrorThumbnailBytes(
      postId,
      Buffer.from(data),
      contentType,
    );
    if (!durable) return;
    await prisma.platformPost
      .update({
        where: { id: postId },
        data: { mediaUrl: durable, thumbnailMirroredAt: new Date() },
      })
      .catch(() => {});
  } catch {
    /* best-effort — never block the image response */
  }
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Serve a (possibly healed) thumbnail for an ALREADY-AUTHORIZED PlatformPost.
 *
 * Success → image bytes with browser caching. Total failure → 404 with a
 * short-lived negative cache, so the client's <img> onError fires exactly
 * once more and swaps to the platform-icon placeholder (no retry loop).
 */
export async function servePlatformPostThumbnail(
  post: HealablePost,
): Promise<NextResponse> {
  // Negative cache: a recent failed heal fails fast — no CDN poke, no oEmbed.
  const failedUntil = healFailureUntil.get(post.id);
  if (failedUntil !== undefined && Date.now() < failedUntil) {
    return thumbnailUnavailable();
  }

  // 1. Stored URL first — fast path while the signature is still valid.
  //    Host-swapped onto the CDN when the row holds a bare-bucket S3 URL, so
  //    this fast path keeps working after the bucket stops allowing anonymous
  //    reads instead of falling through to the paid recovery ladder. No-ops
  //    when MEDIA_CDN_URL is unset. See lib/storage-url.ts.
  const storedMediaUrl = normalizeStoredMediaUrl(post.mediaUrl);
  if (storedMediaUrl) {
    const stored = await fetchImage(storedMediaUrl);
    if (stored) {
      healFailureUntil.delete(post.id);
      return imageResponse(stored);
    }
  }

  // 2. Expired/missing → refresh, deduped per post id. The promise is
  //    registered SYNCHRONOUSLY so concurrent requests share one upstream
  //    call; cleanup runs in finally before the result is consumed.
  let heal = inFlightHeals.get(post.id);
  if (!heal) {
    heal = refreshAndFetch(post).finally(() => {
      inFlightHeals.delete(post.id);
    });
    inFlightHeals.set(post.id, heal);
  }
  const outcome = await heal;

  if (!outcome) {
    healFailureUntil.set(post.id, Date.now() + HEAL_FAILURE_TTL_MS);
    return thumbnailUnavailable();
  }

  healFailureUntil.delete(post.id);
  return imageResponse(outcome);
}

/**
 * Resolve a PUBLICLY-FETCHABLE https thumbnail URL for an already-authorized
 * PlatformPost — for surfaces that hand a bare URL to an external fetcher
 * (Discord/Slack embeds) which cannot pass a session to the byte-serving
 * `/api/thumbnail` route. Prefers the stored `mediaUrl` when it still loads,
 * else recovers a fresh URL via the SAME free per-platform strategies and
 * best-effort persists it (self-heal, exactly like the view path). Returns null
 * when nothing loadable is found. NEVER throws (best-effort by contract).
 *
 * AUTH IS THE CALLER'S JOB — same contract as {@link servePlatformPostThumbnail}.
 */
export async function resolvePublicThumbnailUrl(
  post: HealablePost,
): Promise<string | null> {
  try {
    // 1. Stored URL first — return it only if it still loads (a dead signed
    //    CDN URL handed to Discord would just render an empty frame). The
    //    bare-bucket → CDN host swap happens BEFORE the probe, so the URL we
    //    hand to Discord is the one that survives the bucket lockdown, not the
    //    one that is about to start 403ing in Discord's own cache refetch.
    const storedMediaUrl = normalizeStoredMediaUrl(post.mediaUrl);
    if (storedMediaUrl && /^https:\/\//i.test(storedMediaUrl)) {
      const stored = await fetchImage(storedMediaUrl);
      if (stored) return storedMediaUrl;
    }

    // 2. Recover a fresh URL via the free per-platform strategies, MIRROR it
    //    onto our own storage, then persist it back to the row so the next
    //    view (and next alert) starts from a url that cannot expire at all.
    //    Mirroring matters extra here: the returned url is handed to Discord,
    //    which caches/re-fetches it long after a platform signature would
    //    have died. Best-effort — a mirror failure falls back to the fresh
    //    ephemeral url (still better than the dead stored one) and records
    //    itself as a null `thumbnailMirroredAt`.
    const fresh = await fetchFreshThumbnail(post);
    if (fresh?.thumbnailUrl && /^https:\/\//i.test(fresh.thumbnailUrl)) {
      const [mirrored] = await mirrorThumbnails([
        { key: post.id, url: fresh.thumbnailUrl },
      ]);
      const finalUrl = mirrored.url ?? fresh.thumbnailUrl;
      try {
        await prisma.platformPost.update({
          where: { id: post.id },
          data: {
            mediaUrl: finalUrl,
            thumbnailMirroredAt: mirrored.durable ? new Date() : null,
            ...(fresh.permalinkUrl && !post.permalinkUrl
              ? { permalinkUrl: fresh.permalinkUrl }
              : {}),
          },
        });
      } catch {
        // best-effort persist — still return the fresh URL
      }
      return finalUrl;
    }
    return null;
  } catch {
    return null;
  }
}

function imageResponse(outcome: HealOutcome): NextResponse {
  return new NextResponse(outcome.data, {
    headers: {
      "Content-Type": outcome.contentType,
      // `private`, NOT `public`: the BYTES are the same for everyone, but the
      // right to see them is not — every caller reaches this through
      // /api/thumbnail, which is session-gated and org-scoped
      // (`loadPlatformPost`). A shared cache storing this would answer a later,
      // unauthorised request for the same `?id=` straight from the edge, with
      // the session check never running. The browser cache stays, because it is
      // load-bearing: one inspiration page fans out to 100+ thumbnails and the
      // route's own 300/min limiter is sized on repeat views being cached.
      "Cache-Control": `private, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
    },
  });
}

function thumbnailUnavailable(): NextResponse {
  // 404 (not a pixel): the client <img> needs onError to fire so it can swap
  // to the platform-icon placeholder. Short browser cache keeps repeat
  // renders from re-hitting the route inside the negative-cache window.
  return NextResponse.json(
    { error: "Thumbnail unavailable" },
    { status: 404, headers: { "Cache-Control": "private, max-age=60" } },
  );
}
