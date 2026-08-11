/**
 * A thumbnail that cannot be resolved must never take down a list response.
 *
 * ═══ THE BUG, REPRODUCED ═══════════════════════════════════════════════════
 * `getPublicUrl` throws when neither MEDIA_CDN_URL nor S3_BUCKET_NAME is
 * usable — its own docblock says so, and adds "callers that must not 500
 * should catch". /api/posts did not catch. It called getPublicUrl raw while
 * mapping EVERY planner row, so one unresolvable thumbnail threw out of the
 * `.map` and failed the whole GET:
 *
 *   GET /api/posts            -> 500   (S3_BUCKET_NAME unset)
 *   Error: S3_BUCKET_NAME env var is not configured
 *       at getPublicUrl (lib/storage-url.ts:217)
 *       at app/api/posts/route.ts:983
 *
 * The user saw "Couldn't load your planner" with their posts sitting intact in
 * the database. /api/campaigns hit the IDENTICAL condition in the same request
 * and returned 200, because it routes through resolveDisplayImage, which
 * catches — which is what made the asymmetry obvious.
 *
 * Fixed by `getPublicUrlSafe`. This pins both halves: the helper's behaviour,
 * and the fact that the list routes actually use it.
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPublicUrl } from "@/lib/storage-url";
import { getPublicUrlSafe } from "@/lib/media/safe-url";

const ENV_KEYS = ["MEDIA_CDN_URL", "S3_BUCKET_NAME"] as const;
const saved: Record<string, string | undefined> = {};

function clearStorageEnv() {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
}

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("getPublicUrlSafe", () => {
  it("returns null where getPublicUrl throws (the whole point)", () => {
    clearStorageEnv();
    // Precondition: the raw helper really does throw here. If it ever stops,
    // the safe variant is pointless and this file should be revisited.
    expect(() => getPublicUrl("videos/x/thumb.jpg")).toThrow();
    expect(getPublicUrlSafe("videos/x/thumb.jpg")).toBeNull();
  });

  it("returns null for empty input without touching the environment", () => {
    expect(getPublicUrlSafe(null)).toBeNull();
    expect(getPublicUrlSafe(undefined)).toBeNull();
    expect(getPublicUrlSafe("")).toBeNull();
  });

  it("still produces a URL when the environment IS configured", () => {
    // Guards against "make it null-safe" degrading into "always null".
    clearStorageEnv();
    process.env.S3_BUCKET_NAME = "example-bucket";
    const url = getPublicUrlSafe("videos/x/thumb.jpg");
    expect(url).toContain("example-bucket");
    expect(url).toContain("videos/x/thumb.jpg");
  });
});

describe("list-render routes do not use the throwing variant for thumbnails", () => {
  // These three map over MANY rows. One bad row must degrade to "no
  // thumbnail", never fail the response.
  const LIST_ROUTES = [
    "app/api/posts/route.ts",
    "app/api/dashboard/route.ts",
    "app/api/campaigns/[id]/route.ts",
  ];

  for (const route of LIST_ROUTES) {
    it(`${route} resolves thumbnails safely`, () => {
      const src = readFileSync(join(process.cwd(), route), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      // No raw getPublicUrl( on a thumbnailPath anywhere in the file.
      expect(src).not.toMatch(/[^e]getPublicUrl\([^)]*thumbnailPath/);
      expect(src).toMatch(/getPublicUrlSafe\([^)]*thumbnailPath/);
    });
  }
});
