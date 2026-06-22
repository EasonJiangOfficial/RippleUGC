/**
 * Canonical absolute base URL for links rendered into emails (and any other
 * context that builds a user-facing link outside an HTTP request).
 *
 * Resolution order:
 *   1. NEXT_PUBLIC_APP_URL  — set on Vercel (the Next.js app)
 *   2. NEXTAUTH_URL         — set on the app + (some) Railway worker replicas
 *   3. hardcoded production canonical host (the critical safety net)
 *
 * Why the hardcoded fallback is mandatory, not cosmetic:
 * post-publish / failure / token / roadmap emails are sent by the Railway
 * WORKER (worker/index.ts), which runs on MULTIPLE replicas (Scheduler-Poster,
 * Inspiration-Scraper, prepost-warmup). Not every replica has the URL env vars
 * set, so a missing var used to yield an EMPTY base → a relative href like
 * `/api/posts/<id>/retry-link?token=…`. Apple Mail rewrites a scheme-less href
 * to `x-webdoc://<uuid>/…`, which opens nothing — that is the "the page doesn't
 * exist" / broken retry-button report. A link in an email MUST always be
 * absolute regardless of which process/replica rendered it.
 *
 * Returns an absolute origin with NO trailing slash, so callers compose
 * `${appUrl()}/posts/123` cleanly.
 */
const FALLBACK_APP_URL = "https://www.rippleugc.com";

export function appUrl(): string {
  // `||` (not `??`) so an empty-string env var falls through to the next source
  // rather than producing a relative link.
  const raw =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXTAUTH_URL ||
    FALLBACK_APP_URL;
  return raw.replace(/\/+$/, "");
}
