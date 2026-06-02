/**
 * Thumbnail proxy helper — generates `/api/proxy/thumbnail?url=…` URLs for
 * Instagram/TikTok signed CDN thumbnails. Without the proxy, the signed URL
 * stored in the DB expires after a few hours and the UI renders a broken-image
 * icon. The proxy forwards bytes from a small allowlist of trusted CDNs and
 * adds a `Cache-Control` header so the browser/edge can cache them.
 *
 * Server-safe (pure string ops) — also imported by the proxy route itself for
 * allowlist parity, so any future host changes live in ONE file.
 */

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
  "media.rippleugc.com",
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
