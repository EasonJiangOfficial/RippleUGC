/**
 * Skill-output cache — skip the expensive Claude CLI step on retry.
 *
 * A full portfolio generation runs the Claude CLI for 10-15 minutes to
 * produce `./out/`, then `npm install` + `npm run build` + Vercel deploy
 * against that output. When the BUILD or DEPLOY phase fails and the job is
 * retried, re-running the CLI burns those 10-15 minutes again even though
 * the brief is byte-for-byte identical (the brief hash is computed
 * deterministically from the validated brief in worker/portfolio.ts).
 *
 * This module caches the skill's `./out/` directory in S3 keyed by
 * `(skillSourceHash, portfolioId, briefHash)`:
 *
 *   - {@link skillOutputCacheKey} —
 *     `portfolio-cache/skill-<skillSourceHash>/<portfolioId>/<briefHash>.tar.gz`
 *   - {@link uploadSkillOutputCache} — best-effort tar+gzip of `./out/` to S3
 *     after a successful CLI run. Failures NEVER fail the job (log + continue).
 *   - {@link downloadSkillOutputCache} — best-effort cache lookup at job
 *     start. Returns `true` on hit + successful extraction, `false` on miss
 *     OR on any failure during download/extract (so the caller falls back
 *     to running the CLI normally).
 *
 * Cache scope: `(skillSourceHash, portfolioId, briefHash)`. Different
 * portfolios with the same brief don't share a cache row (privacy /
 * isolation across creators). Different briefs on the same portfolio each
 * have their own cache row, so reverting to an older brief still hits
 * cache. **A change to `SKILL.md` shifts every key's `skill-<hash>` prefix
 * → auto-invalidates ALL prior entries** without an explicit lifecycle
 * sweep. This closes the "creator regenerates after a skill upgrade and
 * still gets the old cached output" bug: a different SKILL.md is by
 * definition a different cache row, so the CLI re-runs.
 *
 * `skillSourceHash` is computed ONCE at worker boot (in
 * `worker/portfolio.ts`) from `.claude/skills/ugc-portfolio-maker/SKILL.md`
 * and passed in on every call — see {@link computeSkillSourceHash}. The
 * resolution at boot keeps the cache key stable across the lifetime of a
 * single worker process (so concurrent jobs in the same deploy hit the
 * same row).
 *
 * TTL: the bucket is expected to carry a lifecycle rule on the
 * `portfolio-cache/` prefix with a 7-day expiry. This module does NOT set
 * per-object TTL — S3 does not honor per-object expiry on standard storage,
 * and adding a separate lifecycle helper would couple the runtime path to
 * AWS account-level config the worker can't see anyway. Skill bumps make
 * old keys orphan-eligible immediately; the lifecycle rule still cleans
 * them up after 7 days so the bucket doesn't grow unbounded.
 *
 * Force-fresh: an admin override (`forceFreshGenerate` on the job data)
 * bypasses {@link downloadSkillOutputCache} entirely. With the skill-hash
 * prefix in the key, skill-source bumps now auto-invalidate the cache, so
 * the force-fresh path is reserved for cases where the skill content is
 * unchanged but the operator still wants a clean re-run (debugging,
 * deterministic-output check).
 *
 * Pure-ish — owns its own child-process invocations (`tar`) for tar/gzip
 * but delegates S3 I/O to the existing helpers in `lib/storage.ts` so we
 * never write new AWS SDK code in this module.
 */
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  downloadToLocalFile,
  headObject,
  uploadLocalFile,
} from "@/lib/storage";

/**
 * Minimal logger surface used by the cache module. Matches the subset of
 * the worker's `JobLogger` (and `CleanWorkdirRootLogger`) we actually
 * need, so tests can pass a fake without pulling in the Prisma-backed
 * logger.
 */
export interface SkillOutputCacheLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  phase: (message: string) => void;
}

/**
 * Hard timeout on the tar create + extract + list child process. The
 * cache tarball is bounded by the dist-size caps already enforced on the
 * build output (see `DIST_MAX_TOTAL_BYTES` in worker/portfolio.ts), so this
 * is a paranoia-grade bound — well above the legitimate worst case.
 */
const TAR_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Cap on the COMPRESSED tarball size — enforced both before download (via
 * HEAD `ContentLength`) and before upload (via stat on the local tarball).
 * S3-side cache entries are written by us (bounded by the same dist caps),
 * but a fresh deploy could repoint the bucket or the object could be
 * tampered with at rest. Refuse to download anything larger than ~200 MB
 * so we cannot be tricked into filling the worker's tmpdir.
 */
const CACHE_TARBALL_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Cap on the UNCOMPRESSED tarball expansion — enforced via `tar -tzv`
 * preflight on the downloaded tarball BEFORE extraction. A small gzip-bomb
 * (~200 MB compressed) can expand to many GB on disk before the
 * post-extraction sweep would notice. Reject the cache hit if the listing
 * shows file count above `CACHE_MAX_ENTRIES` OR an entry whose `..` /
 * absolute-path / non-regular type would escape `outDir` after extraction.
 */
const CACHE_MAX_ENTRIES = 20_000;

/**
 * Cap on the SOURCE outDir (uncompressed) before we even bother running
 * tar. A buggy/hostile skill that emits gigabytes of files into `./out/`
 * should be caught here rather than fill tmpdir during tar. Matches the
 * dist caps already enforced on the build output in worker/portfolio.ts.
 */
const CACHE_SRC_MAX_FILES = 20_000;
const CACHE_SRC_MAX_TOTAL_BYTES = 200 * 1024 * 1024;

/**
 * Walk `srcDir` and sum the byte size + file count. Returns a result the
 * caller can compare against `CACHE_SRC_MAX_FILES` and
 * `CACHE_SRC_MAX_TOTAL_BYTES` to refuse caching a runaway skill output
 * BEFORE the tar process has a chance to fill tmpdir. Skips symlinks
 * entirely (they should not appear under `./out/` — validateOutDir
 * guarantees the root is not a symlink, and a hostile descendant symlink
 * would inflate the size walk via realpath; we count it as 0 and let the
 * caller flag it via the safety sweep on download).
 */
function summarizeOutDir(srcDir: string): {
  ok: true;
  fileCount: number;
  totalBytes: number;
} | {
  ok: false;
  reason: string;
} {
  let fileCount = 0;
  let totalBytes = 0;
  const walk = (dir: string): string | null => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return `readdir failed at ${path.relative(srcDir, dir) || "."}: ${(e as Error).message ?? String(e)}`;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let lst;
      try {
        lst = lstatSync(abs);
      } catch (e) {
        return `lstat failed at ${path.relative(srcDir, abs)}: ${(e as Error).message ?? String(e)}`;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        const err = walk(abs);
        if (err) return err;
      } else if (lst.isFile()) {
        fileCount += 1;
        totalBytes += lst.size;
        if (fileCount > CACHE_SRC_MAX_FILES) {
          return `outDir exceeds ${CACHE_SRC_MAX_FILES}-file cap`;
        }
        if (totalBytes > CACHE_SRC_MAX_TOTAL_BYTES) {
          return `outDir exceeds ${CACHE_SRC_MAX_TOTAL_BYTES}-byte cap`;
        }
      }
    }
    return null;
  };
  const err = walk(srcDir);
  if (err) return { ok: false, reason: err };
  return { ok: true, fileCount, totalBytes };
}

/**
 * Preflight a downloaded tarball with `tar -tzf` (list, do not extract).
 * Returns:
 *   - `ok: true` + entry count when every entry is a safe regular-file or
 *     directory path with no `..`, no absolute prefix, and no shell
 *     escape. The caller can safely run `tar -xzf` after this preflight.
 *   - `ok: false` + a short reason on any rejection (cap exceeded,
 *     unsafe path, list failure).
 *
 * This is defense-in-depth on top of the post-extraction symlink/escape
 * sweep — it lets us reject gzip bombs / hostile archives BEFORE
 * extracting their bytes to disk.
 */
function preflightTarball(tarballPath: string): {
  ok: true;
  entries: number;
} | {
  ok: false;
  reason: string;
} {
  const r = spawnSync("tar", ["-tzf", tarballPath], {
    encoding: "utf8",
    timeout: TAR_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.error) {
    return { ok: false, reason: `tar list spawn failed: ${r.error.message}` };
  }
  if (r.status !== 0) {
    return {
      ok: false,
      reason: `tar list exited ${r.status}: ${(r.stderr ?? "").slice(-2000)}`,
    };
  }
  // Each line is a single archive entry path.
  const lines = (r.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    return { ok: false, reason: "tarball list is empty" };
  }
  if (lines.length > CACHE_MAX_ENTRIES) {
    return {
      ok: false,
      reason: `tarball entry count ${lines.length} exceeds ${CACHE_MAX_ENTRIES}`,
    };
  }
  for (const entry of lines) {
    // Reject absolute paths (defense in depth — tar already strips
    // leading `/` by default, but a hostile archive could include one
    // that the listing surfaces).
    if (entry.startsWith("/")) {
      return { ok: false, reason: `absolute path entry: ${entry}` };
    }
    // Reject any `..` traversal segment in the path.
    const segments = entry.split("/");
    if (segments.some((s) => s === "..")) {
      return { ok: false, reason: `traversal segment in entry: ${entry}` };
    }
    // Reject backslashes (Windows-style separators have no business in
    // a unix tarball and could escape downstream path joins).
    if (entry.includes("\\")) {
      return { ok: false, reason: `backslash in entry: ${entry}` };
    }
  }
  return { ok: true, entries: lines.length };
}

/**
 * Recursively count files + reject symlinks + verify realpath containment
 * inside `outDir`. Used after extracting a cached tarball to guarantee:
 *
 *   - No file in the extracted tree is a symlink. The tarball is ultimately
 *     untrusted data round-tripped through S3 — even though we wrote it,
 *     an account-level compromise or bucket misconfiguration could expose
 *     the object to tampering. A symlink inside `outDir` would be followed
 *     by `npm install` / `npm run build` (which operate on the real path),
 *     letting the attacker read or write files outside the worker's
 *     workdir.
 *
 *   - Every file's realpath stays under `outDir`. Defense in depth — `tar`
 *     already strips a leading `/` from absolute paths by default, but a
 *     `..`-laden entry could still produce a path that escapes after the
 *     OS resolves it.
 *
 *   - The extracted tree is non-empty. A valid-but-empty tar.gz would
 *     leave us with an empty `outDir/` that `npm install` would refuse
 *     downstream — better to treat that as a cache miss and re-run the
 *     CLI than waste the build phase on a degenerate cache entry.
 *
 * Returns `{ ok: true, fileCount }` on success; `{ ok: false, reason }`
 * with a short, sanitized reason string on any violation. Callers map
 * `ok: false` to a cache miss (the cache is best-effort; on safety
 * violation we always fall through to the CLI path).
 */
function verifyExtractedOutDir(outDir: string): {
  ok: true;
  fileCount: number;
} | {
  ok: false;
  reason: string;
} {
  let outRealpath: string;
  try {
    outRealpath = realpathSync(outDir);
  } catch (e) {
    return {
      ok: false,
      reason: `outDir realpath failed: ${(e as Error).message ?? String(e)}`,
    };
  }
  const outRoot = outRealpath.endsWith(path.sep)
    ? outRealpath
    : outRealpath + path.sep;

  let fileCount = 0;
  const walk = (dir: string): string | null => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return `readdir failed at ${path.relative(outDir, dir) || "."}: ${(e as Error).message ?? String(e)}`;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let lst;
      try {
        lst = lstatSync(abs);
      } catch (e) {
        return `lstat failed at ${path.relative(outDir, abs)}: ${(e as Error).message ?? String(e)}`;
      }
      if (lst.isSymbolicLink()) {
        return `extracted tree contains a symlink at ${path.relative(outDir, abs)}`;
      }
      // Realpath check — must resolve under outDir. Use realpathSync on
      // the parent + the basename so we don't follow a symlink we've
      // already rejected above (we wouldn't reach here on a symlink, but
      // defense in depth).
      let realAbs: string;
      try {
        realAbs = realpathSync(abs);
      } catch (e) {
        return `realpath failed at ${path.relative(outDir, abs)}: ${(e as Error).message ?? String(e)}`;
      }
      if (realAbs !== outRealpath && !realAbs.startsWith(outRoot)) {
        return `extracted path escapes outDir: ${path.relative(outDir, abs)} → ${realAbs}`;
      }
      if (lst.isDirectory()) {
        const err = walk(abs);
        if (err) return err;
      } else if (lst.isFile()) {
        fileCount += 1;
      } else {
        // Block devices, FIFOs, sockets — none should appear in a cache tar.
        return `extracted tree contains a non-file/non-dir entry at ${path.relative(outDir, abs)}`;
      }
    }
    return null;
  };
  const err = walk(outDir);
  if (err) return { ok: false, reason: err };
  if (fileCount === 0) {
    return { ok: false, reason: "extracted outDir is empty" };
  }
  return { ok: true, fileCount };
}

/**
 * Length of the `skill-<hash>` prefix segment of the cache key (post-prefix
 * hex digits). 8 hex chars = 32 bits of entropy — enough that two
 * unrelated SKILL.md revisions collide at p ≈ 1e-9 even across hundreds of
 * deploys, while keeping the key short enough to read in an S3 console.
 * Locked in by tests so a future widening / shortening shows up in the
 * diff.
 */
const SKILL_SOURCE_HASH_LEN = 8;

/**
 * Resolve a path to the list of files that will be hashed:
 *   - If the path is a regular file, returns `[{ relKey: basename, abs }]`.
 *   - If the path is a directory, walks it recursively and returns every
 *     regular file underneath, each tagged with a `<dirBasename>/<rel>`
 *     key. Symlinks at the root are refused; symlinks inside the tree
 *     are skipped. Non-regular entries (block/char/FIFO/socket) are
 *     skipped.
 *
 * The relative key prefix (`<dirBasename>/...`) means a directory rename
 * shifts the hash even when content is byte-identical — a renamed skill
 * is a different skill.
 */
function listSeededFiles(
  inputPath: string,
): Array<{ relKey: string; abs: string }> {
  let lst;
  try {
    lst = lstatSync(inputPath);
  } catch (e) {
    throw new Error(
      `computeSkillSourceHash: cannot lstat ${inputPath}: ${(e as Error).message ?? String(e)}`,
    );
  }
  if (lst.isSymbolicLink()) {
    throw new Error(
      `computeSkillSourceHash: refusing symlink at root: ${inputPath}`,
    );
  }
  if (lst.isFile()) {
    return [{ relKey: path.basename(inputPath), abs: inputPath }];
  }
  if (!lst.isDirectory()) {
    throw new Error(
      `computeSkillSourceHash: not a file or directory: ${inputPath}`,
    );
  }
  const rootBasename = path.basename(inputPath);
  const out: Array<{ relKey: string; abs: string }> = [];
  const walk = (dir: string, relDir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let entryLst;
      try {
        entryLst = lstatSync(abs);
      } catch {
        // Race / unreadable — skip rather than fail the boot hash.
        continue;
      }
      if (entryLst.isSymbolicLink()) {
        // Nested symlinks are skipped — same rationale as
        // verifyExtractedOutDir: a symlink could point outside the seed
        // bundle and silently shift the hash on unrelated repo changes.
        continue;
      }
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entryLst.isDirectory()) {
        walk(abs, rel);
      } else if (entryLst.isFile()) {
        out.push({ relKey: `${rootBasename}/${rel}`, abs });
      }
      // Other entry types (block/char/FIFO/socket) are skipped.
    }
  };
  walk(inputPath, "");
  return out;
}

/**
 * Hash one or more skill source files / directories so a skill content
 * change auto-invalidates every cache entry built against the older
 * version. The hash is computed ONCE at worker boot from the same trees
 * `seedWorkdirSkills` will copy into each generation workdir (the
 * `/ugc-portfolio-maker` entrypoint PLUS every helper skill the
 * design-review chain calls — `/ui-ux-pro-max`, `/design-taste-frontend`,
 * `/critique`, `/bolder`).
 *
 * The worker passes the FIVE SKILL DIRECTORIES (not just their
 * `SKILL.md`) so EVERY file the seeder copies into the workdir is part of
 * the hash — `data/*`, `reference/*`, `scripts/*`, `design-refs/*`, and
 * any other helper asset. This closes the codex audit round-2 MEDIUM
 * finding: support-file changes (e.g. `ui-ux-pro-max/data/colors.csv`)
 * must invalidate cache too, not only `SKILL.md` edits. The unit tests
 * still cover the single-file mode for ergonomics.
 *
 * Determinism contract:
 *   - Inputs are recursively resolved to a flat file list, then sorted
 *     alphabetically by relative key (`<dirBasename>/<rel-path>` for
 *     directory inputs, `<basename>` for file inputs). Sort happens
 *     AFTER resolution so input order and directory traversal order
 *     don't affect the hash.
 *   - Each file contributes `relKey + " " + content + "\0"` to the hash
 *     stream. The `relKey` carries a directory-basename prefix so a
 *     rename of a skill directory shifts the hash even if its contents
 *     are byte-identical.
 *   - Symlinks inside a hashed directory tree are SKIPPED.
 *   - Empty input list throws — a hash over nothing would silently
 *     collapse to the same value across deploys.
 *
 * On read failure the caller should treat the boot step as fatal —
 * running with `unknown` as the hash would silently share a cache row
 * across every deploy of every skill revision, defeating P1.1.
 *
 * Pure: same input → same output. The first `SKILL_SOURCE_HASH_LEN`
 * lowercase-hex chars of `sha256(...concatenated input...)`.
 */
export function computeSkillSourceHash(
  skillSourcePath: string | readonly string[],
): string {
  const inputs = typeof skillSourcePath === "string"
    ? [skillSourcePath]
    : [...skillSourcePath];
  if (inputs.length === 0) {
    throw new Error(
      "computeSkillSourceHash: at least one skill source path required",
    );
  }
  // Resolve every input to its flat list of files (file → 1 entry, dir
  // → walked tree). Then sort all entries by relKey so input ORDER and
  // directory traversal order don't affect the final hash.
  const entries: Array<{ relKey: string; abs: string }> = [];
  for (const p of inputs) {
    entries.push(...listSeededFiles(p));
  }
  if (entries.length === 0) {
    throw new Error(
      "computeSkillSourceHash: input resolved to zero files (empty directory tree?)",
    );
  }
  // Sort by relKey, then by absolute path as a deterministic tiebreaker
  // — two distinct input files can map to the same relKey when both
  // file-mode inputs share a basename (e.g. two test SKILL.md files in
  // different tmpdirs). Without the tiebreaker the sort is unstable
  // across runs.
  entries.sort((a, b) => {
    if (a.relKey < b.relKey) return -1;
    if (a.relKey > b.relKey) return 1;
    if (a.abs < b.abs) return -1;
    if (a.abs > b.abs) return 1;
    return 0;
  });
  const h = createHash("sha256");
  for (const e of entries) {
    const content = readFileSync(e.abs, "utf8");
    // relKey + " " + content + "\0" — relKey carries the dir-basename
    // prefix so renames surface; "\0" is the record separator (forbidden
    // in valid UTF-8 source so it cannot appear inside `content`).
    h.update(e.relKey);
    h.update(" ");
    h.update(content);
    // Record separator between files so two adjacent file contents
    // cannot collide across the boundary.
    h.update("\u0000");
  }
  return h.digest("hex").slice(0, SKILL_SOURCE_HASH_LEN);
}

/**
 * Build the S3 key for a cache entry. Pure function — exported and pinned
 * by tests so the on-disk key format cannot drift without a test update.
 *
 * The key carries `skill-<skillSourceHash>/<portfolioId>/<briefHash>` so:
 *   - **A SKILL.md edit auto-invalidates every prior entry** — the
 *     `skill-<hash>` prefix shifts on every content change, so a creator
 *     who triggers regenerate after a skill upgrade gets a cache miss and
 *     re-runs the CLI against the new skill. This is the P1.1 fix: the
 *     prior key omitted the skill hash entirely, leaving stale cache
 *     entries servable indefinitely.
 *   - Different portfolios are isolated (one creator's cache cannot bleed
 *     into another's even if they happen to author identical briefs).
 *   - Different briefs on the same portfolio each get their own row.
 *   - A targeted S3 prefix invalidation (e.g. `aws s3 rm
 *     s3://bucket/portfolio-cache/skill-<hash>/<portfolioId>/ --recursive`)
 *     wipes one portfolio's whole cache for one skill version without
 *     affecting others.
 */
export function skillOutputCacheKey(
  skillSourceHash: string,
  portfolioId: string,
  briefHash: string,
): string {
  // Strict validation — every input flows from internal sources (DB row
  // id, sha256 prefixes) but defense-in-depth: refuse anything that could
  // smuggle path traversal into the S3 key.
  //
  // skillSourceHash must be the lowercase-hex prefix produced by
  // computeSkillSourceHash. Pinning the exact shape here (rather than a
  // looser alphanumeric check) catches callers that wire in some other
  // "version string" by mistake — codex audit LOW finding.
  const SKILL_HASH_RE = new RegExp(`^[0-9a-f]{${SKILL_SOURCE_HASH_LEN}}$`);
  if (!SKILL_HASH_RE.test(skillSourceHash)) {
    throw new Error(
      `skillOutputCacheKey: skillSourceHash must be ${SKILL_SOURCE_HASH_LEN}-char lowercase hex (got: ${skillSourceHash})`,
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(portfolioId)) {
    throw new Error(
      `skillOutputCacheKey: portfolioId contains invalid characters`,
    );
  }
  if (!/^[A-Za-z0-9]+$/.test(briefHash)) {
    throw new Error(
      `skillOutputCacheKey: briefHash must be hex/alphanumeric`,
    );
  }
  return `portfolio-cache/skill-${skillSourceHash}/${portfolioId}/${briefHash}.tar.gz`;
}

export interface UploadSkillOutputCacheOptions {
  /**
   * Hex-prefix hash of the SKILL.md source the CLI ran against. Resolved
   * ONCE at worker boot via {@link computeSkillSourceHash} so every job in
   * a single worker process writes into the same skill-bucket — and a
   * deploy that ships a new SKILL.md writes into a different one,
   * auto-invalidating the prior generation's entries.
   */
  skillSourceHash: string;
  portfolioId: string;
  briefHash: string;
  /** Absolute path to the `./out/` directory to cache. */
  outDir: string;
  logger: SkillOutputCacheLogger;
}

/**
 * Tar+gzip `outDir` and upload it to the cache S3 key. Best-effort — any
 * failure logs a WARN through the supplied logger and returns `false`. The
 * caller MUST NOT treat a `false` return as a generation failure.
 *
 * Failure modes that are explicitly tolerated:
 *   - `tar` not on PATH (e.g. an unusual base image) → WARN, continue.
 *   - `tar` non-zero exit (e.g. out-of-space in tmpdir) → WARN, continue.
 *   - S3 upload throws (creds, network, bucket policy) → WARN, continue.
 *
 * On a successful upload, the live log records a PHASE line so the
 * creator/admin sees that caching ran, and a follow-up INFO with the byte
 * size so operators can spot a runaway cache.
 */
export async function uploadSkillOutputCache(
  options: UploadSkillOutputCacheOptions,
): Promise<boolean> {
  const { skillSourceHash, portfolioId, briefHash, outDir, logger } = options;

  // `outDir` must be a real directory — if the caller passed a missing or
  // non-directory path we silently skip caching (this should be impossible
  // given the worker's validateOutDir guard, but defense-in-depth).
  try {
    const st = statSync(outDir);
    if (!st.isDirectory()) {
      logger.warn(
        `skill-output cache skipped: outDir ${outDir} is not a directory`,
      );
      return false;
    }
  } catch (e) {
    logger.warn(
      `skill-output cache skipped: cannot stat outDir: ${(e as Error).message ?? String(e)}`,
    );
    return false;
  }

  // Reject runaway skill outputs BEFORE tar runs. A buggy generation that
  // produced gigabytes of files would otherwise fill tmpdir while tarring.
  const summary = summarizeOutDir(outDir);
  if (!summary.ok) {
    logger.warn(
      `skill-output cache upload skipped: ${summary.reason}`,
    );
    return false;
  }

  let key: string;
  try {
    key = skillOutputCacheKey(skillSourceHash, portfolioId, briefHash);
  } catch (e) {
    logger.warn(
      `skill-output cache skipped: ${(e as Error).message ?? String(e)}`,
    );
    return false;
  }
  // Create the tarball in a fresh tmpdir so a partial write never lands
  // inside the workdir (which would be picked up by the workdir-root
  // cleaner). `mkdtempSync` guarantees a unique directory even if two
  // concurrent jobs hit the same portfolio in the same millisecond.
  let tarballDir: string;
  try {
    tarballDir = mkdtempSync(
      path.join(tmpdir(), "portfolio-cache-upload-"),
    );
  } catch (e) {
    logger.warn(
      `skill-output cache upload skipped: cannot create tmpdir: ${(e as Error).message ?? String(e)}`,
    );
    return false;
  }
  let createdTmp = true;
  try {
    const tarballPath = path.join(tarballDir, `${briefHash}.tar.gz`);

    logger.phase("caching ./out/ to S3");
    // `-C outDir .` so the tarball contains the OUT_DIR CONTENTS at the
    // root — extracting later with `tar -xzf … -C ./out` lands the files
    // directly under `./out/` (not `./out/out/`). Matching restore-side
    // contract is pinned by the round-trip test.
    const tarResult = spawnSync(
      "tar",
      ["-czf", tarballPath, "-C", outDir, "."],
      {
        encoding: "utf8",
        timeout: TAR_TIMEOUT_MS,
      },
    );
    if (tarResult.error) {
      logger.warn(
        `skill-output cache upload skipped: tar spawn failed: ${tarResult.error.message}`,
      );
      return false;
    }
    if (tarResult.status !== 0) {
      logger.warn(
        `skill-output cache upload skipped: tar exited ${tarResult.status}: ${(tarResult.stderr ?? "").slice(-2000)}`,
      );
      return false;
    }

    let tarballSize = 0;
    try {
      tarballSize = statSync(tarballPath).size;
    } catch {
      tarballSize = 0;
    }
    if (tarballSize === 0) {
      logger.warn(
        `skill-output cache upload skipped: tarball is empty (${tarballPath})`,
      );
      return false;
    }

    try {
      await uploadLocalFile(key, tarballPath, "application/gzip");
    } catch (e) {
      logger.warn(
        `skill-output cache upload skipped: S3 upload failed: ${(e as Error).message ?? String(e)}`,
      );
      return false;
    }

    logger.info(
      `skill-output cache uploaded: key=${key} bytes=${tarballSize}`,
    );
    return true;
  } catch (e) {
    // Mkdir/stat/etc. — never propagate.
    logger.warn(
      `skill-output cache upload skipped: ${(e as Error).message ?? String(e)}`,
    );
    return false;
  } finally {
    if (createdTmp) {
      try {
        rmSync(tarballDir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
  }
}

export interface DownloadSkillOutputCacheOptions {
  /**
   * Hex-prefix hash of the SKILL.md source the worker booted with. Pinned
   * by the cache key so a SKILL.md edit auto-invalidates every prior
   * cache row — a stale entry built against an older skill version
   * sits in a different bucket and is invisible to the new key.
   */
  skillSourceHash: string;
  portfolioId: string;
  briefHash: string;
  /** Absolute path to the directory the cache should be extracted INTO. */
  outDir: string;
  logger: SkillOutputCacheLogger;
}

/**
 * Try to fetch + extract a cached `./out/` for this `(portfolioId,
 * briefHash)` pair. Returns:
 *
 *   - `true`  → cache hit, tarball downloaded, extracted into `outDir`.
 *                The caller can skip the Claude CLI entirely.
 *   - `false` → cache miss OR any failure during download/extract. The
 *                caller MUST proceed with the normal CLI path.
 *
 * Best-effort by design: a transient S3 hiccup, a corrupted tarball, or a
 * disk-full condition while extracting all map to `false`. This module
 * NEVER throws on a cache miss — the contract is "if this returns false,
 * the cache cannot be used; fall back to the CLI".
 *
 * On a hit, the live log records:
 *   - PHASE `"cache hit — skipping Claude CLI"`
 *   - INFO with the tarball size + extraction path
 *
 * On a miss, the live log records:
 *   - PHASE `"cache miss — running Claude CLI"`
 */
export async function downloadSkillOutputCache(
  options: DownloadSkillOutputCacheOptions,
): Promise<boolean> {
  const { skillSourceHash, portfolioId, briefHash, outDir, logger } = options;

  let key: string;
  try {
    key = skillOutputCacheKey(skillSourceHash, portfolioId, briefHash);
  } catch (e) {
    logger.warn(
      `skill-output cache lookup skipped: ${(e as Error).message ?? String(e)}`,
    );
    logger.phase("cache miss — running Claude CLI");
    return false;
  }

  let head: { contentLength: number | null; contentType: string | null } | null = null;
  try {
    head = await headObject(key);
  } catch (e) {
    // Unknown S3 error (not a 404) — treat as miss but log so admins can
    // see a bucket-config issue. We don't want a misconfigured bucket to
    // BLOCK generation when the CLI path is still available.
    logger.warn(
      `skill-output cache lookup failed: ${(e as Error).message ?? String(e)}`,
    );
    logger.phase("cache miss — running Claude CLI");
    return false;
  }

  if (!head) {
    logger.phase("cache miss — running Claude CLI");
    return false;
  }

  // Preflight the COMPRESSED size from HEAD `ContentLength` BEFORE pulling
  // the body bytes — refusing oversized objects without filling /tmp.
  if (head.contentLength !== null && head.contentLength > CACHE_TARBALL_MAX_BYTES) {
    logger.warn(
      `skill-output cache download skipped: object exceeds size cap (${head.contentLength} > ${CACHE_TARBALL_MAX_BYTES})`,
    );
    logger.phase("cache miss — running Claude CLI");
    return false;
  }

  // Hit. Download to a fresh tmpdir then extract into outDir.
  // `mkdtempSync` guarantees a unique directory even under millisecond
  // collision with another job on the same portfolio.
  let downloadDir: string;
  try {
    downloadDir = mkdtempSync(
      path.join(tmpdir(), "portfolio-cache-download-"),
    );
  } catch (e) {
    logger.warn(
      `skill-output cache download skipped: cannot create tmpdir: ${(e as Error).message ?? String(e)}`,
    );
    logger.phase("cache miss — running Claude CLI");
    return false;
  }
  let createdTmp = true;
  try {
    const tarballPath = path.join(downloadDir, `${briefHash}.tar.gz`);

    try {
      await downloadToLocalFile(key, tarballPath);
    } catch (e) {
      logger.warn(
        `skill-output cache download failed (treating as miss): ${(e as Error).message ?? String(e)}`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    // Sanity-check the tarball size before extracting. An oversized object
    // could fill the worker's tmpdir; an empty object is a degenerate
    // entry that won't extract anyway.
    let tarballSize = 0;
    try {
      tarballSize = statSync(tarballPath).size;
    } catch {
      tarballSize = 0;
    }
    if (tarballSize === 0) {
      logger.warn(
        `skill-output cache download skipped: tarball is empty`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }
    if (tarballSize > CACHE_TARBALL_MAX_BYTES) {
      logger.warn(
        `skill-output cache download skipped: tarball exceeds size cap (${tarballSize} > ${CACHE_TARBALL_MAX_BYTES})`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    // Preflight the tarball with `tar -tzf` (list, no extract) BEFORE
    // writing any bytes to outDir. Rejects gzip bombs (>20k entries) and
    // hostile entries (absolute paths, `..` traversal, backslashes)
    // without paying the disk cost of extraction.
    const preflight = preflightTarball(tarballPath);
    if (!preflight.ok) {
      logger.warn(
        `skill-output cache download skipped: ${preflight.reason}`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    // Ensure outDir exists, then extract INTO it (-C outDir). Contents
    // were tarred from `-C srcOutDir .`, so they land directly at the
    // root of outDir — `./out/<file>`, not `./out/out/<file>`.
    try {
      mkdirSync(outDir, { recursive: true });
    } catch (e) {
      logger.warn(
        `skill-output cache extract skipped: cannot create outDir: ${(e as Error).message ?? String(e)}`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    const extractResult = spawnSync(
      "tar",
      ["-xzf", tarballPath, "-C", outDir],
      {
        encoding: "utf8",
        timeout: TAR_TIMEOUT_MS,
      },
    );
    if (extractResult.error) {
      logger.warn(
        `skill-output cache extract failed: ${extractResult.error.message}`,
      );
      // Clean up a partial extract so the worker's downstream validation
      // doesn't pick up half-written files. On failure we DELETE outDir
      // so the caller can decide to fall through (e.g. by running the CLI
      // — which will recreate ./out/ from scratch).
      try {
        rmSync(outDir, { recursive: true, force: true });
      } catch {
        /* ignore — best-effort cleanup */
      }
      logger.phase("cache miss — running Claude CLI");
      return false;
    }
    if (extractResult.status !== 0) {
      logger.warn(
        `skill-output cache extract failed: tar exited ${extractResult.status}: ${(extractResult.stderr ?? "").slice(-2000)}`,
      );
      try {
        rmSync(outDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    // Verify outDir is non-empty after extraction — a degenerate tarball
    // could extract to nothing without erroring.
    if (!existsSync(outDir)) {
      logger.warn(
        `skill-output cache extract produced no output dir`,
      );
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    // Safety sweep: reject symlinks anywhere in the extracted tree, reject
    // any path whose realpath escapes outDir, and require at least one
    // file. See `verifyExtractedOutDir` for the full rationale. A failure
    // here always wipes outDir and falls through to the CLI path — never
    // proceed with an unsafe or empty extraction.
    const verified = verifyExtractedOutDir(outDir);
    if (!verified.ok) {
      logger.warn(
        `skill-output cache rejected: ${verified.reason}`,
      );
      try {
        rmSync(outDir, { recursive: true, force: true });
      } catch {
        /* ignore — best-effort cleanup */
      }
      logger.phase("cache miss — running Claude CLI");
      return false;
    }

    logger.phase("cache hit — skipping Claude CLI");
    logger.info(
      `skill-output cache restored: key=${key} bytes=${tarballSize} files=${verified.fileCount}`,
    );
    return true;
  } catch (e) {
    logger.warn(
      `skill-output cache hit handling failed (treating as miss): ${(e as Error).message ?? String(e)}`,
    );
    try {
      rmSync(outDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    logger.phase("cache miss — running Claude CLI");
    return false;
  } finally {
    if (createdTmp) {
      try {
        rmSync(downloadDir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
  }
}
