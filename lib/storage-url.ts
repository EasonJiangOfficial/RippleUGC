/**
 * Storage URL construction + classification — the PURE half of `lib/storage.ts`.
 *
 * ── WHY THIS FILE EXISTS SEPARATELY ───────────────────────────────────────
 * `lib/storage.ts` imports `@aws-sdk/client-s3` at module top level, which
 * makes it unusable from two places that nevertheless need to know how a
 * storage URL is shaped:
 *
 *   1. `app/api/videos/serve/route.ts` runs on the **Edge runtime**. The AWS
 *      SDK hard-depends on Node built-ins that do not exist there
 *      (`@smithy/node-http-handler` → `node:https`/`node:http2`/`node:stream`,
 *      `@smithy/util-body-length-node` → `node:fs`, `@smithy/hash-node` →
 *      `crypto`). Importing `lib/storage` from an edge route fails the build.
 *   2. `lib/inspiration/thumbnail-proxy.ts` is imported by `"use client"`
 *      components, and `package.json` declares no `sideEffects: false`, so an
 *      import of `lib/storage` could not be tree-shaken and would ship the S3
 *      client to the browser.
 *
 * Both previously coped by DUPLICATING the host literals. This module is the
 * single source of truth instead: it has **zero imports**, so it is safe on
 * Node, on Edge, and in a browser bundle.
 *
 * ── CLIENT-BUNDLE SAFETY ──────────────────────────────────────────────────
 * The env-reading functions (`getMediaCdnOrigin`, `getPublicUrl`,
 * `normalizeStoredMediaUrl`) must only ever be called SERVER-SIDE. Next.js
 * does not inline non-`NEXT_PUBLIC_` env vars into client bundles, so in a
 * browser `process.env.MEDIA_CDN_URL` is `undefined` — calling them during
 * hydration would produce a different result than the SSR pass did and cause a
 * hydration mismatch. The pure predicates below (`isMediaCdnHost`,
 * `isS3StorageHost`, `isDurableStorageHost`) read no env and ARE client-safe;
 * they are what `thumbnail-proxy.ts` imports.
 */

/**
 * The CloudFront host that fronts the media bucket in production
 * (`MEDIA_CDN_URL = https://media.rippleugc.com`).
 *
 * Hardcoded ON PURPOSE rather than derived from `process.env.MEDIA_CDN_URL`:
 * the host predicates below are used in client bundles, where that env var is
 * not available. It is a public hostname, not a secret. If the CDN host ever
 * changes, this constant is the ONE place to update — every guard in the app
 * now routes through it.
 */
export const MEDIA_CDN_HOST = "media.rippleugc.com";

/**
 * `MEDIA_CDN_URL` normalised to an origin with no trailing slash, or `null`
 * when it is unset/blank.
 *
 * It is set on Vercel Production + Preview and on the Railway
 * Inspiration-Scraper and Scheduler-Poster services; it is NOT set on the
 * Railway Portfolio-builder service, on Vercel Development, or in local
 * `.env.local`. Callers must handle `null` rather than assume the CDN branch.
 */
export function getMediaCdnOrigin(): string | null {
  const raw = process.env.MEDIA_CDN_URL?.trim().replace(/\/+$/, "");
  return raw && raw.length > 0 ? raw : null;
}

/**
 * Percent-encode each path SEGMENT so an object key with spaces, `?`, `#`,
 * `&`, etc. produces a VALID URL. Drive imports key the object by filename
 * (e.g. "lowkey both??.mp4"), so without this the URL ends up as
 * ".../lowkey both??.mp4" — the raw space + `?` make it malformed and
 * Post for Me's media fetcher rejects it ("All media failed to process").
 * The S3 object key keeps the raw characters; only the URL is encoded, and
 * S3/CloudFront decode it back to the key. Slashes stay literal (segment
 * separators); encodeURIComponent handles the rest.
 */
function encodeObjectPath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

/**
 * Public read URL for a storage key.
 *
 * Prefers `MEDIA_CDN_URL` (CloudFront, which reaches the bucket through an
 * Origin Access Control grant and therefore keeps working after the bucket
 * stops allowing anonymous reads). Falls back to the virtual-hosted bare
 * bucket URL only when that env var is unset — a fallback that depends on the
 * bucket being anonymously readable and is therefore DEV-ONLY going forward.
 *
 * Throws when neither `MEDIA_CDN_URL` nor `S3_BUCKET_NAME` is configured;
 * callers that must not 500 should catch.
 */
export function getPublicUrl(path: string): string {
  const encodedPath = encodeObjectPath(path);
  const cdn = getMediaCdnOrigin();
  if (cdn) {
    return `${cdn}/${encodedPath}`;
  }
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  if (!bucket) throw new Error("S3_BUCKET_NAME env var is not configured");
  const region = process.env.AWS_REGION ?? "us-east-1";
  return `https://${bucket}.s3.${region}.amazonaws.com/${encodedPath}`;
}

/** Exact-match the CDN host. A subdomain is NOT something we ever emit. */
export function isMediaCdnHost(host: string): boolean {
  return host.toLowerCase() === MEDIA_CDN_HOST;
}

/**
 * Any AWS S3 host — virtual-hosted (`<bucket>.s3.<region>.amazonaws.com`) and
 * path-style (`s3.<region>.amazonaws.com`). `getPublicUrl` only emits the
 * former, but accept both so manually-seeded S3 URLs classify the same way.
 */
export function isS3StorageHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "amazonaws.com" || h.endsWith(".amazonaws.com");
}

/**
 * Hosts `getPublicUrl` can emit — storage WE own, whose objects are written
 * once and never expire. "Durable" is about the OBJECT's lifetime, not about
 * whether an anonymous reader can currently GET it: a bare-bucket URL stays
 * durable even after the bucket blocks public access, it just stops being
 * *fetchable without help*. Use `normalizeStoredMediaUrl` for that half.
 */
export function isDurableStorageHost(host: string): boolean {
  return isMediaCdnHost(host) || isS3StorageHost(host);
}

/**
 * The virtual-hosted bare-bucket host `getPublicUrl` emits when
 * `MEDIA_CDN_URL` is unset. Deliberately NARROWER than `isS3StorageHost`:
 * only this shape is safe to host-swap onto the CDN, because only this shape
 * is guaranteed to carry the bucket's own key as its path.
 *
 * Kept byte-identical to `BARE_HOST_RE` in
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` so the runtime rewrite and the
 * one-off data rewrite can never disagree about which rows they cover.
 */
const BARE_BUCKET_HOST_RE = /^[a-z0-9.\-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i;

/** True when `url` is a bare virtual-hosted bucket URL (unsigned). */
export function isBareBucketUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (!BARE_BUCKET_HOST_RE.test(parsed.hostname)) return false;
  // A presigned URL authenticates via SigV4 and is unaffected by removing
  // public read; host-swapping it onto the CDN would strip the signature.
  return !parsed.searchParams.has("X-Amz-Signature");
}

/**
 * Rewrite a PERSISTED bare-bucket URL onto the CDN host, leaving everything
 * else untouched.
 *
 * WHY AT RUNTIME, not only in the data migration: thousands of rows written
 * while `MEDIA_CDN_URL` was unset still hold bare-bucket URLs, and every one
 * of them 403s the moment the bucket stops allowing anonymous reads. The
 * one-off rewrite (`scripts/rewrite-bare-s3-urls-to-cdn.ts`) fixes the stored
 * values; this fixes the READ, so no code path depends on that script having
 * run first — and so a row written by an environment that still lacks
 * `MEDIA_CDN_URL` is healed on the way out anyway.
 *
 * Only the HOST changes. The path is copied verbatim because `getPublicUrl`
 * already percent-encoded it, and CloudFront fronts the SAME bucket with the
 * SAME keys via its OAC grant (verified: 50/50 sampled bare-bucket keys across
 * the `inspiration/`, `thumbs/` and `<userId>/` prefixes answer 200 on the CDN
 * host).
 *
 * No-ops — returning the input unchanged — when `MEDIA_CDN_URL` is unset, so
 * local dev and the Portfolio-builder service keep their current behaviour
 * instead of being handed a host they have no configuration for.
 *
 * SERVER-ONLY (reads env). See the client-bundle note at the top of the file.
 */
export function normalizeStoredMediaUrl(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (!isBareBucketUrl(trimmed)) return trimmed;
  const cdn = getMediaCdnOrigin();
  if (!cdn) return trimmed;
  const parsed = new URL(trimmed);
  return `${cdn}${parsed.pathname}${parsed.search}${parsed.hash}`;
}
