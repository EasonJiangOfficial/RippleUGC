import { getPublicUrl } from "@/lib/storage";

/**
 * `getPublicUrl` that yields `null` instead of throwing.
 *
 * getPublicUrl's own contract already says "callers that must not 500 should
 * catch" — this is that catch, in one place, so every LIST-rendering read path
 * degrades a missing thumbnail to "no thumbnail" instead of failing the whole
 * response.
 *
 * It exists because it did not: /api/posts called getPublicUrl raw while
 * mapping planner rows, so ONE unresolvable thumbnail threw out of the `.map`
 * and 500'd the entire GET. Reproduced with S3_BUCKET_NAME unset —
 * `GET /api/posts 500`, the UI showing "Couldn't load your planner", the posts
 * sitting intact in the database. /api/campaigns survived the identical
 * condition in the same request because it routes through resolveDisplayImage,
 * which catches.
 *
 * ⚠️ This module imports `getPublicUrl` from `@/lib/storage` — the BARREL —
 * deliberately, and that is load-bearing rather than incidental. ~130 test
 * files do `vi.mock("@/lib/storage", () => ({ getPublicUrl: ... }))` to pin a
 * deterministic CDN URL. Importing from `@/lib/storage-url` instead (where
 * getPublicUrl is actually defined) silently escapes every one of those mocks:
 * the real function then runs with no env configured, returns null, and ~30
 * unrelated tests fail asserting a URL they used to get. Do not "tidy" this
 * import to point at the definition site.
 *
 * Deliberately NOT for publish/single-media paths: if a video URL cannot be
 * built, publishing must fail loudly rather than post without media.
 */
export function getPublicUrlSafe(path: string | null | undefined): string | null {
  if (!path) return null;
  try {
    return getPublicUrl(path);
  } catch {
    return null;
  }
}
