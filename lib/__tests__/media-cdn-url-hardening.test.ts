/**
 * REGRESSION SUITE for the 2026-07-18 → 2026-07-25 `MEDIA_CDN_URL` incident.
 *
 * WHAT HAPPENED: the Railway Inspiration-Scraper service had `MEDIA_CDN_URL`
 * set to the literal 11-character string `[SENSITIVE]` — a redaction
 * placeholder pasted where the hostname belonged. `getMediaCdnOrigin`
 * (lib/storage-url.ts, re-exported from lib/storage.ts) checked only
 * TRUTHINESS (`if (cdn) return \`${cdn}/${encodedPath}\``), so the placeholder
 * passed and 1,018 of 15,610 `PublicCreatorVideo` rows were persisted with a
 * `thumbnailUrl` of `[SENSITIVE]/inspiration/example-videos/<key>.jpg`. Those
 * strings throw in `new URL()`, so `isDirectServableThumbnailUrl` returned
 * false, every tile fell through to `/api/thumbnail`, that fetch failed, and
 * the inspiration page rendered placeholders. Nothing logged. The corruption
 * was found a WEEK later from a user screenshot.
 *
 * The tests below are organised as the three things that must never regress:
 *   1. VALIDATION — the placeholder, a bare word, an empty string, a non-web
 *      scheme, and a dotless host are all rejected; a real host (with or
 *      without a trailing slash) is accepted.
 *   2. OUTPUT SAFETY — `getPublicUrl` NEVER emits a string that fails to
 *      parse, for ANY env value, and never lets a rejected value into the
 *      output. This is the property that kills a reintroduced bare truthiness
 *      check behaviourally, independent of how the code is written.
 *   3. LOUDNESS — a misconfiguration produces a `console.error` naming the
 *      variable. Silence is what turned a one-day bug into a one-week one.
 *
 * Plus TWO structural guards (bottom):
 *   A. no code may read `process.env.MEDIA_CDN_URL` and concatenate it without
 *      validation;
 *   B. no code may CONSTRUCT a bare-bucket URL outside a reviewed allowlist.
 *
 * ── WHY GUARD B WAS ADDED (2026-07-26) ────────────────────────────────────
 * `scripts/s3-cdn-rewrite-plan.ts` told readers that this file "catches that
 * pattern repo-wide", where "that pattern" is a truthiness fallback such as
 * `process.env.MEDIA_CDN_URL?.trim() || "https://…"`. That claim was WIDER
 * than guard A actually is. Guard A catches a new FILE that reads the env var;
 * it does not catch a truthiness fallback reintroduced INSIDE one of the four
 * files already on the allowlist, and it says nothing at all about code that
 * assembles `https://${bucket}.s3.${region}.amazonaws.com/…` by hand without
 * ever touching `MEDIA_CDN_URL`.
 *
 * That second shape is the one that matters for the pending S3 lockdown (#56).
 * Once the bucket's anonymous-read grant is removed, EVERY bare-bucket URL
 * 403s. `getPublicUrl`'s documented fallback branch is the ONE place allowed to
 * emit that host, because `normalizeStoredMediaUrl` and the read-side proxies
 * are built around exactly that one producer. A second, unreviewed producer
 * would be invisible to all of them.
 *
 * Guard B therefore pins the producer set: every source line that interpolates
 * a value into an `amazonaws.com` host must live in a file on
 * `ALLOWED_BARE_BUCKET_BUILDERS`, each with a note on why it is safe. Adding an
 * entry is a review checkpoint, exactly like guard A's allowlist.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Repo root — this file lives at <root>/lib/__tests__/. */
const ROOT = join(__dirname, "..", "..");

/** The exact value that was set in production. */
const PLACEHOLDER = "[SENSITIVE]";

/** A representative object key from the corrupted rows. */
const KEY = "inspiration/example-videos/abc123.jpg";

describe("isValidMediaCdnOrigin", () => {
  const cases: ReadonlyArray<[string, string | undefined, boolean]> = [
    ["the production placeholder", PLACEHOLDER, false],
    ["a bare word", "mediacdn", false],
    ["a bare hostname with no scheme", "media.rippleugc.com", false],
    ["an empty string", "", false],
    ["whitespace only", "   ", false],
    ["undefined", undefined, false],
    ["a protocol-relative url", "//media.rippleugc.com", false],
    ["a non-web scheme", "ftp://media.rippleugc.com", false],
    ["a javascript: url", "javascript:alert(1)", false],
    ["an s3: url", "s3://ripple-videos", false],
    ["a dotless host", "https://localhost", false],
    ["a dotless single-label host", "https://media", false],
    ["a valid https origin", "https://media.rippleugc.com", true],
    ["a valid https origin with a trailing slash", "https://media.rippleugc.com/", true],
    ["a valid origin with several trailing slashes", "https://media.rippleugc.com///", true],
    ["a valid origin with a path prefix", "https://media.rippleugc.com/assets", true],
    ["a valid origin with surrounding whitespace", "  https://media.rippleugc.com  ", true],
    ["a valid http origin", "http://media.rippleugc.com", true],
    ["a bucket host", "https://ripple-videos.s3.us-east-1.amazonaws.com", true],
  ];

  for (const [label, value, expected] of cases) {
    it(`${expected ? "accepts" : "rejects"} ${label}`, async () => {
      const { isValidMediaCdnOrigin } = await import("@/lib/storage");
      expect(isValidMediaCdnOrigin(value)).toBe(expected);
    });
  }
});

describe("getPublicUrl — MEDIA_CDN_URL misconfiguration", () => {
  const originalEnv = { ...process.env };
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.S3_BUCKET_NAME = "test-bucket";
    process.env.AWS_REGION = "us-east-1";
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    errorSpy.mockRestore();
    vi.resetModules();
  });

  /** Fresh module instance so the once-per-process log dedupe starts empty. */
  async function loadWithCdn(value: string | undefined) {
    if (value === undefined) delete process.env.MEDIA_CDN_URL;
    else process.env.MEDIA_CDN_URL = value;
    vi.resetModules();
    return import("@/lib/storage");
  }

  it("IGNORES the [SENSITIVE] placeholder and emits the bucket URL", async () => {
    // THE incident. Before the fix this returned
    // "[SENSITIVE]/inspiration/example-videos/abc123.jpg".
    const { getPublicUrl } = await loadWithCdn(PLACEHOLDER);
    const url = getPublicUrl(KEY);
    expect(url).toBe(
      "https://test-bucket.s3.us-east-1.amazonaws.com/inspiration/example-videos/abc123.jpg",
    );
    expect(url).not.toContain(PLACEHOLDER);
    expect(() => new URL(url)).not.toThrow();
  });

  it("logs a console.error naming MEDIA_CDN_URL and the bad value", async () => {
    // Loudness is the whole point: a week of silence is what made this
    // expensive. A warn/debug/silent downgrade here re-opens the incident.
    const { getPublicUrl } = await loadWithCdn(PLACEHOLDER);
    getPublicUrl(KEY);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = String(errorSpy.mock.calls[0]?.[0]);
    expect(message).toContain("MEDIA_CDN_URL");
    expect(message).toContain(PLACEHOLDER);
  });

  it("logs ONCE per process even across many calls (hot-loop safe)", async () => {
    // A 50-video creator sync calls getPublicUrl once per thumbnail; a log
    // per call would either be throttled away by the log sink or drown the
    // signal it is supposed to be.
    const { getPublicUrl } = await loadWithCdn(PLACEHOLDER);
    for (let i = 0; i < 50; i++) getPublicUrl(`${KEY}-${i}`);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("is SILENT when MEDIA_CDN_URL is unset (supported local-dev config)", async () => {
    const { getPublicUrl } = await loadWithCdn(undefined);
    expect(getPublicUrl(KEY)).toBe(
      "https://test-bucket.s3.us-east-1.amazonaws.com/inspiration/example-videos/abc123.jpg",
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("is SILENT for an empty string (also 'not configured', not a typo)", async () => {
    const { getPublicUrl } = await loadWithCdn("");
    expect(getPublicUrl(KEY)).toContain("test-bucket.s3.us-east-1.amazonaws.com");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("IGNORES a bare word and logs", async () => {
    const { getPublicUrl } = await loadWithCdn("mediacdn");
    const url = getPublicUrl(KEY);
    expect(url).toBe(
      "https://test-bucket.s3.us-east-1.amazonaws.com/inspiration/example-videos/abc123.jpg",
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("USES a valid CDN origin", async () => {
    const { getPublicUrl } = await loadWithCdn("https://media.rippleugc.com");
    expect(getPublicUrl(KEY)).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/abc123.jpg",
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("USES a valid CDN origin with a trailing slash, without doubling it", async () => {
    const { getPublicUrl } = await loadWithCdn("https://media.rippleugc.com/");
    expect(getPublicUrl(KEY)).toBe(
      "https://media.rippleugc.com/inspiration/example-videos/abc123.jpg",
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still percent-encodes segments when the CDN origin is valid", async () => {
    // Regression floor for the pre-existing encoding contract — the
    // validation must not have moved the encoding step.
    const { getPublicUrl } = await loadWithCdn("https://media.rippleugc.com");
    expect(getPublicUrl("user123/lowkey both??.mp4")).toBe(
      "https://media.rippleugc.com/user123/lowkey%20both%3F%3F.mp4",
    );
  });

  it("PROPERTY: no env value can make getPublicUrl emit an unparseable URL", async () => {
    // The behavioural kill for a reintroduced raw concatenation, independent
    // of how the implementation is written. Every one of these values would
    // have produced a corrupt row under the old truthiness check.
    const adversarial = [
      PLACEHOLDER,
      "[REDACTED]",
      "<your-cdn-here>",
      "mediacdn",
      "media.rippleugc.com",
      "//media.rippleugc.com",
      "ftp://media.rippleugc.com",
      "s3://ripple-videos",
      "javascript:alert(1)",
      "https://localhost",
      "https://media",
      "   ",
      "***",
      "$MEDIA_CDN_URL",
      "undefined",
      "null",
    ];
    for (const value of adversarial) {
      const { getPublicUrl } = await loadWithCdn(value);
      const url = getPublicUrl(KEY);
      expect(() => new URL(url), `unparseable for MEDIA_CDN_URL=${value}`).not.toThrow();
      expect(new URL(url).protocol, `bad protocol for MEDIA_CDN_URL=${value}`).toBe("https:");
      // A whitespace-only value trims to "", which every string contains —
      // skip the leak check there, the parse assertions above already cover it.
      if (value.trim()) {
        expect(url, `leaked bad value for MEDIA_CDN_URL=${value}`).not.toContain(value.trim());
      }
    }
  });
});

// ─── Structural guard: no unvalidated concatenation of the env var ──────────

const SEARCH_DIRS = ["app", "lib", "scripts", "worker", "components"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".claude", "__tests__"]);

/**
 * Files allowed to read `process.env.MEDIA_CDN_URL`, each with the validation
 * that makes it safe. Adding a file here is a REVIEW checkpoint: the whole
 * incident was one unvalidated read.
 */
const ALLOWED_ENV_READERS: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: "lib/storage-url.ts",
    why: "the single validated resolver — getMediaCdnOrigin() gates every read through isValidMediaCdnOrigin(). (#1061 moved the implementation here out of lib/storage.ts so Edge + client bundles can share it; lib/storage.ts is now a pure re-export.)",
  },
  {
    file: "scripts/rewrite-bare-s3-urls-to-cdn.ts",
    why: "validateCdnOrigin() (scripts/s3-cdn-rewrite-plan.ts) validates absolute-https + dotted-host + non-bare-S3 and THROWS on anything else, including the literal \"[SENSITIVE]\". Unset is also a throw: this script WRITES, so it must never guess the target. A one-shot migration script, not a request path.",
  },
  {
    file: "scripts/audit-s3-url-shapes.ts",
    why: "read-only reporter. resolveCdnOriginOrDefault() runs the SAME validateCdnOrigin() checks, so \"[SENSITIVE]\" throws rather than becoming the origin every row is classified against; when the var is merely UNSET it falls back to MEDIA_CDN_HOST (the one canonical constant in lib/storage-url.ts), never to a pasted copy of the hostname.",
  },
  {
    file: "scripts/lock-down-s3-public-read.ts",
    why: "same validated resolver as the audit. This one matters most: the origin decides which rows count as already-migrated, and that count is the precondition gating removal of the bucket's public-read grant — a bad origin here would report a clean backlog for rows that are about to start 403ing.",
  },
  {
    file: "scripts/probe-bare-s3-freshness.ts",
    why: "read-only bleed probe. Same resolveCdnOriginOrDefault() as the audit and the lockdown precondition, so \"[SENSITIVE]\" throws instead of silently becoming the origin every row is classified against — which here would classify EVERY row as foreign-host and report a clean, non-bleeding backlog.",
  },
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) walk(full, out);
    else if (
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Every non-test file that READS process.env.MEDIA_CDN_URL (not a comment). */
function findEnvReaders(): string[] {
  const hits: string[] = [];
  for (const dir of SEARCH_DIRS) {
    for (const abs of walk(join(ROOT, dir))) {
      const src = readFileSync(abs, "utf8");
      const reads = src
        .split("\n")
        .some(
          (line) =>
            /process\.env\.MEDIA_CDN_URL/.test(line) &&
            !/^\s*(\/\/|\*|\/\*)/.test(line),
        );
      if (reads) hits.push(relative(ROOT, abs).split(sep).join("/"));
    }
  }
  return hits;
}

/**
 * Drop comment lines so a `// never read process.env.MEDIA_CDN_URL here`
 * warning doesn't read as the very thing it warns against.
 */
function stripCommentLines(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

/** Source text of a top-level `function <name>(...)` / `export function ...`. */
function functionBody(src: string, name: string): string {
  const re = new RegExp(`^(?:export )?function ${name}\\(`, "m");
  const m = re.exec(src);
  if (!m) throw new Error(`function ${name} not found in lib/storage-url.ts`);
  const rest = src.slice(m.index);
  // Functions in this file are top-level, so the first column-0 `}` closes it.
  const end = rest.indexOf("\n}");
  return end === -1 ? rest : rest.slice(0, end + 2);
}

describe("MEDIA_CDN_URL is never concatenated without validation", () => {
  // The implementation lives in lib/storage-url.ts (a dependency-free module
  // that Edge routes and client bundles can import); lib/storage.ts re-exports
  // it. These assertions target the real location, not the re-export.
  const storageUrlSrc = () => readFileSync(join(ROOT, "lib", "storage-url.ts"), "utf8");

  it("getPublicUrl does not read process.env.MEDIA_CDN_URL directly", () => {
    // THE regression: `const cdn = process.env.MEDIA_CDN_URL?.trim()...`
    // followed by `if (cdn) return \`${cdn}/${encodedPath}\`` is the exact
    // code that corrupted 1,018 rows. The env var must only be reachable
    // through the validated resolver.
    const body = stripCommentLines(functionBody(storageUrlSrc(), "getPublicUrl"));
    expect(
      body,
      "getPublicUrl must go through getMediaCdnOrigin(), never process.env directly",
    ).not.toMatch(/process\.env\.MEDIA_CDN_URL/);
    expect(body).toMatch(/getMediaCdnOrigin\(\)/);
  });

  it("getMediaCdnOrigin validates before returning a prefix", () => {
    const body = stripCommentLines(functionBody(storageUrlSrc(), "getMediaCdnOrigin"));
    expect(body).toMatch(/process\.env\.MEDIA_CDN_URL/);
    expect(
      body,
      "the resolver must gate its return on isValidMediaCdnOrigin()",
    ).toMatch(/isValidMediaCdnOrigin\(/);
  });

  it("lib/storage.ts re-exports isValidMediaCdnOrigin so @/lib/storage keeps working", async () => {
    // ~30 call sites import from @/lib/storage; the validator must be
    // reachable there too, not only from the dependency-free module.
    const fromStorage = await import("@/lib/storage");
    const fromStorageUrl = await import("@/lib/storage-url");
    expect(fromStorage.isValidMediaCdnOrigin).toBe(fromStorageUrl.isValidMediaCdnOrigin);
  });

  it("the client-safe predicates stay free of env reads", () => {
    // CLIENT-BUNDLE SAFETY (lib/storage-url.ts's own contract): the host
    // predicates and the validator are imported by
    // lib/inspiration/thumbnail-proxy.ts, which "use client" components pull
    // in. An env read inside any of them would read `undefined` in a browser
    // and diverge from the SSR pass. Only the documented server-only readers
    // may touch process.env.
    const src = storageUrlSrc();
    for (const name of [
      "isValidMediaCdnOrigin",
      "isMediaCdnHost",
      "isS3StorageHost",
      "isDurableStorageHost",
      "isBareBucketUrl",
    ]) {
      expect(
        stripCommentLines(functionBody(src, name)),
        `${name} is client-safe and must not read process.env`,
      ).not.toMatch(/process\.env/);
    }
  });

  it("the env-reader scan still finds real readers (anti-vacuity floor)", () => {
    // Without this, a broken scanner would make the assertion below pass
    // vacuously — the same failure mode the thumbnail write-site guard pins.
    const readers = findEnvReaders();
    expect(readers).toContain("lib/storage-url.ts");
    expect(readers.length).toBeGreaterThanOrEqual(2);
  });

  it("no file outside the reviewed allowlist reads MEDIA_CDN_URL", () => {
    const allowed = new Set(ALLOWED_ENV_READERS.map((a) => a.file));
    const unexpected = findEnvReaders().filter((f) => !allowed.has(f));
    expect(
      unexpected,
      unexpected.length === 0
        ? ""
        : `New MEDIA_CDN_URL consumer(s):\n${unexpected.map((u) => `  - ${u}`).join("\n")}\n\n` +
            `Reading this env var and concatenating it is how 1,018 production rows\n` +
            `were corrupted with "[SENSITIVE]/...". Use getPublicUrl() (lib/storage-url.ts),\n` +
            `or validate with isValidMediaCdnOrigin() and add the file to\n` +
            `ALLOWED_ENV_READERS with a note about how it fails on a bad value.`,
    ).toEqual([]);
  });

  it("the allowlist has no stale entries", () => {
    const actual = new Set(findEnvReaders());
    const stale = ALLOWED_ENV_READERS.filter((a) => !actual.has(a.file)).map((a) => a.file);
    expect(stale).toEqual([]);
  });
});

// ─── Guard B: the bare-bucket fallback has exactly one reviewed producer ────

/**
 * A line that ASSEMBLES an `amazonaws.com` bucket host from parts — i.e. builds
 * a bucket URL rather than merely testing one.
 *
 * Two conditions, and the second is what separates a PRODUCER from a
 * PREDICATE. The repo is full of predicates and selectors —
 * `BARE_BUCKET_HOST_RE`, `h.endsWith(".amazonaws.com")`, the SQL
 * `ILIKE '%amazonaws.com%'` used by the audit scripts — and none of them can
 * emit a URL. Requiring an interpolation ADJACENT TO THE `s3` LABEL
 * (`${bucket}.s3…`, `…s3.${region}…`, `…s3-${region}…`) matches only lines
 * that splice a bucket or a region into the hostname, which is the one thing
 * a predicate never does.
 *
 * KNOWN LIMIT, stated rather than hidden: a producer that builds the host in
 * one statement and the URL in another (`const h = bucketHost(); …`${h}/${k}``)
 * is invisible to any line-wise scan. This guard pins the shape that has
 * actually occurred in this repo; it is not a proof of absence.
 *
 * Kept in this file and exercised by fixtures below so the matcher itself is
 * provably non-vacuous: a guard nobody has ever seen go red is
 * indistinguishable from a guard that cannot.
 */
function buildsBareBucketUrl(line: string): boolean {
  if (!/amazonaws\.com/.test(line)) return false;
  return /\$\{[^}]*\}\s*\.s3|\bs3[.-]\$\{|\.s3\s*\+|\+\s*"\.s3/.test(line);
}

/**
 * A truthiness fallback on the CDN origin — the literal shape that put
 * `[SENSITIVE]/inspiration/…` into 1,018 production rows. `||` treats the
 * placeholder as usable and wins over the fallback; `??` does not.
 */
function usesTruthinessCdnFallback(line: string): boolean {
  return (
    /\|\|/.test(line) &&
    /(MEDIA_CDN_URL|getMediaCdnOrigin\s*\(\s*\))/.test(line)
  );
}

/**
 * Files permitted to CONSTRUCT a bare-bucket URL, each with the reason it is
 * safe under the pending lockdown. This list is the producer set; if it grows,
 * `normalizeStoredMediaUrl` and every read-side proxy need to be re-checked
 * against the new producer.
 */
const ALLOWED_BARE_BUCKET_BUILDERS: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: "lib/storage-url.ts",
    why: "getPublicUrl's documented fallback branch — the ONE producer. Reached only when getMediaCdnOrigin() returns null (MEDIA_CDN_URL unset or invalid), which is a supported local-dev/Portfolio-builder config. normalizeStoredMediaUrl heals its output on the read side.",
  },
  {
    file: "lib/posting/youtube.ts",
    why: "an SSRF ALLOWLIST comparison (`host === `${bucket}.s3.${region}.amazonaws.com``), not a URL that gets emitted or persisted. It pins the guard to OUR bucket instead of any *.amazonaws.com; deleting it would widen the SSRF surface, not narrow the lockdown risk.",
  },
  {
    file: "scripts/lock-down-s3-public-read.ts",
    why: "builds a bare-bucket probe URL on purpose, to FETCH it and prove the anonymous-read grant is gone. The whole point of that request is that it must 403 after the lockdown; it is never persisted anywhere.",
  },
];

describe("bare-bucket URLs have exactly one reviewed producer", () => {
  /** Every non-test file with a line that builds a bare-bucket URL. */
  function findBareBucketBuilders(): string[] {
    const hits: string[] = [];
    for (const dir of SEARCH_DIRS) {
      for (const abs of walk(join(ROOT, dir))) {
        const src = stripCommentLines(readFileSync(abs, "utf8"));
        if (src.split("\n").some(buildsBareBucketUrl)) {
          hits.push(relative(ROOT, abs).split(sep).join("/"));
        }
      }
    }
    return hits;
  }

  it("the matcher recognises a real construction (anti-vacuity, positive)", () => {
    // The exact line from lib/storage-url.ts, plus the shapes a regression
    // would most plausibly take.
    expect(
      buildsBareBucketUrl(
        "  return `https://${bucket}.s3.${region}.amazonaws.com/${encodedPath}`;",
      ),
    ).toBe(true);
    expect(buildsBareBucketUrl("const u = `https://${b}.s3.amazonaws.com/${k}`;")).toBe(true);
    expect(
      buildsBareBucketUrl("const u = `https://${b}.s3-${r}.amazonaws.com/${k}`;"),
    ).toBe(true);
    // Path-style, and old-fashioned concatenation.
    expect(
      buildsBareBucketUrl("const u = `https://s3.${region}.amazonaws.com/${bucket}/${k}`;"),
    ).toBe(true);
    expect(
      buildsBareBucketUrl('const u = "https://" + bucket + ".s3." + region + ".amazonaws.com/";'),
    ).toBe(true);
  });

  it("the matcher ignores predicates and selectors (anti-vacuity, negative)", () => {
    // If these tripped the guard, the allowlist would fill up with files that
    // cannot emit anything and the signal would be worthless.
    expect(
      buildsBareBucketUrl(
        "const BARE_BUCKET_HOST_RE = /^[a-z0-9.\\-]+\\.s3(?:[.-][a-z0-9-]+)?\\.amazonaws\\.com$/i;",
      ),
    ).toBe(false);
    expect(buildsBareBucketUrl('return h.endsWith(".amazonaws.com");')).toBe(false);
    expect(buildsBareBucketUrl('export const BARE_CANDIDATE_LIKE = "%amazonaws.com/%";')).toBe(
      false,
    );
    expect(buildsBareBucketUrl("const x = `${a}/${b}`;")).toBe(false);
  });

  it("the scan still finds the known producer (anti-vacuity floor)", () => {
    // Without this a broken walker/matcher would make the assertion below pass
    // vacuously — the exact failure mode this whole guard exists to prevent.
    const builders = findBareBucketBuilders();
    expect(builders).toContain("lib/storage-url.ts");
    expect(builders.length).toBeGreaterThanOrEqual(2);
  });

  it("no file outside the reviewed allowlist constructs a bare-bucket URL", () => {
    const allowed = new Set(ALLOWED_BARE_BUCKET_BUILDERS.map((a) => a.file));
    const unexpected = findBareBucketBuilders().filter((f) => !allowed.has(f));
    expect(
      unexpected,
      unexpected.length === 0
        ? ""
        : `New bare-bucket URL producer(s):\n${unexpected.map((u) => `  - ${u}`).join("\n")}\n\n` +
            `Every bare-bucket URL 403s once the S3 public-read grant is removed (#56).\n` +
            `getPublicUrl() (lib/storage-url.ts) is the ONE producer the read-side heal\n` +
            `(normalizeStoredMediaUrl + the thumbnail proxies) is built around. Use it —\n` +
            `or, if this line genuinely cannot emit a persisted URL, add the file to\n` +
            `ALLOWED_BARE_BUCKET_BUILDERS with a note explaining why.`,
    ).toEqual([]);
  });

  it("the producer allowlist has no stale entries", () => {
    const actual = new Set(findBareBucketBuilders());
    const stale = ALLOWED_BARE_BUCKET_BUILDERS.filter((a) => !actual.has(a.file)).map(
      (a) => a.file,
    );
    expect(stale).toEqual([]);
  });

  it("the truthiness matcher recognises the incident's exact line", () => {
    expect(
      usesTruthinessCdnFallback(
        '  const cdn = process.env.MEDIA_CDN_URL?.trim().replace(/\\/+$/, "") || "https://media.rippleugc.com";',
      ),
    ).toBe(true);
    expect(usesTruthinessCdnFallback("const o = getMediaCdnOrigin() || bucketUrl;")).toBe(true);
    // `??` is the correct operator — an explicitly-blank value must NOT be
    // silently swapped for a default.
    expect(usesTruthinessCdnFallback("resolveCdnOriginOrDefault(raw ?? fallback)")).toBe(false);
    expect(usesTruthinessCdnFallback("if (a || b) return;")).toBe(false);
  });

  it("NO file falls back on the CDN origin with `||` (the 1,018-row line)", () => {
    // This is the claim scripts/s3-cdn-rewrite-plan.ts already makes on this
    // file's behalf. Until now it was not true of any assertion here.
    const offenders: string[] = [];
    for (const dir of SEARCH_DIRS) {
      for (const abs of walk(join(ROOT, dir))) {
        const src = stripCommentLines(readFileSync(abs, "utf8"));
        for (const line of src.split("\n")) {
          if (usesTruthinessCdnFallback(line)) {
            offenders.push(`${relative(ROOT, abs).split(sep).join("/")}: ${line.trim()}`);
          }
        }
      }
    }
    expect(
      offenders,
      offenders.length === 0
        ? ""
        : `Truthiness fallback on the CDN origin:\n${offenders.map((o) => `  - ${o}`).join("\n")}\n\n` +
            `\`||\` accepts the literal string "[SENSITIVE]" as a usable origin — that is\n` +
            `how 1,018 production rows were corrupted. Use isValidMediaCdnOrigin()/\n` +
            `getMediaCdnOrigin(), or \`??\` if you only mean "when absent".`,
    ).toEqual([]);
  });
});
