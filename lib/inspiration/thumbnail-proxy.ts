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
 * inputs (callers should render a placeholder). Non-allowlisted hosts are
 * returned UNCHANGED — the proxy will reject them at request time, but
 * pre-filtering here would silently hide e.g. test fixtures.
 *
 * The proxy URL is intentionally simple (`?url=<encoded>`) — no signed token,
 * because the only thing being protected is "is this host allowlisted", and
 * that check lives in the route itself.
 */
export function proxiedThumbUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  // Already proxied — don't double-wrap.
  if (trimmed.startsWith("/api/proxy/thumbnail?")) return trimmed;
  return `/api/proxy/thumbnail?url=${encodeURIComponent(trimmed)}`;
}
