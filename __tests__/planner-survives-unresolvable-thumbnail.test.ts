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

describe("per-row read paths degrade instead of failing the whole response", () => {
  // Each of these resolves media ONCE PER ROW while building a list. A raw
  // getPublicUrl there means one bad row takes the entire response down —
  // the planner bug, which was NOT unique to the planner: the marketplace
  // directory had the identical shape (one creator whose avatar is a bare
  // storage path would fail the whole listing).
  const PER_ROW_SITES = [
    "app/api/posts/route.ts",
    "app/api/dashboard/route.ts",
    "app/api/campaigns/[id]/route.ts",
    "lib/marketplace/profile.ts",
    "lib/editor/videos.ts",
    "lib/planner/viewer-projection.ts",
  ];

  const codeOf = (f: string) =>
    readFileSync(join(process.cwd(), f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

  for (const site of PER_ROW_SITES) {
    it(`${site} resolves media safely`, () => {
      const src = codeOf(site);
      // No raw call at all — the safe variant is the only way media is
      // resolved in these files. `[^e]` keeps getPublicUrlSafe from matching.
      expect(src).not.toMatch(/[^e]getPublicUrl\(/);
      expect(src).toMatch(/getPublicUrlSafe\(/);
    });
  }

  it("the helper is imported from the MOCKED barrel, not the definition site", () => {
    // Load-bearing: ~130 test files vi.mock("@/lib/storage"). Pointing
    // lib/media/safe-url.ts at "@/lib/storage-url" instead silently escapes
    // every one of them — the real function then runs with no env, returns
    // null, and ~30 unrelated tests fail asserting a URL. Learned the hard way.
    const helper = codeOf("lib/media/safe-url.ts");
    expect(helper).toContain('from "@/lib/storage"');
    expect(helper).not.toContain('from "@/lib/storage-url"');
  });

  it("publish paths still THROW — they must fail loudly, not post without media", () => {
    // The safe variant must never spread into publishing. Posting a video
    // with a null URL is worse than refusing to post.
    for (const publishPath of ["lib/posting/youtube.ts", "lib/posts/retry-publish.ts"]) {
      expect(codeOf(publishPath)).not.toMatch(/getPublicUrlSafe\(/);
    }
  });
});

