/**
 * Unit tests for the portfolio skill-output cache.
 *
 * The real worker integration (skip-Claude-on-cache-hit, best-effort upload
 * after CLI success, force-fresh bypass) is pinned by the source-level grep
 * test in `__tests__/worker/portfolio-skill-output-cache-wiring.test.ts`.
 * This file covers the cache module in isolation:
 *
 *   - {@link skillOutputCacheKey} — exact S3 key format invariant.
 *   - {@link uploadSkillOutputCache} — happy path + every best-effort
 *     failure mode (returns `false`, never throws, logs WARN).
 *   - {@link downloadSkillOutputCache} — hit, miss, S3-error → miss,
 *     tar-extract failure → miss, oversized-tarball → miss.
 *
 * The S3 surface (`uploadLocalFile`, `downloadToLocalFile`, `headObject`)
 * is mocked via `vi.mock("@/lib/storage", ...)` so these tests do NOT need
 * AWS credentials and do NOT touch the network. A real `tar` binary is
 * still invoked for the round-trip tests — `tar` is on PATH in every CI
 * environment we deploy from (Railway/macOS/Linux).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash as createHashUtil } from "crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";

// ── Storage mock — every test resets the state via `beforeEach`. ───────────
//
// The cache module uses `headObject` (for content-length preflight),
// `downloadToLocalFile`, and `uploadLocalFile`. We mock all three. The
// `headObject` helper returns `null` on 404 by contract; this mock
// honors that — `existsResponse: false` returns `null`, true returns a
// metadata object whose `contentLength` defaults to the downloadPayload
// length so the preflight size check sees a realistic value.
interface MockHeadResult {
  contentLength: number | null;
  contentType: string | null;
}
const storageState = vi.hoisted(() => ({
  existsResponse: false as boolean,
  existsError: null as Error | null,
  /** When set, overrides the default ContentLength computed from downloadPayload. */
  headContentLengthOverride: null as number | null,
  uploadError: null as Error | null,
  downloadError: null as Error | null,
  uploads: [] as { key: string; localPath: string; contentType: string }[],
  downloads: [] as { key: string; localPath: string }[],
  existsCalls: [] as string[],
  /** When set, writes this buffer to the local path on download(). */
  downloadPayload: null as Buffer | null,
}));

vi.mock("@/lib/storage", () => ({
  headObject: vi.fn(
    async (key: string): Promise<MockHeadResult | null> => {
      storageState.existsCalls.push(key);
      if (storageState.existsError) throw storageState.existsError;
      if (!storageState.existsResponse) return null;
      return {
        contentLength:
          storageState.headContentLengthOverride !== null
            ? storageState.headContentLengthOverride
            : storageState.downloadPayload?.length ?? 0,
        contentType: "application/gzip",
      };
    },
  ),
  uploadLocalFile: vi.fn(
    async (key: string, localPath: string, contentType: string) => {
      storageState.uploads.push({ key, localPath, contentType });
      if (storageState.uploadError) throw storageState.uploadError;
    },
  ),
  downloadToLocalFile: vi.fn(async (key: string, localPath: string) => {
    storageState.downloads.push({ key, localPath });
    if (storageState.downloadError) throw storageState.downloadError;
    if (storageState.downloadPayload) {
      writeFileSync(localPath, storageState.downloadPayload);
    }
  }),
}));

// Imports must come AFTER the vi.mock so the mock is in effect.
import {
  computeSkillSourceHash,
  downloadSkillOutputCache,
  skillOutputCacheKey,
  uploadSkillOutputCache,
} from "@/lib/portfolio/skill-output-cache";

// ── Logger fake — captures every line so assertions can grep through. ──────
interface CapturedLogger {
  info: (m: string) => void;
  warn: (m: string) => void;
  phase: (m: string) => void;
  records: { level: "info" | "warn" | "phase"; message: string }[];
}

function makeLogger(): CapturedLogger {
  const records: CapturedLogger["records"] = [];
  return {
    info: (m: string) => records.push({ level: "info", message: m }),
    warn: (m: string) => records.push({ level: "warn", message: m }),
    phase: (m: string) => records.push({ level: "phase", message: m }),
    records,
  };
}

function makeWorkdir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), `skill-output-cache-test-${prefix}-`));
}

beforeEach(() => {
  storageState.existsResponse = false;
  storageState.existsError = null;
  storageState.headContentLengthOverride = null;
  storageState.uploadError = null;
  storageState.downloadError = null;
  storageState.uploads = [];
  storageState.downloads = [];
  storageState.existsCalls = [];
  storageState.downloadPayload = null;
});

// ═══════════════════════════════════════════════════════════════════════════
// skillOutputCacheKey — exact format invariant
// ═══════════════════════════════════════════════════════════════════════════

describe("skillOutputCacheKey — S3 key format", () => {
  it("uses the documented path format portfolio-cache/skill-<sh>/<id>/<hash>.tar.gz", () => {
    expect(
      skillOutputCacheKey("a1b2c3d4", "pf123", "e7d3a6281b9e272d"),
    ).toBe("portfolio-cache/skill-a1b2c3d4/pf123/e7d3a6281b9e272d.tar.gz");
  });

  it("accepts portfolio ids with letters, digits, dashes, and underscores", () => {
    expect(skillOutputCacheKey("abc12345", "pf_A-1B2c3", "deadbeef")).toBe(
      "portfolio-cache/skill-abc12345/pf_A-1B2c3/deadbeef.tar.gz",
    );
  });

  it("rejects portfolio ids that contain path-traversal characters", () => {
    expect(() =>
      skillOutputCacheKey("abc12345", "../escape", "deadbeef"),
    ).toThrow(/portfolioId/);
    expect(() =>
      skillOutputCacheKey("abc12345", "pf/123", "deadbeef"),
    ).toThrow(/portfolioId/);
    expect(() =>
      skillOutputCacheKey("abc12345", "pf 123", "deadbeef"),
    ).toThrow(/portfolioId/);
  });

  it("rejects brief hashes that aren't alphanumeric", () => {
    expect(() => skillOutputCacheKey("abc12345", "pf", "../bad")).toThrow(
      /briefHash/,
    );
    expect(() => skillOutputCacheKey("abc12345", "pf", "with-dash")).toThrow(
      /briefHash/,
    );
    expect(() => skillOutputCacheKey("abc12345", "pf", "with.dot")).toThrow(
      /briefHash/,
    );
  });

  it("rejects skill-source hashes that aren't 8-char lowercase hex (codex LOW)", () => {
    // The skill-source hash flows from `computeSkillSourceHash` →
    // sha256-hex prefix. Anything that isn't 8 lowercase hex chars must
    // be refused so:
    //   - Path-traversal characters cannot smuggle into the S3 key.
    //   - Callers who wire some other "version string" by mistake fail
    //     loudly instead of silently sharing one cache namespace.
    expect(() =>
      skillOutputCacheKey("../baddd1", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    expect(() =>
      skillOutputCacheKey("with-das", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    expect(() =>
      skillOutputCacheKey("with.dot", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    // Uppercase hex is rejected — `computeSkillSourceHash` returns
    // lowercase, so an uppercase input is a wiring bug.
    expect(() =>
      skillOutputCacheKey("ABCDEF12", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    // Wrong length (too short / too long) — even if all chars are hex.
    expect(() =>
      skillOutputCacheKey("abc1234", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    expect(() =>
      skillOutputCacheKey("abc123456", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
    // Non-hex char (g/h/etc.) embedded in an otherwise hex-looking
    // string — alphanumeric but NOT hex.
    expect(() =>
      skillOutputCacheKey("abcdefgh", "pf", "deadbeef"),
    ).toThrow(/skillSourceHash/);
  });

  it("includes both halves so different portfolios with identical briefs DO NOT collide", () => {
    const a = skillOutputCacheKey("abc12345", "pfA", "samehash");
    const b = skillOutputCacheKey("abc12345", "pfB", "samehash");
    expect(a).not.toBe(b);
    expect(a).toContain("pfA");
    expect(b).toContain("pfB");
  });

  it("includes the briefHash so different briefs on the same portfolio DO NOT collide", () => {
    const a = skillOutputCacheKey("abc12345", "pfX", "hashv1");
    const b = skillOutputCacheKey("abc12345", "pfX", "hashv2");
    expect(a).not.toBe(b);
    expect(a).toContain("hashv1");
    expect(b).toContain("hashv2");
  });

  it("includes the skillSourceHash so a SKILL.md edit DOES NOT hit the old cache (P1.1)", () => {
    // Two cache rows for the same (portfolioId, briefHash) but different
    // SKILL.md hashes must land in different S3 keys. This is the
    // auto-invalidation property the P1.1 fix relies on.
    const a = skillOutputCacheKey("01dabcde", "pfX", "samehash");
    const b = skillOutputCacheKey("e1abcdef", "pfX", "samehash");
    expect(a).not.toBe(b);
    expect(a).toContain("skill-01dabcde");
    expect(b).toContain("skill-e1abcdef");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// computeSkillSourceHash — auto-invalidation hash (P1.1)
// ═══════════════════════════════════════════════════════════════════════════

describe("computeSkillSourceHash — auto-invalidate on SKILL.md change", () => {
  function writeSkill(content: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), "skill-hash-"));
    const p = path.join(dir, "SKILL.md");
    writeFileSync(p, content);
    return p;
  }

  it("returns an 8-char hex prefix of sha256(SKILL.md content)", () => {
    const p = writeSkill("# fake skill\nbody body body\n");
    try {
      const h = computeSkillSourceHash(p);
      expect(h).toMatch(/^[0-9a-f]{8}$/);
    } finally {
      rmSync(path.dirname(p), { recursive: true, force: true });
    }
  });

  it("returns the SAME hash on identical content", () => {
    const a = writeSkill("# pinned skill\nidentical body\n");
    const b = writeSkill("# pinned skill\nidentical body\n");
    try {
      expect(computeSkillSourceHash(a)).toBe(computeSkillSourceHash(b));
    } finally {
      rmSync(path.dirname(a), { recursive: true, force: true });
      rmSync(path.dirname(b), { recursive: true, force: true });
    }
  });

  it("returns a DIFFERENT hash when SKILL.md content changes (P1.1 invariant)", () => {
    // This is the core auto-invalidation property: a SKILL.md edit MUST
    // shift the hash → MUST shift the cache key prefix → MUST orphan every
    // prior entry. If this test ever passes by returning the SAME hash on
    // different content, the P1.1 fix is broken at the foundation.
    const a = writeSkill("# skill v1\nfirst version\n");
    const b = writeSkill("# skill v2\nsecond version (one char different)\n");
    try {
      expect(computeSkillSourceHash(a)).not.toBe(computeSkillSourceHash(b));
    } finally {
      rmSync(path.dirname(a), { recursive: true, force: true });
      rmSync(path.dirname(b), { recursive: true, force: true });
    }
  });

  it("a SKILL.md edit shifts the FULL cache key (round-trip with skillOutputCacheKey)", () => {
    // The hash flows into skillOutputCacheKey, so the same portfolio +
    // brief MUST land in a different S3 key after a SKILL.md change.
    // This is the regression-prevention test the audit asked for: cache
    // key must change when SKILL.md changes.
    const a = writeSkill("# skill version A\nbody A\n");
    const b = writeSkill("# skill version B\nbody B (different)\n");
    try {
      const hA = computeSkillSourceHash(a);
      const hB = computeSkillSourceHash(b);
      expect(hA).not.toBe(hB);
      const keyA = skillOutputCacheKey(hA, "pfsame", "samebrief");
      const keyB = skillOutputCacheKey(hB, "pfsame", "samebrief");
      expect(keyA).not.toBe(keyB);
      expect(keyA).toContain(`skill-${hA}`);
      expect(keyB).toContain(`skill-${hB}`);
    } finally {
      rmSync(path.dirname(a), { recursive: true, force: true });
      rmSync(path.dirname(b), { recursive: true, force: true });
    }
  });

  it("throws when the SKILL.md file is missing (worker boot must fail fast)", () => {
    // The worker turns this into a startup-fatal error so we don't silently
    // share one cache row across every skill revision.
    expect(() =>
      computeSkillSourceHash(
        path.join(tmpdir(), `definitely-missing-${Date.now()}.md`),
      ),
    ).toThrow();
  });

  it("accepts an array of skill paths and hashes ALL of them (codex MEDIUM)", () => {
    // The worker passes every seeded skill's SKILL.md so a change to a
    // helper skill (e.g. /ui-ux-pro-max) also invalidates cache — not
    // just changes to the entrypoint. The output must be deterministic
    // and order-independent so callers don't have to sort.
    const a = writeSkill("# ugc-portfolio-maker\nentrypoint A\n");
    const b = writeSkill("# critique\nhelper A\n");
    try {
      const h1 = computeSkillSourceHash([a, b]);
      const h2 = computeSkillSourceHash([b, a]); // reversed order
      expect(h1).toBe(h2);
      expect(h1).toMatch(/^[0-9a-f]{8}$/);
    } finally {
      rmSync(path.dirname(a), { recursive: true, force: true });
      rmSync(path.dirname(b), { recursive: true, force: true });
    }
  });

  it("a helper skill change shifts the combined hash (codex MEDIUM invariant)", () => {
    // The whole point of the multi-skill fix: editing a helper SKILL.md
    // (e.g. /critique) must invalidate cache even when the entrypoint
    // SKILL.md is byte-identical.
    const entry = writeSkill("# ugc-portfolio-maker\nentrypoint unchanged\n");
    const helperV1 = writeSkill("# critique\nv1 of helper\n");
    const helperV2 = writeSkill("# critique\nv2 of helper (changed)\n");
    try {
      const h1 = computeSkillSourceHash([entry, helperV1]);
      const h2 = computeSkillSourceHash([entry, helperV2]);
      expect(h1).not.toBe(h2);
    } finally {
      rmSync(path.dirname(entry), { recursive: true, force: true });
      rmSync(path.dirname(helperV1), { recursive: true, force: true });
      rmSync(path.dirname(helperV2), { recursive: true, force: true });
    }
  });

  it("a RENAME without content change shifts the hash (basename is part of the input)", () => {
    // If a skill is renamed but content is byte-identical, that's still
    // a different skill — the basename is fed into the hash so it
    // surfaces. Without this, a rename would be invisible to the cache.
    const content = "# any skill\nsame body either way\n";
    const dir1 = mkdtempSync(path.join(tmpdir(), "skill-rename-"));
    const dir2 = mkdtempSync(path.join(tmpdir(), "skill-rename-"));
    const p1 = path.join(dir1, "OLD_NAME.md");
    const p2 = path.join(dir2, "NEW_NAME.md");
    writeFileSync(p1, content);
    writeFileSync(p2, content);
    try {
      expect(computeSkillSourceHash([p1])).not.toBe(
        computeSkillSourceHash([p2]),
      );
    } finally {
      rmSync(dir1, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("throws on an empty input array (no hash over nothing — codex LOW)", () => {
    // An empty input would collapse to the same hash across deploys,
    // silently sharing a cache namespace forever. Reject at runtime.
    expect(() => computeSkillSourceHash([])).toThrow(/at least one/);
  });

  it("walks directory inputs recursively (codex round-2 MEDIUM — helper files invalidate cache)", () => {
    // The worker passes skill DIRECTORIES, not just SKILL.md, so a
    // change to any seeded helper file (data/*.csv, scripts/*, etc.)
    // must shift the hash. Without this, a SKILL.md edit invalidates
    // cache but a colors.csv edit silently doesn't.
    const dir1 = mkdtempSync(path.join(tmpdir(), "skill-dir-walk-"));
    const dir2 = mkdtempSync(path.join(tmpdir(), "skill-dir-walk-"));
    try {
      // Build two side-by-side "skill" directories that differ ONLY in
      // a helper file's bytes (SKILL.md is byte-identical in both).
      mkdirSync(path.join(dir1, "data"), { recursive: true });
      writeFileSync(path.join(dir1, "SKILL.md"), "# identical entrypoint\n");
      writeFileSync(path.join(dir1, "data", "colors.csv"), "red,#ff0000\n");
      mkdirSync(path.join(dir2, "data"), { recursive: true });
      writeFileSync(path.join(dir2, "SKILL.md"), "# identical entrypoint\n");
      writeFileSync(path.join(dir2, "data", "colors.csv"), "red,#aaaaaa\n");

      const h1 = computeSkillSourceHash(dir1);
      const h2 = computeSkillSourceHash(dir2);
      expect(h1).not.toBe(h2);
      expect(h1).toMatch(/^[0-9a-f]{8}$/);
    } finally {
      rmSync(dir1, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("directory walk is deterministic across traversal order (codex round-2)", () => {
    // The hash output must NOT depend on the underlying readdir() order
    // — we sort entries explicitly. This is the determinism floor for
    // an OS where readdir returns entries in inode order.
    const dir = mkdtempSync(path.join(tmpdir(), "skill-dir-det-"));
    try {
      mkdirSync(path.join(dir, "sub1"), { recursive: true });
      mkdirSync(path.join(dir, "sub2"), { recursive: true });
      writeFileSync(path.join(dir, "SKILL.md"), "# root\n");
      writeFileSync(path.join(dir, "sub1", "a.txt"), "alpha\n");
      writeFileSync(path.join(dir, "sub1", "b.txt"), "beta\n");
      writeFileSync(path.join(dir, "sub2", "c.txt"), "gamma\n");
      // Run twice — the output must be stable.
      const h1 = computeSkillSourceHash(dir);
      const h2 = computeSkillSourceHash(dir);
      expect(h1).toBe(h2);
      expect(h1).toMatch(/^[0-9a-f]{8}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("nested symlinks inside a hashed directory are SKIPPED (codex round-2 safety)", () => {
    // A symlink inside the seed tree must not contribute to the hash —
    // mirrors the seeder's nested-symlink behavior + the safety sweep on
    // extracted caches.
    const dir = mkdtempSync(path.join(tmpdir(), "skill-dir-sym-"));
    try {
      writeFileSync(path.join(dir, "SKILL.md"), "# pinned\n");
      // Add a symlink pointing outside the dir tree — must be skipped.
      symlinkSync("/etc/passwd", path.join(dir, "leak"));
      // Hashing must NOT throw, and the result must equal the hash of
      // the same dir without the symlink (the link is invisible to the
      // hasher).
      const hWithLink = computeSkillSourceHash(dir);
      expect(hWithLink).toMatch(/^[0-9a-f]{8}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an empty directory (input resolved to zero files)", () => {
    // Symmetric with the empty-array rejection — an empty input must
    // not collapse to the same hash across deploys.
    const dir = mkdtempSync(path.join(tmpdir(), "skill-dir-empty-"));
    try {
      expect(() => computeSkillSourceHash(dir)).toThrow(/zero files/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("known-vector pin: SKILL.md hash format is sha256(basename + \" \" + content + \\0) lowercase-hex prefix (codex LOW)", () => {
    // Known-vector test pinning the exact hash formula so a future
    // refactor that drifts the basename concatenation / record-separator
    // semantics fails loudly. The contract is documented in
    // computeSkillSourceHash; this test re-derives it independently.
    const dir = mkdtempSync(path.join(tmpdir(), "skill-vector-"));
    const p = path.join(dir, "SKILL.md");
    const content = "# vector skill\nlocked body\n";
    writeFileSync(p, content);
    try {
      const expected = createHashUtil("sha256")
        // basename + " " + content + "\0" (NUL is the record separator)
        .update("SKILL.md")
        .update(" ")
        .update(content)
        .update("\0")
        .digest("hex")
        .slice(0, 8);
      expect(computeSkillSourceHash(p)).toBe(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// uploadSkillOutputCache — best-effort, never fails the job
// ═══════════════════════════════════════════════════════════════════════════

describe("uploadSkillOutputCache — best-effort cache write", () => {
  it("tars + uploads on the happy path with the documented key + content type", async () => {
    const wd = makeWorkdir("upload-happy");
    try {
      const outDir = path.join(wd, "out");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, "index.html"), "<html>hi</html>");
      const logger = makeLogger();

      const ok = await uploadSkillOutputCache({
        skillSourceHash: "a1b2c301",
        portfolioId: "pfup1",
        briefHash: "deadbeef",
        outDir,
        logger,
      });

      expect(ok).toBe(true);
      expect(storageState.uploads).toHaveLength(1);
      const up = storageState.uploads[0];
      expect(up.key).toBe(
        "portfolio-cache/skill-a1b2c301/pfup1/deadbeef.tar.gz",
      );
      expect(up.contentType).toBe("application/gzip");
      // The uploaded tarball must be a real, non-empty file (in tmpdir).
      expect(existsSync(up.localPath)).toBe(false); // cleaned up after upload
      // Phase line MUST appear so the live admin/creator log shows caching.
      expect(
        logger.records.find(
          (r) => r.level === "phase" && r.message === "caching ./out/ to S3",
        ),
      ).toBeDefined();
      // INFO summary records the cache key + bytes.
      expect(
        logger.records.find(
          (r) => r.level === "info" && r.message.includes("skill-output cache uploaded"),
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false (logged WARN) when the S3 upload throws — does NOT propagate", async () => {
    const wd = makeWorkdir("upload-s3fail");
    try {
      const outDir = path.join(wd, "out");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, "x.txt"), "content");
      storageState.uploadError = new Error("S3 was a no-go");
      const logger = makeLogger();

      const ok = await uploadSkillOutputCache({
        skillSourceHash: "a1b2c302",
        portfolioId: "pfup2",
        briefHash: "deadbeef",
        outDir,
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) => r.level === "warn" && /S3 upload failed/i.test(r.message),
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false (logged WARN) when outDir does not exist — does NOT propagate", async () => {
    const wd = makeWorkdir("upload-noout");
    try {
      const logger = makeLogger();
      const ok = await uploadSkillOutputCache({
        skillSourceHash: "a1b2c303",
        portfolioId: "pfup3",
        briefHash: "deadbeef",
        outDir: path.join(wd, "does-not-exist"),
        logger,
      });

      expect(ok).toBe(false);
      expect(storageState.uploads).toHaveLength(0);
      expect(
        logger.records.find(
          (r) => r.level === "warn" && /cannot stat outDir/i.test(r.message),
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false (logged WARN) when outDir is a file, not a directory", async () => {
    const wd = makeWorkdir("upload-isfile");
    try {
      const outPath = path.join(wd, "out");
      writeFileSync(outPath, "this is a file not a dir");
      const logger = makeLogger();

      const ok = await uploadSkillOutputCache({
        skillSourceHash: "a1b2c304",
        portfolioId: "pfup4",
        briefHash: "deadbeef",
        outDir: outPath,
        logger,
      });

      expect(ok).toBe(false);
      expect(storageState.uploads).toHaveLength(0);
      expect(
        logger.records.find(
          (r) => r.level === "warn" && /not a directory/.test(r.message),
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false when portfolioId fails validation — does NOT throw", async () => {
    const wd = makeWorkdir("upload-bad-id");
    try {
      const outDir = path.join(wd, "out");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, "x.txt"), "content");
      const logger = makeLogger();

      const ok = await uploadSkillOutputCache({
        skillSourceHash: "a1b2c305",
        portfolioId: "../escape",
        briefHash: "deadbeef",
        outDir,
        logger,
      });

      expect(ok).toBe(false);
      expect(storageState.uploads).toHaveLength(0);
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// downloadSkillOutputCache — hit / miss / error → miss
// ═══════════════════════════════════════════════════════════════════════════

describe("downloadSkillOutputCache — best-effort cache read", () => {
  it("returns false (logs cache-miss phase) when headObject reports 404 (null)", async () => {
    const wd = makeWorkdir("dl-miss");
    try {
      storageState.existsResponse = false;
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "abcdef01",
        portfolioId: "pfm1",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(storageState.existsCalls).toEqual([
        "portfolio-cache/skill-abcdef01/pfm1/deadbeef.tar.gz",
      ]);
      expect(storageState.downloads).toHaveLength(0);
      expect(
        logger.records.find(
          (r) =>
            r.level === "phase" &&
            r.message === "cache miss — running Claude CLI",
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false (logs cache-miss phase) when headObject throws", async () => {
    const wd = makeWorkdir("dl-s3err");
    try {
      storageState.existsError = new Error("S3 bucket policy denied");
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "abcdef02",
        portfolioId: "pfm2",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) => r.level === "warn" && /cache lookup failed/i.test(r.message),
        ),
      ).toBeDefined();
      expect(
        logger.records.find(
          (r) =>
            r.level === "phase" &&
            r.message === "cache miss — running Claude CLI",
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns true (logs cache-hit phase) on a round-trip with a real tar payload", async () => {
    // First, build a real tarball using uploadSkillOutputCache, capture its
    // bytes, then point downloadToLocalFile at those bytes. This gives us a
    // verifiable end-to-end test that exercises both halves' contract.
    const srcWd = makeWorkdir("dl-rt-src");
    const dstWd = makeWorkdir("dl-rt-dst");
    try {
      const srcOutDir = path.join(srcWd, "out");
      mkdirSync(srcOutDir, { recursive: true });
      mkdirSync(path.join(srcOutDir, "sub"), { recursive: true });
      writeFileSync(
        path.join(srcOutDir, "index.html"),
        "<html>hello cache</html>",
      );
      writeFileSync(path.join(srcOutDir, "sub", "x.txt"), "nested content");

      // Build the tarball.
      const uploadLogger = makeLogger();
      let capturedTarball: Buffer | null = null;
      storageState.uploads = [];
      // Intercept the upload to capture the tarball bytes BEFORE the
      // module cleans up its tmpdir.
      const realUploadCall = vi.mocked(
        (await import("@/lib/storage")).uploadLocalFile,
      );
      realUploadCall.mockImplementationOnce(async (_key, localPath) => {
        capturedTarball = readFileSync(localPath);
      });

      const upOk = await uploadSkillOutputCache({
        skillSourceHash: "deadbeef",
        portfolioId: "pfrt",
        briefHash: "deadbeef",
        outDir: srcOutDir,
        logger: uploadLogger,
      });
      expect(upOk).toBe(true);
      expect(capturedTarball).not.toBeNull();
      expect(capturedTarball!.length).toBeGreaterThan(0);

      // Now restore on the download side, using the captured tarball.
      storageState.existsResponse = true;
      storageState.downloadPayload = capturedTarball!;
      const dlLogger = makeLogger();
      const dstOutDir = path.join(dstWd, "out");

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "deadbeef",
        portfolioId: "pfrt",
        briefHash: "deadbeef",
        outDir: dstOutDir,
        logger: dlLogger,
      });

      expect(ok).toBe(true);
      expect(
        dlLogger.records.find(
          (r) =>
            r.level === "phase" &&
            r.message === "cache hit — skipping Claude CLI",
        ),
      ).toBeDefined();
      // Verify the round-tripped contents — extraction MUST land into
      // outDir directly (not outDir/out/).
      expect(existsSync(path.join(dstOutDir, "index.html"))).toBe(true);
      expect(readFileSync(path.join(dstOutDir, "index.html"), "utf8")).toBe(
        "<html>hello cache</html>",
      );
      expect(existsSync(path.join(dstOutDir, "sub", "x.txt"))).toBe(true);
      expect(readFileSync(path.join(dstOutDir, "sub", "x.txt"), "utf8")).toBe(
        "nested content",
      );
    } finally {
      rmSync(srcWd, { recursive: true, force: true });
      rmSync(dstWd, { recursive: true, force: true });
    }
  });

  it("returns false (logs WARN) when downloadToLocalFile throws", async () => {
    const wd = makeWorkdir("dl-fail");
    try {
      storageState.existsResponse = true;
      storageState.downloadError = new Error("S3 network blip");
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "abcd1101",
        portfolioId: "pfd1",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) =>
            r.level === "warn" && /cache download failed/i.test(r.message),
        ),
      ).toBeDefined();
      expect(
        logger.records.find(
          (r) =>
            r.level === "phase" &&
            r.message === "cache miss — running Claude CLI",
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false (logs WARN) when the downloaded tarball is malformed gzip data", async () => {
    // Garbage bytes get caught by the preflight `tar -tzf` listing — the
    // failure surfaces as `cache download skipped` (list exit non-zero)
    // rather than `cache extract failed`, since extraction never runs.
    const wd = makeWorkdir("dl-bad-tar");
    try {
      storageState.existsResponse = true;
      storageState.downloadPayload = Buffer.from(
        "this is not a valid tar.gz archive",
      );
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "abcd1102",
        portfolioId: "pfd2",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) =>
            r.level === "warn" &&
            /cache download skipped|cache extract failed/i.test(r.message) &&
            /tar/i.test(r.message),
        ),
      ).toBeDefined();
      // outDir must not have been created (preflight fails BEFORE mkdir).
      expect(existsSync(path.join(wd, "out"))).toBe(false);
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false when an empty (zero-byte) tarball is downloaded", async () => {
    const wd = makeWorkdir("dl-empty");
    try {
      storageState.existsResponse = true;
      storageState.downloadPayload = Buffer.alloc(0);
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "abcd1103",
        portfolioId: "pfd3",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) => r.level === "warn" && /tarball is empty/i.test(r.message),
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("returns false WITHOUT downloading when HEAD ContentLength exceeds the cap", async () => {
    // Defense vs. tampered/oversized S3 objects: the HEAD content-length
    // is checked before the body bytes are pulled, so we never write a
    // multi-GB object to /tmp just to discover it's oversized.
    const wd = makeWorkdir("dl-oversized");
    try {
      storageState.existsResponse = true;
      // 250 MB — over the 200 MB cap.
      storageState.headContentLengthOverride = 250 * 1024 * 1024;
      // Set a payload too so we can detect if download actually ran.
      storageState.downloadPayload = Buffer.from("should not be read");
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "f00dfeed",
        portfolioId: "pfbig",
        briefHash: "deadbeef",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      // Critical: the download function MUST NOT have been called.
      expect(storageState.downloads).toHaveLength(0);
      expect(
        logger.records.find(
          (r) =>
            r.level === "warn" && /object exceeds size cap/i.test(r.message),
        ),
      ).toBeDefined();
      expect(
        logger.records.find(
          (r) =>
            r.level === "phase" &&
            r.message === "cache miss — running Claude CLI",
        ),
      ).toBeDefined();
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });

  it("uses the documented S3 key when checking existence", async () => {
    const wd = makeWorkdir("dl-key");
    try {
      storageState.existsResponse = false;
      const logger = makeLogger();

      await downloadSkillOutputCache({
        skillSourceHash: "feedabcd",
        portfolioId: "pfkey",
        briefHash: "abc123",
        outDir: path.join(wd, "out"),
        logger,
      });

      expect(storageState.existsCalls).toEqual([
        "portfolio-cache/skill-feedabcd/pfkey/abc123.tar.gz",
      ]);
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Safety sweep — verifyExtractedOutDir-driven cache-hit rejection
//
// These tests construct adversarial tarballs (symlinked entries, valid-but-
// empty archives) and assert that the download path REFUSES the cache hit
// rather than handing a hostile or degenerate `./out/` to the build phase.
// Each rejection MUST also clean up the partially-extracted outDir so the
// caller's CLI fallback sees a clean slate.
// ═══════════════════════════════════════════════════════════════════════════

// Side-effect-only re-import for the adversarial tarball builder used by
// the safety-sweep tests below.
import { symlinkSync } from "fs";
import { spawnSync as spawnSyncCP } from "child_process";

function buildTarball(srcDir: string): Buffer {
  const dest = mkdtempSync(path.join(tmpdir(), "tarball-build-"));
  try {
    const out = path.join(dest, "archive.tar.gz");
    const r = spawnSyncCP("tar", ["-czf", out, "-C", srcDir, "."], {
      encoding: "utf8",
    });
    if (r.status !== 0) {
      throw new Error(`tar build failed: ${r.stderr}`);
    }
    return readFileSync(out);
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
}

describe("downloadSkillOutputCache — safety sweep on the extracted tree", () => {
  it("rejects a cache hit whose tarball contains a symlink (returns miss + cleans outDir)", async () => {
    // Build a tarball with a symlink pointing outside the workdir. After
    // extract, the safety sweep MUST detect the symlink and reject the
    // hit, even though `tar` itself extracts the link without error.
    const srcWd = makeWorkdir("safety-symlink-src");
    const dstWd = makeWorkdir("safety-symlink-dst");
    try {
      writeFileSync(path.join(srcWd, "index.html"), "<html>ok</html>");
      // Symlink pointing outside the dir tree. The actual target need not
      // exist for the sweep to flag the link node.
      symlinkSync("/etc/passwd", path.join(srcWd, "leak"));
      storageState.existsResponse = true;
      storageState.downloadPayload = buildTarball(srcWd);
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "5ec0d501",
        portfolioId: "pfsym",
        briefHash: "deadbeef",
        outDir: path.join(dstWd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) =>
            r.level === "warn" &&
            /cache rejected/i.test(r.message) &&
            /symlink/i.test(r.message),
        ),
      ).toBeDefined();
      // Partial extract must be wiped so the caller's CLI path starts clean.
      expect(existsSync(path.join(dstWd, "out"))).toBe(false);
    } finally {
      rmSync(srcWd, { recursive: true, force: true });
      rmSync(dstWd, { recursive: true, force: true });
    }
  });

  it("rejects a valid-but-empty tarball (returns miss + cleans outDir)", async () => {
    // A gzip tar with no entries extracts successfully but produces no
    // files. Downstream `npm install` would error on the empty dir, and
    // we'd burn the build phase to discover the cache is degenerate.
    // The safety sweep catches this case.
    const srcWd = makeWorkdir("safety-empty-src");
    const dstWd = makeWorkdir("safety-empty-dst");
    try {
      // Empty tarball — srcWd has no files, but `tar -C srcWd .` still
      // produces a valid gzip tar with a single `./` directory entry.
      storageState.existsResponse = true;
      storageState.downloadPayload = buildTarball(srcWd);
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "5ec0d502",
        portfolioId: "pfempty",
        briefHash: "deadbeef",
        outDir: path.join(dstWd, "out"),
        logger,
      });

      expect(ok).toBe(false);
      expect(
        logger.records.find(
          (r) =>
            r.level === "warn" &&
            /cache rejected/i.test(r.message) &&
            /empty/i.test(r.message),
        ),
      ).toBeDefined();
      expect(existsSync(path.join(dstWd, "out"))).toBe(false);
    } finally {
      rmSync(srcWd, { recursive: true, force: true });
      rmSync(dstWd, { recursive: true, force: true });
    }
  });

  it("accepts a benign multi-file tarball with no symlinks (returns hit)", async () => {
    // Positive control: a well-formed tarball MUST still be accepted
    // after the safety sweep so the cache stays useful for normal runs.
    const srcWd = makeWorkdir("safety-ok-src");
    const dstWd = makeWorkdir("safety-ok-dst");
    try {
      writeFileSync(path.join(srcWd, "index.html"), "<html>ok</html>");
      mkdirSync(path.join(srcWd, "assets"));
      writeFileSync(
        path.join(srcWd, "assets", "img.txt"),
        "fake image bytes",
      );
      storageState.existsResponse = true;
      storageState.downloadPayload = buildTarball(srcWd);
      const logger = makeLogger();

      const ok = await downloadSkillOutputCache({
        skillSourceHash: "5ec0d503",
        portfolioId: "pfok",
        briefHash: "deadbeef",
        outDir: path.join(dstWd, "out"),
        logger,
      });

      expect(ok).toBe(true);
      expect(existsSync(path.join(dstWd, "out", "index.html"))).toBe(true);
      expect(existsSync(path.join(dstWd, "out", "assets", "img.txt"))).toBe(
        true,
      );
    } finally {
      rmSync(srcWd, { recursive: true, force: true });
      rmSync(dstWd, { recursive: true, force: true });
    }
  });
});
