/**
 * Thumbnail proxy helper — generates `/api/proxy/thumbnail?url=…` URLs for
 * Instagram/TikTok signed CDN thumbnails. Without the proxy, the signed URL
 * stored in the DB expires after a few hours and the UI renders a broken-image
 * icon. The proxy forwards bytes from a small allowlist of trusted CDNs and
 * adds a `Cache-Control` header so the browser/edge can cache them.
 *
 * Server-safe (pure string ops) — also imported by the proxy route itself for
 * allowlist parity, so any future host changes live in ONE file.
 *
 * Imports ONLY the dependency-free `@/lib/storage-url`, never `@/lib/storage`:
 * this file is pulled into `"use client"` components (PopularCreatorCard,
 * TrendingFormatCard, CitationCard, …) and `package.json` declares no
 * `sideEffects: false`, so an AWS-SDK import here could not be tree-shaken and
 * would ship the S3 client to the browser. Only the ENV-FREE predicates are
 * used below, for the same reason.
 */
import { isDurableStorageHost, MEDIA_CDN_HOST } from "@/lib/storage-url";

/**
 * Hosts whose images we are willing to re-serve. Subdomains are matched via
 * `endsWith` so e.g. `scontent-iad3-2.cdninstagram.com` resolves through the
 * `.cdninstagram.com` entry. Be conservative: every host here is a public,
 * static-media CDN — no general-purpose hosts like `s3.amazonaws.com`.
 */
export const THUMBNAIL_HOST_ALLOWLIST: readonly string[] = [
  // Ripple-owned CDN. Admin-curated TrendingFormat example videos and any
  // other internally-stored thumbnails live behind this domain (Supabase
  // Storage public bucket aliased through the rippleugc.com zone). Must
  // be allowed first so admin-managed content always renders.
  MEDIA_CDN_HOST,
  "rippleugc.com",
  "cdninstagram.com",
  "scontent.cdninstagram.com",
  "instagram.facebook.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  // Additional TikTok/ByteDance CDN zones — TikTok serves thumbnails from a
  // rotating set of regional and legacy hosts, so an IG-style scrape can hand
  // back any of these. Without them the proxy 400s and the card goes blank.
  "tiktokcdn-eu.com",
  "byteoversea.com",
  "ibyteimg.com",
  "tiktokv.com",
  "muscdn.com",
  "googleusercontent.com",
  "fbcdn.net",
  // Supabase Storage direct host. The proxy still validates each redirect
  // hop and rejects off-allowlist hosts.
  "supabase.co",
  "supabase.in",
];

/**
 * True when `urlHost` is exactly an allowlisted host OR a subdomain of one.
 * Case-insensitive. Used by both the helper and the proxy route.
 */
export function isAllowlistedThumbnailHost(urlHost: string): boolean {
  const host = urlHost.toLowerCase();
  return THUMBNAIL_HOST_ALLOWLIST.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}

/**
 * True when `url` lives on durable storage we own AND is a host the browser is
 * already trusted to load directly (see `THUMBNAIL_HOST_ALLOWLIST`).
 *
 * Both halves are required, and they do NOT fully overlap:
 *
 *  - `media.rippleugc.com` is durable AND allowlisted → direct-servable. This
 *    is what `getPublicUrl` emits in production (MEDIA_CDN_URL is set), so it
 *    covers effectively every already-mirrored row.
 *  - a raw `<bucket>.s3.<region>.amazonaws.com` URL is durable but is
 *    deliberately NOT on the allowlist (see the note there about
 *    general-purpose hosts), so it is never handed straight to a browser.
 *
 *    ⚠️ CORRECTION (2026-07-25): an earlier version of this comment claimed the
 *    bucket was "locked to no public access behind CloudFront OAC, so handing
 *    such a URL to a browser could 403". That was FALSE as written — the bucket
 *    policy carries an unconditional `Allow s3:GetObject` to `Principal: "*"`,
 *    all four public-access-block flags are `false`, and sampled objects return
 *    200 on the bare host today. The real justification is FORWARD-looking and
 *    still holds: that anonymous grant is scheduled for removal, at which point
 *    every bare-bucket URL 403s, and CloudFront (OAC) becomes the only read
 *    path that survives. So we refuse to hand a browser a URL whose continued
 *    readability we are actively planning to revoke — and, because
 *    `getPublicUrl` only emits that host when MEDIA_CDN_URL is unset, a row
 *    holding one also tells us nothing about whether the CDN is reachable from
 *    the environment that wrote it.
 *
 *    Server-side readers do NOT have to settle for this: they call
 *    `normalizeStoredMediaUrl` (lib/storage-url.ts) to host-swap such a URL
 *    onto the CDN before fetching it. This helper cannot, because it also runs
 *    inside `"use client"` components where `MEDIA_CDN_URL` is undefined and an
 *    env-dependent result would differ between the SSR pass and hydration.
 *    Those rows therefore keep the healing proxy, which IS server-side.
 *
 * Taking the INTERSECTION means we never point a browser at a host we have not
 * already decided to trust, and never at an object it may not be allowed to
 * read. Widening it is a deliberate act: add the host to the allowlist.
 */
export function isDirectServableThumbnailUrl(
  url: string | null | undefined,
): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Relative / malformed — not something we can serve straight from a CDN.
    return false;
  }
  // https only: a durable http:// URL would trip mixed-content blocking.
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return isDurableStorageHost(host) && isAllowlistedThumbnailHost(host);
}

/**
 * Wrap a raw thumbnail URL with the proxy. Returns `null` for null/empty
 * inputs (callers should render a placeholder).
 *
 * Behavior, in order:
 *  - null/empty                                  → null
 *  - already a /api/proxy/thumbnail URL          → return as-is (no double-wrap)
 *  - relative path / data: / blob: / non-http(s) → return unchanged (no wrap)
 *  - absolute http(s) URL on the allowlist       → wrap with /api/proxy/thumbnail?url=…
 *  - absolute http(s) URL OFF the allowlist      → return unchanged (callers
 *    can still render it as-is from a trusted local source; the proxy would
 *    have rejected it with 400, breaking the image silently)
 *
 * The previous version wrapped everything blindly, so any image whose host
 * wasn't on the allowlist (including relative paths and test fixtures) hit
 * the proxy and got a 400 — rendering a broken image. The proxy route's
 * allowlist check is still the source of truth; this helper just avoids
 * sending it requests it will reject.
 */
/**
 * Source model an inspiration thumbnail id belongs to. Kept here (rather than
 * importing from videos-list) so this server-safe, dependency-free helper file
 * has no Prisma/import side effects. Must stay in lockstep with THREE peers:
 *   - `InspirationVideoType` in lib/inspiration/videos-list.ts (picker wire
 *     shape — TREND_VIDEO / PUBLIC_CREATOR_VIDEO only),
 *   - `AskCitationSource` in lib/inspiration/ask.ts (citation DTO — all three),
 *   - `ThumbnailSource` in app/api/thumbnail/route.ts (the route that resolves
 *     each value to its Prisma model — all three).
 */
export type SelfHealingThumbSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  // A creator's own published PlatformPost — used by the community Top-videos +
  // leaderboard, whose IG/TikTok `mediaUrl` thumbnails are ephemeral signed CDN
  // URLs that expire. The route heals PlatformPost.mediaUrl like the others.
  | "PLATFORM_POST";

/**
 * Build the SELF-HEALING thumbnail URL for an inspiration row:
 * `/api/thumbnail?id=<id>&type=<type>`.
 *
 * Unlike `proxiedThumbUrl` (which points at the `/api/proxy/thumbnail` byte
 * forwarder that does NOT re-sign or mirror — so an already-expired stored URL
 * stays broken through it), the `/api/thumbnail` route fetches the stored URL,
 * recovers a fresh one via Instagram oEmbed when it has expired, and mirrors
 * the bytes to durable storage (media.rippleugc.com), repointing the row so it
 * never blanks again. That makes it the correct path for Instagram/TikTok CDN
 * thumbnails whose signed URLs expire within hours.
 *
 * Returns null when `rawThumbnailUrl` is null/empty so callers can render a
 * "no preview" placeholder instead of an endpoint that only ever returns a 1x1
 * pixel.
 *
 * FAST PATH: a row whose stored URL is ALREADY on our own durable storage has
 * nothing left to heal, so it is returned VERBATIM and the browser fetches it
 * straight from the CDN. Routing it through `/api/thumbnail` cost a full
 * serverless invocation per tile — `requireSession()` (auth + a DB round trip),
 * `checkRateLimit()` (a cross-cloud Redis EVAL), a Prisma `findUnique`, and
 * then re-streaming bytes we already own — purely to hand back the same image
 * the CDN would have served. On a grid where the large majority of rows are
 * already mirrored that is the dominant cost of "thumbnails take a while to
 * load in", and it also let one slow tile consume the per-user rate-limit
 * budget that the still-expiring tiles actually need.
 *
 * The heal path is preserved for exactly the rows that need it: anything
 * ephemeral (signed IG/TikTok CDN URLs), anything not yet mirrored, and any
 * durable-but-not-browser-trusted host (see `isDirectServableThumbnailUrl`).
 */
export function selfHealingThumbUrl(
  id: string,
  type: SelfHealingThumbSource,
  rawThumbnailUrl: string | null | undefined,
): string | null {
  if (!rawThumbnailUrl) return null;
  const trimmed = rawThumbnailUrl.trim();
  if (!trimmed) return null;
  if (isDirectServableThumbnailUrl(trimmed)) return trimmed;
  return `/api/thumbnail?id=${encodeURIComponent(id)}&type=${type}`;
}

/**
 * Build the PUBLIC marketplace self-heal thumbnail URL for a creator's
 * published video: `/api/marketplace/thumbnail?postId=<id>`.
 *
 * Unlike `selfHealingThumbUrl` (which points at the session-gated
 * `/api/thumbnail`), this endpoint is UNAUTHENTICATED — the creator profile
 * page is public — and scoped server-side to marketplace-visible creators. It
 * heals + durably mirrors the PlatformPost's expiring IG/TikTok thumbnail so
 * public "Trending now" / "Top performing" tiles never blank out.
 *
 * Returns null when there is no stored media so callers render a platform-glyph
 * placeholder instead of hitting the endpoint for nothing.
 */
export function marketplaceThumbUrl(
  postId: string,
  rawMediaUrl: string | null | undefined,
): string | null {
  if (!rawMediaUrl || !rawMediaUrl.trim()) return null;
  return `/api/marketplace/thumbnail?postId=${encodeURIComponent(postId)}`;
}

/**
 * True when an <img> pointed at /api/thumbnail actually loaded the route's
 * TERMINAL placeholder: total recovery failure answers HTTP 200 with a
 * transparent 1×1 GIF (so feeds never show the browser's broken-image
 * glyph). A successful 200 means onError never fires — callers must check
 * this in onLoad and flip to their own placeholder when it returns true.
 */
export function loadedTerminalThumbPixel(img: HTMLImageElement): boolean {
  return img.naturalWidth <= 1 && img.naturalHeight <= 1;
}

export function proxiedThumbUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  // Already proxied — don't double-wrap.
  if (trimmed.startsWith("/api/proxy/thumbnail?")) return trimmed;
  // Only wrap absolute http(s) URLs that are actually on the allowlist.
  // Anything else (relative, data:, blob:, off-allowlist host) is returned
  // unchanged so the browser can render it directly.
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Relative or otherwise non-absolute — leave it alone.
    return trimmed;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return trimmed;
  }
  if (!isAllowlistedThumbnailHost(parsed.hostname)) {
    return trimmed;
  }
  return `/api/proxy/thumbnail?url=${encodeURIComponent(trimmed)}`;
}
