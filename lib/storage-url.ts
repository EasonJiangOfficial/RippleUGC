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
 * True when `raw` is usable as the `MEDIA_CDN_URL` origin prefix.
 *
 * INCIDENT THIS EXISTS FOR (2026-07-18 → 2026-07-25): the Railway
 * Inspiration-Scraper service had `MEDIA_CDN_URL` set to the literal
 * 11-character string `[SENSITIVE]` — a redaction placeholder pasted where the
 * hostname belonged. `getMediaCdnOrigin` only checked TRUTHINESS, so the
 * placeholder passed and 1,018 of 15,610 `PublicCreatorVideo` rows were
 * persisted with a `thumbnailUrl` of
 * `[SENSITIVE]/inspiration/example-videos/<key>.jpg`. Those strings throw in
 * `new URL()`, so every downstream guard treated them as unservable, tiles fell
 * through to `/api/thumbnail`, and that fetch failed. Nothing logged; the
 * corruption was only found a WEEK later from a user screenshot.
 *
 * The rule: an absolute `http(s)` URL whose hostname contains a dot. That
 * rejects the placeholder (unparseable), a bare word like `mediacdn`
 * (unparseable — no scheme), an empty string (see `getMediaCdnOrigin`), a
 * non-web scheme (`ftp:`, `javascript:`, `s3:`), and a dotless host
 * (`https://localhost`, `https://media`) which no public media fetcher —
 * browser, Instagram, TikTok, CloudFront — can resolve anyway.
 *
 * A trailing slash is FINE and is stripped by `getMediaCdnOrigin`; a path
 * prefix (`https://media.rippleugc.com/assets`) is also fine.
 *
 * PURE — reads no env, so it is client-safe like the host predicates below.
 * Exported so tests and the env-consumer guard test can assert against the one
 * definition instead of re-implementing it.
 */
export function isValidMediaCdnOrigin(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname;
  if (!host) return false;
  return host.includes(".");
}

/**
 * The last invalid value already reported, so a hot loop (a 50-video creator
 * sync calls `getPublicUrl` once per thumbnail) emits ONE line per process
 * rather than thousands. A single slot rather than a Set: env vars don't
 * change mid-process, so at most one distinct bad value ever occurs — and a
 * bare `let` adds no import-time allocation to the client bundle this
 * dependency-free module can end up in (see CLIENT-BUNDLE SAFETY above).
 * Every fresh deploy/worker boot re-reports, which is what makes the
 * misconfiguration impossible to miss for a week.
 */
let reportedInvalidCdnValue: string | null = null;

/**
 * `MEDIA_CDN_URL` normalised to an origin with no trailing slash, or `null`
 * when it is unset/blank OR set to something that is not a usable origin.
 *
 * It is set on Vercel Production + Preview and on the Railway
 * Inspiration-Scraper and Scheduler-Poster services; it is NOT set on the
 * Railway Portfolio-builder service, on Vercel Development, or in local
 * `.env.local`. Callers must handle `null` rather than assume the CDN branch.
 *
 * ── IGNORE-AND-SHOUT vs. THROW, on an INVALID value ───────────────────────
 * A throw here would be SWALLOWED where it matters most: `getPublicUrl` is
 * called inside `mirrorThumbnailToStorage`'s own try/catch and inside
 * `mirrorThumbnailBytes`'s (lib/inspiration/thumbnail-mirror.ts). Both are
 * best-effort by contract, so a throw would be caught, downgraded to
 * `durable: false`, and the row would persist the EXPIRING platform URL
 * instead — trading one silent corruption for a different one. A throw would
 * also 500 the ~19 request-path callers (dashboard, posts, campaigns,
 * portfolio, review-link) that merely decorate a JSON response with a media
 * URL, taking the app DOWN rather than degrading it.
 *
 * Returning `null` instead routes `getPublicUrl` down its existing bucket
 * branch, which today produces a URL that genuinely resolves (see the bucket
 * note on `getPublicUrl`) and which `isDurableStorageHost` already accepts —
 * so a row written during a misconfiguration is correct-and-durable, not
 * poison.
 *
 * ONE honest caveat: `getPublicUrl`'s bucket branch throws when
 * `S3_BUCKET_NAME` is also unset. So in the (already broken) environment where
 * BOTH media vars are wrong, an invalid `MEDIA_CDN_URL` now surfaces as
 * `"S3_BUCKET_NAME env var is not configured"` rather than silently emitting
 * garbage. That is the SAME error such an environment already gets when
 * `MEDIA_CDN_URL` is simply unset, and every service that reaches
 * `getPublicUrl` after an upload necessarily has `S3_BUCKET_NAME` (uploadBuffer
 * requires it) — so this is a self-describing failure in a config that was
 * already broken, not a new one.
 *
 * Loudness is what actually closes the incident: `console.error` (not `warn`,
 * not silence) naming the variable, the bad value, and the fix.
 *
 * SERVER-ONLY (reads env). See the client-bundle note at the top of the file:
 * no client-imported module calls this — `lib/inspiration/thumbnail-proxy.ts`,
 * the one client-reachable importer of this file, takes only the pure
 * predicates — so the `console.error` below never runs in a browser.
 */
export function getMediaCdnOrigin(): string | null {
  const raw = process.env.MEDIA_CDN_URL?.trim();
  // Unset / blank is a SUPPORTED configuration (local dev, Portfolio-builder,
  // Vercel Development) — fall through to the bucket branch silently.
  if (!raw) return null;
  if (!isValidMediaCdnOrigin(raw)) {
    if (reportedInvalidCdnValue !== raw) {
      reportedInvalidCdnValue = raw;
      console.error(
        `[storage] MEDIA_CDN_URL is MISCONFIGURED: ${JSON.stringify(raw)} is not an ` +
          `absolute http(s) URL with a dotted hostname. IGNORING it and emitting ` +
          `direct S3 bucket URLs instead. Every media URL produced by this process ` +
          `until the variable is fixed will point at the bucket, not the CDN. ` +
          `Set MEDIA_CDN_URL to e.g. "https://media.rippleugc.com" on this service.`,
      );
    }
    return null;
  }
  return raw.replace(/\/+$/, "");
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
 * bucket URL when that env var is unset OR set to something unusable (see
 * `getMediaCdnOrigin`, which validates it and shouts).
 *
 * BUCKET ACCESS — TWO READINGS, BOTH LOAD-BEARING:
 *   2026-07-25: the bucket policy carried an UNCONDITIONAL public-read grant
 *     to `Principal: "*"`; 60/60 sampled objects answered 200 on the
 *     bare-bucket host with no credentials.
 *   2026-08-10 (verified live, read-only, session 019fde51): an
 *     UNAUTHENTICATED GET on a real object key returns HTTP 403. THE GRANT IS
 *     GONE, so the bare-bucket fallback below NO LONGER resolves anonymously
 *     in production.
 *
 * Two consequences, and the second is the one that bites:
 *   1. This fallback is no longer a safe degradation for anonymous readers —
 *      it is now effectively dev-only, and `MEDIA_CDN_URL` (CloudFront + OAC)
 *      is the path that works. `normalizeStoredMediaUrl` remains what keeps
 *      already-stored bare-bucket URLs fetchable.
 *   2. It is NOT locked down. All four PublicAccessBlock settings are still
 *      FALSE, so one policy edit re-opens every object in the bucket. Code
 *      that handles anything sensitive (see `lib/editor/tax-form-catalog.ts`)
 *      must still treat the KEY as the secret.
 *
 * Do not "simplify" this into either claim: not "the bucket is public" (it is
 * not, today) and not "the lockdown is done" (it is not — the block settings
 * are off). Both readings delete a real constraint.
 *
 * Throws when neither `MEDIA_CDN_URL` nor `S3_BUCKET_NAME` is usable; callers
 * that must not 500 should catch.
 */
export function getPublicUrl(path: string): string {
  const encodedPath = encodeObjectPath(path);
  // NEVER read process.env.MEDIA_CDN_URL directly here — go through
  // `getMediaCdnOrigin`, which validates it. A bare truthiness check on the
  // raw value is the exact line that corrupted 1,018 production rows.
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
