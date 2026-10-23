/**
 * ROOT CAUSE #7 — AUTH CHECKED PER REQUEST, CACHING KEYED PER URL.
 *
 * A handler authenticates the caller correctly and then marks the response
 * cacheable. Those two facts do not compose: HTTP caches are keyed by URL (plus
 * `Vary`), and a session cookie is NOT part of that key. So the authorisation
 * runs once and the body is replayed to whoever asks next.
 *
 * Two distinct leaks, and `private` only stops one of them:
 *   - a SHARED cache (a CDN, a corporate proxy, Vercel's edge) stores the body
 *     and answers a later UNAUTHENTICATED request for the same URL — the origin
 *     session check never runs again. `private` forbids this;
 *   - the BROWSER's own cache replays one identity's body to the NEXT identity
 *     in the same browser. `private` does NOT stop this, because cookies are not
 *     in the cache key. Only `no-store` does.
 *
 * ⚠️ THE COMMENT THIS TEST REPLACED CLAIMED THE OPPOSITE. The
 * posting-consistency route said `private` "keeps it per-user (cookie-keyed)".
 * It does not, and a wrong comment asserting a security property is worse than
 * no comment: it is why View-as showed one member another member's heatmap for
 * five minutes at a time.
 *
 * So the rule this file enforces is per-route, not a blanket ban:
 *   - a per-user JSON BODY at a shared URL ⇒ `no-store`;
 *   - BYTES that are identical for every viewer but gated on who may see them
 *     (thumbnails, an owner-keyed video) ⇒ `private`, which keeps the browser
 *     cache those surfaces genuinely need while closing the shared-cache hole;
 *   - a genuinely public asset ⇒ leave `public` alone. That is why the sweep
 *     below keys off the presence of a SESSION GATE rather than banning the
 *     word.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

/** Every `Cache-Control` VALUE literal in a file. */
function cacheControlValues(src: string): string[] {
  const out: string[] = [];
  const re = /["']Cache-Control["']\s*[:,]\s*(`[^`]*`|"[^"]*"|'[^']*')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1].slice(1, -1));
  // `response.headers.set("Cache-Control", "...")` is matched by the same regex
  // because the separator class accepts a comma as well as a colon.
  return out;
}

/**
 * Does this module decide WHO is allowed to see the response? Anything that
 * resolves an identity counts — a cacheable response behind ANY of these is the
 * shape this test exists to catch.
 */
const SESSION_GATES = [
  "requireSession(",
  "getServerSession(",
  "requireOrgSession(",
  "getToken(",
  "requireAdmin(",
  "resolveViewer(",
];

function isSessionGated(src: string): boolean {
  return SESSION_GATES.some((needle) => src.includes(needle));
}

describe("session-gated routes are never stored by a shared cache", () => {
  const routes = execFileSync(
    "git",
    ["ls-files", "app/api/**/route.ts", "app/api/**/route.tsx"],
    { cwd: ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);

  it("finds the route files it is meant to police", () => {
    // A broken glob would make every assertion below vacuously pass.
    expect(routes.length).toBeGreaterThan(50);
    expect(routes).toContain("app/api/dashboard/posting-consistency/route.ts");
  });

  it("no session-gated route emits a `public` Cache-Control", () => {
    const offenders: string[] = [];
    for (const rel of routes) {
      const src = read(rel);
      if (!isSessionGated(src)) continue;
      for (const value of cacheControlValues(src)) {
        if (/\bpublic\b/.test(value)) offenders.push(`${rel} → ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("the three routes the cross-model audit named", () => {
  it("posting-consistency is no-store, because its URL is identical for every viewer", () => {
    const src = read("app/api/dashboard/posting-consistency/route.ts");
    expect(cacheControlValues(src)).toEqual(["no-store"]);
    // The false claim must not come back with it. (The corrected comment
    // QUOTES the old wording to explain it, so this matches the unquoted
    // assertion the code used to make.)
    expect(src).not.toMatch(/`private` keeps it per-user/);
  });

  it("videos/serve is private — the URL embeds the owner, so the browser cache is safe", () => {
    const src = read("app/api/videos/serve/route.ts");
    const values = cacheControlValues(src);
    expect(values).toContain("private, max-age=3600");
    expect(values.some((v) => /\bpublic\b/.test(v))).toBe(false);
  });

  it("the thumbnail image response is private — same bytes for all, not the same right to see them", () => {
    // The header lives in the shared helper, not in the route, so pin it there.
    const src = read("lib/platform-posts/thumbnail-heal.ts");
    const values = cacheControlValues(src);
    expect(values).toContain(
      "private, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400",
    );
    expect(values.some((v) => /\bpublic\b/.test(v))).toBe(false);
  });

  it("videos/[id]/thumb — the sibling found by sweeping for the same shape", () => {
    const src = read("app/api/videos/[id]/thumb/route.ts");
    expect(cacheControlValues(src)).toContain("private, max-age=86400");
  });
});

describe("genuinely public assets keep their public cache", () => {
  it("the allowlisted-CDN thumbnail proxy has no session gate and stays public", () => {
    const src = read("app/api/proxy/thumbnail/route.ts");
    expect(isSessionGated(src)).toBe(false);
    expect(cacheControlValues(src)).toContain(
      "public, max-age=3600, stale-while-revalidate=86400",
    );
  });

  it("a published portfolio is public by definition", () => {
    const src = read("app/api/portfolio/live/[publicId]/route.ts");
    expect(isSessionGated(src)).toBe(false);
    expect(cacheControlValues(src).join(" ")).toMatch(/\bpublic\b/);
  });
});
