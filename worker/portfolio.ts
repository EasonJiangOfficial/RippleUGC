/**
 * Portfolio Generation Worker — runs as a separate Railway service.
 *
 * Processes "generate-portfolio" jobs:
 *   1. Load Portfolio + Job, run the stale-job guard.
 *   2. Build brief.json (form + 2h signed asset URLs) into a temp workdir.
 *   3. Copy the base scaffold, download assets.
 *   4. Run the Claude Code CLI headless ( /ugc-portfolio-maker ) — auth via a
 *      baked-in subscription credential, NOT ANTHROPIC_API_KEY (no token cost).
 *      stdout/stderr are STREAMED line-by-line into PortfolioJobLog so the
 *      creator + admin UIs can show the build live.
 *   5. `npm install && npm run build` → static dist/.
 *   6. Deploy to Vercel as the portfolio's own project, alias the subdomain.
 *   7. Portfolio → LIVE_TRIAL (+ 3-day trial window).
 *
 * Every failure path captures a structured `GenerationError` with a phase
 * tag and a context payload (exit code, tails, workdir snapshot) so the
 * admin Portfolio Detail view can show the user "why" without re-running.
 *
 * Also runs the hourly lifecycle cron: take down expired trials, hard-delete
 * purged portfolios, send 24h reminders.
 *
 * Start with: npx tsx worker/portfolio.ts
 *
 * Required env (worker service):
 *  - REDIS_URL, DATABASE_URL, DIRECT_URL
 *  - AWS_* / S3_BUCKET_NAME              (asset download + purge)
 *  - VERCEL_TOKEN, VERCEL_TEAM_ID, PORTFOLIO_BASE_DOMAIN
 *  - CLAUDE_CODE_OAUTH_TOKEN             (headless subscription auth — from
 *                                         `claude setup-token`)
 *  - RESEND_API_KEY, RESEND_FROM
 *  - PORTFOLIO_MAX_GENERATIONS_PER_DAY   (optional cap)
 *  - PORTFOLIO_API_FALLBACK=1            (optional — allow ANTHROPIC_API_KEY)
 */
import "dotenv/config";
import { createHash } from "crypto";
import { execSync, spawn } from "child_process";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  createWriteStream,
  rmSync,
  cpSync,
  readdirSync,
  readFileSync,
  lstatSync,
  openSync,
  closeSync,
  fstatSync,
  constants as fsConstants,
} from "fs";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "os";
import path from "path";
import { Worker, Job } from "bullmq";
import cron from "node-cron";
// Redis distributed lock — keeps the hourly lifecycle sweep single-run across
// portfolio-worker replicas (architecture P0-2).
import { withCronLock } from "@/lib/cron-lock";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { prisma } from "@/lib/prisma";
import { buildBrief } from "@/lib/portfolio/brief";
import { getLiveExamplesForPortfolio } from "@/lib/portfolio/live-examples-db";
import type { LiveExamplePick } from "@/lib/portfolio/live-examples";
import {
  PORTFOLIO_QUEUE_NAME,
  type PortfolioJobData,
} from "@/lib/portfolio/queue";
import {
  createPortfolioProject,
  deployStaticSite,
  addProjectDomain,
  removeProjectDomain,
  deleteProject,
  subdomainFor,
  type StaticFile,
} from "@/lib/portfolio/vercel";
import {
  markLiveTrial,
  recordTakeDown,
  deletePortfolioRow,
  shouldTakeDown,
  shouldPurge,
  shouldSendReminder,
  trialMsRemaining,
  markPortfolioPaidFree,
} from "@/lib/portfolio/lifecycle";
import {
  isPortfolioFreeForEmail,
  isPortfolioFreeForId,
} from "@/lib/portfolio/entitlement";
import {
  reserveDailyGenerationSlot,
  releaseDailyGenerationSlot,
  claimTrialReminder,
} from "@/lib/portfolio/rate-limit";
import { getPortfolioSettings } from "@/lib/portfolio/settings";
import { buildClaudeChildEnv } from "@/lib/claude/child-env";
import {
  createCliHeartbeat,
  formatTimeoutShort,
  resolveCliTimeoutMs,
  MAX_CLI_TIMEOUT_MS,
  resolvePortfolioModel,
} from "@/lib/portfolio/cli-runtime";
import {
  seedWorkdirSkills,
  seedWorkdirProjectSettings,
  PORTFOLIO_SKILL_NAMES,
} from "@/lib/portfolio/seed-workdir";
import { seedDesignRefs } from "@/lib/portfolio/seed-design-refs";
import { cleanWorkdirRoot } from "@/lib/portfolio/clean-workdir-root";
import { validateDistDir, validateOutDir } from "@/lib/portfolio/validate-out-dir";
import {
  computeSkillSourceHash,
  downloadSkillOutputCache,
  skillOutputCacheKey,
  uploadSkillOutputCache,
} from "@/lib/portfolio/skill-output-cache";
import { logPlanMd } from "@/lib/portfolio/plan-md-log";
import {
  sendPortfolioLiveEmail,
  sendGenerationFailedEmail,
  sendAdminFailureAlert,
  sendTrialReminderEmail,
  sendTakenDownEmail,
} from "@/lib/portfolio/email";
import { createMagicLink, buildStatusUrl } from "@/lib/portfolio/magic-link";
import { deleteStorageObject } from "@/lib/storage";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import { createJobLogger, type JobLogger } from "@/lib/portfolio/job-log";
import {
  GenerationError,
  type GenerationErrorContext,
  type GenerationErrorPhase,
  isGenerationError,
  snapshotWorkdir,
  tail,
} from "@/lib/portfolio/generation-error";
import { expectedDistDir } from "@/lib/portfolio/dist-path";
import { sanitizeLogEntry } from "@/lib/portfolio/log-sanitize";

// ─── Job-skip signal ─────────────────────────────────────────────────────────

/**
 * Non-failure short-circuit thrown by {@link generatePortfolio} when the job
 * row points at a target that should NOT consume a retry — the row no longer
 * needs generating (deleted portfolio, already-succeeded job) or the run
 * should be deferred (daily cap exhausted).
 *
 * The worker catch distinguishes these from real {@link GenerationError}s:
 *   - `kind: "no-op"`   → the target is gone or already done. Mark the job
 *                         row terminal (FAILED w/ phase=SKIPPED for audit,
 *                         OR succeeded if it already was). Do NOT touch the
 *                         portfolio row, do NOT email the creator, do NOT
 *                         alert admins, do NOT rethrow (so BullMQ stops
 *                         retrying).
 *   - `kind: "retry"`   → defer to a later time (daily cap). Persist a
 *                         RATE_LIMIT phase tag, do NOT email the creator,
 *                         do NOT alert admins, and rethrow so BullMQ's
 *                         backoff handles redelivery without flipping the
 *                         portfolio to GENERATION_FAILED on attempt
 *                         exhaustion.
 *
 * Consolidated codex review: previously these threw bare Errors, which the
 * worker treated as phase=UNKNOWN failures and could overwrite a DELETED
 * portfolio → GENERATION_FAILED, overwrite a SUCCEEDED job → FAILED, or
 * burn the 2-attempt retry budget on a daily-cap that's been hit and won't
 * lift within 60s.
 */
class PortfolioJobSkip extends Error {
  readonly kind: "no-op" | "retry";

  constructor(kind: "no-op" | "retry", message: string) {
    super(message);
    this.name = "PortfolioJobSkip";
    this.kind = kind;
  }
}

function isPortfolioJobSkip(e: unknown): e is PortfolioJobSkip {
  return e instanceof PortfolioJobSkip;
}

// ─── Constants ───────────────────────────────────────────────────────────────

/**
 * Hard timeout for the Claude CLI run — resolved per-job from the
 * `CLAUDE_CLI_TIMEOUT_MS` env var by {@link resolveCliTimeoutMs}, with a
 * 25-minute default. The headless CLI legitimately runs ~10-15 min during
 * portfolio generation; the older 12-minute ceiling was tripping legitimate
 * jobs (an earlier successful run took ~10 min from spawn to first stdout,
 * and natural variance pushed retries over the wire). Invalid env values
 * (non-numeric, < 60s, > 60min) clamp back to the default with a WARN
 * emitted through the live JobLogger so the operator notices.
 */
/** Hard timeout for `npm install` + `npm run build`. */
const BUILD_TIMEOUT_MS = 8 * 60 * 1000;
/**
 * Repo root — resolved from `process.cwd()` which is `/app` on Railway and
 * the project root in local dev. Used to locate both the base scaffold AND
 * the `.claude/skills/` directory we seed into each generation workdir.
 */
const REPO_ROOT = path.resolve(process.cwd());
/** Repo-relative path to the base scaffold. */
const SCAFFOLD_DIR = path.resolve(REPO_ROOT, "portfolio-scaffold");
/**
 * Absolute paths to every SKILL DIRECTORY the worker hashes into the
 * cache key — one per skill `seedWorkdirSkills` copies into a generation
 * workdir. Hashing the whole directory (not just `SKILL.md`) closes the
 * codex audit round-2 MEDIUM finding: support-file changes
 * (`data/*`, `reference/*`, `scripts/*`, `design-refs/*`) must also
 * invalidate cache, since the seeder ships them verbatim into every
 * generation workdir.
 *
 * `computeSkillSourceHash` walks each directory recursively, sorts every
 * file by repo-relative key, and hashes `<dirBasename>/<rel> " "
 * <content> NUL` per file — see that function for the determinism
 * contract.
 *
 * Pinned here (rather than computed inside the cache module) so the
 * worker — which already owns repo-root resolution + the boot/fail-fast
 * sequence — surfaces a missing-skill failure at startup instead of on
 * the first job.
 */
const PORTFOLIO_SKILL_DIRS = PORTFOLIO_SKILL_NAMES.map((name) =>
  path.resolve(REPO_ROOT, ".claude/skills", name),
);
/** Per-asset download timeout. */
const ASSET_DOWNLOAD_TIMEOUT_MS = 90 * 1000;
/**
 * Per-asset download size cap. Covers the 100 MB EXAMPLE_VIDEO upload cap with
 * slack (images are far smaller). `downloadTo` streams to disk and enforces
 * this with a running byte counter, so a large clip never buffers fully in
 * memory — the cap bounds disk, not RAM.
 */
const ASSET_MAX_BYTES = 105 * 1024 * 1024;
/**
 * Caps on the generated `dist/` so a runaway (or video-heavy) build can't
 * blow up the worker or the static bundle. Sized for the EXAMPLE_VIDEO
 * showcase: per-file covers one 100 MB clip; the per-submission 250 MB upload
 * aggregate (MAX_TOTAL_UPLOAD_BYTES) binds total video bytes well under this
 * total, leaving image/JS/CSS headroom, so a valid form never trips it.
 */
const DIST_MAX_FILES = 2000;
const DIST_MAX_FILE_BYTES = 105 * 1024 * 1024;
const DIST_MAX_TOTAL_BYTES = 500 * 1024 * 1024;

/**
 * Redact anything that looks like a secret from untrusted child-process
 * output before it is persisted (DB / emails / logs). The generated build can
 * run arbitrary npm scripts; their stdout/stderr must never carry env values
 * verbatim into `portfolio.generationError` or an admin alert.
 */
function redactSecrets(text: string): string {
  let out = text;
  // Mask the literal values of every env var that looks sensitive.
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || value.length < 6) continue;
    if (!/(KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|DATABASE_URL|REDIS_URL|DSN)/i.test(key)) {
      continue;
    }
    out = out.split(value).join(`[redacted:${key}]`);
  }
  // Generic key-shaped strings (AWS keys, bearer tokens, long hex/base64).
  out = out
    .replace(/AKIA[0-9A-Z]{16}/g, "[redacted]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[redacted]");
  return out;
}

// ─── Boot: install CLIs + write subscription credentials ─────────────────────

/** Install a CLI by name if not already on PATH. Best-effort. */
function ensureCli(name: string, npmPackage: string): void {
  try {
    execSync(`which ${name}`, { stdio: "ignore" });
    console.log(`[portfolio-worker] ${name} found`);
  } catch {
    console.log(`[portfolio-worker] Installing ${npmPackage}...`);
    try {
      execSync(`npm install -g ${npmPackage}`, { stdio: "inherit" });
      console.log(`[portfolio-worker] ${name} installed ✓`);
    } catch (e) {
      console.warn(`[portfolio-worker] Failed to install ${name}:`, e);
    }
  }
}

/**
 * Verify the headless Claude Code auth token is present. The `claude` CLI
 * reads `CLAUDE_CODE_OAUTH_TOKEN` natively for non-interactive auth on a
 * subscription (generated via `claude setup-token`), so no credential file
 * needs writing — the spawned CLI inherits it from the worker's env.
 * Intentionally NOT setting ANTHROPIC_API_KEY (no metered API spend).
 */
function checkClaudeAuth(): void {
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) {
    console.warn(
      "[portfolio-worker] CLAUDE_CODE_OAUTH_TOKEN not set — generation will fail until configured",
    );
    return;
  }
  console.log("[portfolio-worker] Claude Code OAuth token present ✓");
}

/**
 * Resolve the SKILL.md source hash ONCE at worker boot — fail fast on a
 * missing skill source so a misconfigured deploy doesn't silently start
 * sharing one cache row across every skill revision (the P1.1 bug this
 * fix exists for).
 *
 * Stored at module scope so every job in this worker process uses the
 * same hash for the lifetime of the deploy. The cache module accepts the
 * hash on every call, but we resolve it here (not lazily per-job) so:
 *   - The cost is paid once.
 *   - A skill-source bump requires a redeploy — there is no live "skill
 *     reload" that would leave concurrent jobs writing to two different
 *     cache buckets.
 *   - The boot log clearly records which skill version this worker
 *     process is bound to (visible in Railway).
 */
function resolveSkillSourceHashOrThrow(): string {
  try {
    const hash = computeSkillSourceHash(PORTFOLIO_SKILL_DIRS);
    console.log(
      `[portfolio-worker] skill bundle hash: ${hash} (over ${PORTFOLIO_SKILL_DIRS.length} skill directories, content + helpers)`,
    );
    return hash;
  } catch (e) {
    throw new Error(
      `[portfolio-worker] Cannot hash skill directories at ${PORTFOLIO_SKILL_DIRS.join(", ")}: ` +
        `${(e as Error).message ?? String(e)}. ` +
        "The cache key depends on this hash to auto-invalidate on skill bumps — " +
        "refusing to start without it.",
    );
  }
}

/**
 * Validate the AWS env vars at boot — fail fast.
 *
 * Without this, missing/empty AWS credentials surface inside the AWS SDK at
 * S3 presign time (during `buildBrief()`) with the cryptic message
 * `"Resolved credential object is not valid"` — emitted by
 * `@smithy/signature-v4`'s `validateResolvedCredentials`. That has been
 * mistaken for a Claude Code auth failure before. We throw at startup so
 * the portfolio worker process refuses to consume jobs it cannot finish;
 * Railway will surface the crash with the missing env list in plain text
 * instead of every job rotating through the queue and failing customers.
 */
function requireAwsConfig(): void {
  const missing: string[] = [];
  if (!process.env.AWS_ACCESS_KEY_ID?.trim()) missing.push("AWS_ACCESS_KEY_ID");
  if (!process.env.AWS_SECRET_ACCESS_KEY?.trim()) {
    missing.push("AWS_SECRET_ACCESS_KEY");
  }
  if (!process.env.S3_BUCKET_NAME?.trim()) missing.push("S3_BUCKET_NAME");
  if (missing.length > 0) {
    throw new Error(
      `[portfolio-worker] Missing required AWS env vars: ${missing.join(", ")}. ` +
        "Configure these on the Railway portfolio-worker service before starting.",
    );
  }
  console.log("[portfolio-worker] AWS S3 credentials present ✓");
}

// Validate config BEFORE doing any installation work — fail fast on a
// misconfigured deploy so Railway shows the missing-env error directly.
requireAwsConfig();
ensureCli("claude", "@anthropic-ai/claude-code");
ensureCli("vercel", "vercel");
checkClaudeAuth();
/**
 * Hash of the SKILL.md the cache key is namespaced by — resolved at boot,
 * frozen for the worker process's lifetime. A SKILL.md edit lands a new
 * deploy with a different hash; the cache prefix shifts and ALL stale
 * entries from the prior skill version become invisible to the new key.
 */
const SKILL_SOURCE_HASH = resolveSkillSourceHashOrThrow();

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Kill an entire process group on timeout — both the immediate child and any
 * descendants it has forked. `spawn` was called with `detached: true`, which
 * promotes the child to a process group leader, so `process.kill(-pid)`
 * reaches every process in that group (POSIX semantics). Without this,
 * `npm install`-spawned node/esbuild helpers and `claude`-spawned
 * subprocesses would orphan on timeout and burn worker minutes.
 */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    // Negative pid → signal the whole process group on POSIX.
    process.kill(-pid, "SIGKILL");
  } catch {
    // Fallback — at least try the immediate child.
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* nothing more we can do */
    }
  }
}

/**
 * Recursively collect every file in a directory as { relativePath, buffer }.
 *
 * The `dist/` is produced by an LLM-generated build, so it is untrusted: a
 * runaway build could emit thousands of files or a multi-GB asset and OOM the
 * worker. Enforce file-count / per-file / total-bytes caps while walking.
 */
function collectStaticFiles(rootDir: string): StaticFile[] {
  const out: StaticFile[] = [];
  let totalBytes = 0;

  // Threat model and TOCTOU scope:
  //
  // The worker invokes `npm install --ignore-scripts` and `npm run build`
  // on LLM-generated dist/. `--ignore-scripts` prevents lifecycle hooks
  // from running with worker secrets, so the LLM cannot ship a malicious
  // postinstall script. The Astro build itself is a single short-lived
  // process — by the time `collectStaticFiles` runs, that process has
  // EXITED. There is no concurrent attacker process in our threat model.
  //
  // We DO still defend against passive attacker-content (a symlink left
  // in dist/ pointing outside) and the narrow TOCTOU window of an LLM
  // that spawns a long-running background process from the build script
  // itself. Defenses:
  //
  //   1. `validateDistDir` (called at the call site) lstat+realpath
  //      checks `dist/` against `siteDir` containment before this walk.
  //   2. Every `walk(dir)` entry re-lstats the directory path. A swap
  //      between parent readdir and `walk(child)` is caught here.
  //   3. Dirent entries flagged as symlinks are SKIPPED (not deployed).
  //   4. `entry.isFile()` is opened with `openSync(O_NOFOLLOW)` so a
  //      final-component swap from regular file → symlink produces
  //      ELOOP. The fd is then used for `fstatSync` (size + isFile) and
  //      `readFileSync(fd)` — both bind to the inode at open time, not
  //      the path, so a subsequent rename doesn't redirect the read.
  //
  // A fully race-free directory walk would require `openat()`/`fdopendir()`
  // (POSIX), which Node.js's `fs` module does not expose. The remaining
  // ancestor-symlink TOCTOU between the per-walk lstat and `readdirSync`
  // would require an active concurrent attacker process inside the
  // already-exited build container — outside our threat model.
  //
  // Throw GenerationError("BUILD") rather than bare Error so the structured
  // failure context attached by the worker tags this as a BUILD failure (not
  // UNKNOWN) — admins instantly see which phase blew the limit.
  const walk = (dir: string): void => {
    // TOCTOU re-check: a hostile build script may swap this directory for
    // a symlink between parent readdir and now. Re-lstat the path itself
    // (not via the parent Dirent) so we catch the swap.
    try {
      const dirLst = lstatSync(dir);
      if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) {
        const kind = dirLst.isSymbolicLink()
          ? "symlink"
          : dirLst.isFile()
            ? "file"
            : "other";
        throw new GenerationError(
          "BUILD",
          `dist/ subdir ${path.relative(rootDir, dir) || "."} is not a real directory at walk time (found: ${kind})`,
          {
            notes:
              "TOCTOU: a directory was swapped for a symlink/file between " +
              "the parent readdir and the recursive walk into it. Refusing " +
              "to traverse.",
          },
        );
      }
    } catch (e) {
      if (isGenerationError(e)) throw e;
      throw new GenerationError(
        "BUILD",
        `Failed to lstat dist/ subdir ${path.relative(rootDir, dir) || "."}: ${(e as Error).message ?? String(e)}`,
        { notes: "lstatSync threw inside collectStaticFiles walk" },
      );
    }

    let dirEntries;
    try {
      dirEntries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      throw new GenerationError(
        "BUILD",
        `Failed to read dist/ subdir ${path.relative(rootDir, dir)}: ${(e as Error).message ?? String(e)}`,
        { notes: "readdirSync threw inside collectStaticFiles" },
      );
    }
    for (const entry of dirEntries) {
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        // Symlinks inside dist/ are not deployed. We don't fail the build
        // (a stray symlink is recoverable), but we never traverse / read
        // through one — the Dirent classifier already returns false for
        // both isDirectory and isFile on a symlink, so the branches below
        // would also skip it. This explicit `continue` makes the intent
        // unambiguous for future readers.
        continue;
      }
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        if (out.length >= DIST_MAX_FILES) {
          throw new GenerationError(
            "BUILD",
            `dist/ exceeds the ${DIST_MAX_FILES}-file limit`,
            { notes: `file-count cap (${DIST_MAX_FILES})` },
          );
        }
        // TOCTOU-safe file read: open the path with O_NOFOLLOW so a
        // symlink swap between parent `readdirSync` and our open syscall
        // produces ELOOP instead of opening the attacker target. Then
        // `fstatSync` the FILE DESCRIPTOR (not the path) for size +
        // file-type, and `readFileSync(fd)` reads from the same fd. Any
        // hostile path swap that happens between `openSync` and the
        // subsequent fstat/read affects the path, not the open fd —
        // POSIX guarantees the fd stays bound to the inode it opened.
        let fd: number | null = null;
        try {
          try {
            // O_NOFOLLOW: refuse to open a symlink at the final path
            // component. Combined with the Dirent.isSymbolicLink() skip
            // above (which discards symlinks seen by readdir), this
            // closes the TOCTOU window between readdir and open.
            fd = openSync(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
          } catch (e) {
            const errno = (e as NodeJS.ErrnoException).code;
            // ELOOP = O_NOFOLLOW saw a symlink at the final component;
            // ENOENT = race between readdir and open. Either way, skip
            // this entry — never deploy attacker content.
            if (errno === "ELOOP" || errno === "ENOENT") continue;
            throw new GenerationError(
              "BUILD",
              `Failed to open dist/ file ${path.relative(rootDir, abs)}: ${(e as Error).message ?? String(e)}`,
              { notes: `openSync threw inside collectStaticFiles (errno=${errno ?? "?"})` },
            );
          }

          let fstat;
          try {
            fstat = fstatSync(fd);
          } catch (e) {
            throw new GenerationError(
              "BUILD",
              `Failed to fstat dist/ file ${path.relative(rootDir, abs)}: ${(e as Error).message ?? String(e)}`,
              { notes: "fstatSync threw inside collectStaticFiles" },
            );
          }
          if (!fstat.isFile()) {
            // The fd is bound to something that isn't a regular file —
            // skip safely.
            continue;
          }

          const size = fstat.size;
          if (size > DIST_MAX_FILE_BYTES) {
            throw new GenerationError(
              "BUILD",
              `dist/ file ${path.relative(rootDir, abs)} exceeds the per-file size limit`,
              { notes: `per-file cap (${DIST_MAX_FILE_BYTES}B)` },
            );
          }
          totalBytes += size;
          if (totalBytes > DIST_MAX_TOTAL_BYTES) {
            throw new GenerationError(
              "BUILD",
              "dist/ exceeds the total size limit",
              { notes: `total-size cap (${DIST_MAX_TOTAL_BYTES}B)` },
            );
          }

          let data: Buffer;
          try {
            // `readFileSync(fd)` reads from the OPEN fd, which still
            // points at the file we lstat'd above. A subsequent rename
            // of the path doesn't change the inode the fd is bound to.
            data = readFileSync(fd);
          } catch (e) {
            throw new GenerationError(
              "BUILD",
              `Failed to read dist/ file ${path.relative(rootDir, abs)}: ${(e as Error).message ?? String(e)}`,
              { notes: "readFileSync(fd) threw inside collectStaticFiles" },
            );
          }
          out.push({
            file: path.relative(rootDir, abs).split(path.sep).join("/"),
            data,
          });
        } finally {
          // Always close the fd to avoid leaking handles even on the
          // GenerationError throw paths above. `closeSync` on a null fd
          // is a no-op via the guard.
          if (fd !== null) {
            try {
              closeSync(fd);
            } catch {
              // best effort — fd will be reaped at process exit anyway.
            }
          }
        }
      }
    }
  };
  walk(rootDir);
  return out;
}

/**
 * Download a signed URL to a local file, with a hard timeout and a byte cap.
 * `dest` is verified to stay inside `boundary` — defense in depth against a
 * traversal-shaped `localFile` ever reaching here.
 */
async function downloadTo(
  url: string,
  dest: string,
  boundary: string,
): Promise<void> {
  const resolvedDest = path.resolve(dest);
  const root = path.resolve(boundary) + path.sep;
  if (!resolvedDest.startsWith(root)) {
    throw new Error("asset destination escapes the assets directory");
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    ASSET_DOWNLOAD_TIMEOUT_MS,
  );
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`asset download failed: ${res.status}`);

    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > ASSET_MAX_BYTES) {
      throw new Error("asset exceeds the size limit");
    }
    if (!res.body) throw new Error("asset download returned no body");

    // Stream the body to disk instead of buffering it whole. EXAMPLE_VIDEO
    // clips are tens of MB and all assets download concurrently
    // (Promise.all), so an `arrayBuffer()` per asset could pile up hundreds
    // of MB of live Buffers and OOM the worker. Streaming keeps memory at
    // ~one chunk per download; a running counter still enforces
    // ASSET_MAX_BYTES (covers servers that omit/understate content-length).
    let received = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.byteLength;
        if (received > ASSET_MAX_BYTES) {
          cb(new Error("asset exceeds the size limit"));
          return;
        }
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
      counter,
      createWriteStream(resolvedDest),
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a shell command in a directory with a timeout, streaming stdout/stderr
 * into the job logger. Throws `GenerationError(BUILD, ...)` on a non-zero
 * exit, carrying the redacted output tail in context.
 *
 * Replaces the old spawnSync-based runIn: that version's output was only
 * available after the process finished, and the tail was truncated to 2 KB.
 */
async function runInStream(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  logger: JobLogger,
  phase: GenerationErrorPhase,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let stdoutBuf = "";
    let stderrBuf = "";
    // `detached: true` makes the child the leader of a new process group so
    // we can SIGKILL its whole subtree on timeout (npm spawns node/esbuild;
    // claude spawns its own helpers). Without this, `child.kill()` only
    // signals the immediate child and the orphaned descendants linger until
    // they hit a system OOM — burning Railway minutes.
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env },
      detached: true,
    });

    const lineBuffers: Record<"stdout" | "stderr", string> = {
      stdout: "",
      stderr: "",
    };
    const onChunk = (
      stream: "stdout" | "stderr",
      chunk: Buffer,
    ): void => {
      const text = chunk.toString("utf8");
      if (stream === "stdout") stdoutBuf += text;
      else stderrBuf += text;
      // Cap retained tail at 64 KB per stream — sufficient for diagnostics
      // and bounded vs. a chatty build.
      if (stdoutBuf.length > 64 * 1024) {
        stdoutBuf = stdoutBuf.slice(-64 * 1024);
      }
      if (stderrBuf.length > 64 * 1024) {
        stderrBuf = stderrBuf.slice(-64 * 1024);
      }
      lineBuffers[stream] += text;
      let nl: number;
      while ((nl = lineBuffers[stream].indexOf("\n")) !== -1) {
        const line = lineBuffers[stream].slice(0, nl);
        lineBuffers[stream] = lineBuffers[stream].slice(nl + 1);
        const redacted = redactSecrets(line);
        if (stream === "stdout") logger.stdout(redacted);
        else logger.stderr(redacted);
      }
    };
    child.stdout.on("data", (c: Buffer) => onChunk("stdout", c));
    child.stderr.on("data", (c: Buffer) => onChunk("stderr", c));

    let timedOut = false;
    const killTimer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(killTimer);
      reject(
        new GenerationError(phase, `${command} failed to spawn: ${err.message}`, {
          stdoutTail: tail(redactSecrets(stdoutBuf)),
          stderrTail: tail(redactSecrets(stderrBuf)),
          durationMs: Date.now() - startedAt,
        }),
      );
    });

    child.on("close", (code) => {
      clearTimeout(killTimer);
      // Flush any trailing partial line.
      if (lineBuffers.stdout.trim()) {
        logger.stdout(redactSecrets(lineBuffers.stdout));
      }
      if (lineBuffers.stderr.trim()) {
        logger.stderr(redactSecrets(lineBuffers.stderr));
      }
      const durationMs = Date.now() - startedAt;
      if (timedOut) {
        reject(
          new GenerationError(
            phase,
            `${command} timed out after ${timeoutMs}ms`,
            {
              exitCode: code,
              durationMs,
              stdoutTail: tail(redactSecrets(stdoutBuf)),
              stderrTail: tail(redactSecrets(stderrBuf)),
            },
          ),
        );
        return;
      }
      if (code !== 0) {
        reject(
          new GenerationError(
            phase,
            `${command} exited ${code}`,
            {
              exitCode: code,
              durationMs,
              stdoutTail: tail(redactSecrets(stdoutBuf)),
              stderrTail: tail(redactSecrets(stderrBuf)),
            },
          ),
        );
        return;
      }
      resolve({ stdout: stdoutBuf, stderr: stderrBuf });
    });
  });
}

/** Detect a Claude-CLI rate-limit signal in its output. */
function isRateLimited(output: string): boolean {
  return /rate.?limit|429|usage limit|too many requests/i.test(output);
}

/**
 * Spawn the Claude CLI and stream its output. Mirrors `runInStream` but
 * with Claude-specific exit handling (rate-limit detection, phase split
 * between CLI_SPAWN / CLI_TIMEOUT / CLI_NONZERO).
 */
async function runClaudeCli(
  workdir: string,
  apiFallbackOn: boolean,
  logger: JobLogger,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  const prompt =
    "Run /ugc-portfolio-maker against ./brief.json and ./assets, " +
    "output the finished static site source into ./out";
  // Pin the generation model explicitly. Without `--model` the headless CLI
  // falls back to the subscription's default tier (Sonnet-class) and so does
  // the Step-7 review subagent panel (subagents inherit the parent model),
  // running the design work below the model it was tuned against. Defaults to
  // Opus 4.8; override per deployment via PORTFOLIO_MODEL.
  const model = resolvePortfolioModel(process.env, logger);
  logger.info(`[portfolio-worker] generation model: ${model}`);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let stdoutBuf = "";
    let stderrBuf = "";
    let timedOut = false;

    let child;
    try {
      child = spawn(
        "claude",
        ["-p", prompt, "--model", model, "--permission-mode", "acceptEdits"],
        {
          cwd: workdir,
          env: buildClaudeChildEnv(process.env, apiFallbackOn),
          // See runInStream — detach so we can kill the whole subtree on timeout.
          detached: true,
        },
      );
    } catch (err) {
      reject(
        new GenerationError(
          "CLI_SPAWN",
          `Could not spawn claude CLI: ${(err as Error).message ?? String(err)}`,
          { durationMs: Date.now() - startedAt },
        ),
      );
      return;
    }

    // Heartbeat: emit an INFO row every minute of silence so the live log
    // never goes mysteriously quiet during the legitimate 10-15 min Claude
    // generation window. `touch()` retires the heartbeat permanently the
    // moment Claude emits the first chunk (touch === stop per spec); the
    // `error` and `close` handlers also call `stop()` so the timer is
    // always released. The heartbeat is its own log line via logger.info —
    // NOT appended to stdoutBuf/stderrBuf so it never contaminates the
    // GenerationError tails.
    const heartbeat = createCliHeartbeat({ logger });
    const lineBuffers: Record<"stdout" | "stderr", string> = {
      stdout: "",
      stderr: "",
    };
    const onChunk = (stream: "stdout" | "stderr", chunk: Buffer): void => {
      heartbeat.touch();
      const text = chunk.toString("utf8");
      if (stream === "stdout") stdoutBuf += text;
      else stderrBuf += text;
      if (stdoutBuf.length > 64 * 1024) {
        stdoutBuf = stdoutBuf.slice(-64 * 1024);
      }
      if (stderrBuf.length > 64 * 1024) {
        stderrBuf = stderrBuf.slice(-64 * 1024);
      }
      lineBuffers[stream] += text;
      let nl: number;
      while ((nl = lineBuffers[stream].indexOf("\n")) !== -1) {
        const line = lineBuffers[stream].slice(0, nl);
        lineBuffers[stream] = lineBuffers[stream].slice(nl + 1);
        const redacted = redactSecrets(line);
        if (stream === "stdout") logger.stdout(redacted);
        else logger.stderr(redacted);
      }
    };
    child.stdout.on("data", (c: Buffer) => onChunk("stdout", c));
    child.stderr.on("data", (c: Buffer) => onChunk("stderr", c));

    const killTimer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(killTimer);
      heartbeat.stop();
      reject(
        new GenerationError(
          "CLI_SPAWN",
          `Could not spawn claude CLI: ${err.message}`,
          {
            durationMs: Date.now() - startedAt,
            stdoutTail: tail(redactSecrets(stdoutBuf)),
            stderrTail: tail(redactSecrets(stderrBuf)),
          },
        ),
      );
    });

    child.on("close", (code) => {
      clearTimeout(killTimer);
      heartbeat.stop();
      if (lineBuffers.stdout.trim()) {
        logger.stdout(redactSecrets(lineBuffers.stdout));
      }
      if (lineBuffers.stderr.trim()) {
        logger.stderr(redactSecrets(lineBuffers.stderr));
      }
      const durationMs = Date.now() - startedAt;
      const combined = `${stdoutBuf}\n${stderrBuf}`;
      if (timedOut) {
        reject(
          new GenerationError(
            "CLI_TIMEOUT",
            `Claude CLI timed out after ${timeoutMs}ms`,
            {
              exitCode: code,
              durationMs,
              stdoutTail: tail(redactSecrets(stdoutBuf)),
              stderrTail: tail(redactSecrets(stderrBuf)),
            },
          ),
        );
        return;
      }
      if (code !== 0) {
        if (isRateLimited(combined)) {
          reject(
            new GenerationError(
              "CLI_NONZERO",
              "Claude CLI rate-limited — job will back off and retry",
              {
                exitCode: code,
                durationMs,
                stdoutTail: tail(redactSecrets(stdoutBuf)),
                stderrTail: tail(redactSecrets(stderrBuf)),
                notes: "rate-limit",
              },
            ),
          );
          return;
        }
        reject(
          new GenerationError(
            "CLI_NONZERO",
            `Claude CLI exited ${code}`,
            {
              exitCode: code,
              durationMs,
              stdoutTail: tail(redactSecrets(stdoutBuf)),
              stderrTail: tail(redactSecrets(stderrBuf)),
            },
          ),
        );
        return;
      }
      resolve({ stdout: stdoutBuf, stderr: stderrBuf });
    });
  });
}

// ─── Generation pipeline ─────────────────────────────────────────────────────

interface GenerationOutcome {
  vercelProjectId: string;
  deploymentUrl: string;
  subdomain: string;
}

async function generatePortfolio(
  data: PortfolioJobData,
  logger: JobLogger,
): Promise<GenerationOutcome> {
  const { portfolioId, jobId } = data;

  // 1. Load + stale-job guard.
  //
  // These guards throw PortfolioJobSkip("no-op") rather than bare Errors so
  // the worker catch doesn't (a) overwrite a DELETED portfolio to
  // GENERATION_FAILED, (b) overwrite a SUCCEEDED job row to FAILED, or
  // (c) email the creator about a failure on a portfolio they cancelled.
  // See PortfolioJobSkip definition above.
  const portfolio = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    include: { assets: true },
  });
  if (!portfolio) {
    throw new PortfolioJobSkip(
      "no-op",
      `Portfolio ${portfolioId} not found — stale enqueue, skipping`,
    );
  }
  if (portfolio.status === "DELETED") {
    throw new PortfolioJobSkip(
      "no-op",
      `Portfolio ${portfolioId} is deleted — skipping`,
    );
  }

  const jobRow = await prisma.portfolioJob.findUnique({ where: { id: jobId } });
  if (!jobRow) {
    throw new PortfolioJobSkip(
      "no-op",
      `PortfolioJob ${jobId} not found — stale enqueue, skipping`,
    );
  }
  if (jobRow.status === "SUCCEEDED") {
    throw new PortfolioJobSkip(
      "no-op",
      `Job ${jobId} already succeeded — stale enqueue, skipping`,
    );
  }

  // 2. Daily generation cap (operational protection). The cap is
  // admin-configurable via PortfolioSettings; fall back to the env var if the
  // settings row can't be read.
  //
  // Cap-exhausted is NOT a portfolio failure — the daily cap windows reset
  // at UTC midnight. We throw PortfolioJobSkip("retry") so BullMQ backs off
  // without burning the 2-attempt retry budget against a transient
  // operational limit, and the worker catch does NOT mark the portfolio
  // GENERATION_FAILED or email the creator.
  //
  // The reservation is keyed by `jobId` (the PortfolioJob row id) so it is
  // IDEMPOTENT across the 2 BullMQ attempts — a retry of the same job reuses
  // its already-held slot instead of double-counting against the daily cap.
  // The slot is RELEASED below on any path that doesn't spend real Claude-CLI
  // cost: a skill-output cache hit (no CLI run) or a failure before/at the CLI
  // step. `cliConsumedSlot` flips true only once we've actually run the CLI to
  // completion (the spend the cap exists to bound); the `finally` releases the
  // slot whenever it was reserved but the CLI never really ran.
  const settings = await getPortfolioSettings().catch(() => null);
  const slotOk = await reserveDailyGenerationSlot(
    settings?.maxGenerationsPerDay,
    jobId,
  );
  if (!slotOk) {
    throw new PortfolioJobSkip(
      "retry",
      "Daily generation cap reached — job deferred until the next UTC day",
    );
  }
  // True once the reservation should be KEPT (a real CLI run happened). Until
  // then, the `finally` releases the slot so cache hits / early failures don't
  // leak daily-cap capacity.
  let cliConsumedSlot = false;

  // Declared before the try so the `finally` (slot release + workdir cleanup)
  // can see them. The two status-flip updates below live INSIDE the try so a
  // DB error there also releases the reserved slot instead of leaking it.
  const workdir = path.join(tmpdir(), `portfolio-${portfolioId}-${Date.now()}`);
  let briefHash = "";
  try {
    await prisma.portfolioJob.update({
      where: { id: jobId },
      data: { status: "RUNNING", startedAt: new Date() },
    });
    await prisma.portfolio.update({
      where: { id: portfolioId },
      data: { status: "GENERATING" },
    });

    logger.phase("preparing workdir");
    // 3. Copy scaffold + write brief + assets.
    if (!existsSync(SCAFFOLD_DIR)) {
      throw new GenerationError(
        "BRIEF_BUILD",
        `Base scaffold not found at ${SCAFFOLD_DIR}`,
      );
    }
    try {
      mkdirSync(workdir, { recursive: true });
      cpSync(SCAFFOLD_DIR, workdir, {
        recursive: true,
        filter: (src) =>
          !src.includes("node_modules") && !src.includes(`${path.sep}dist`),
      });
    } catch (e) {
      // ENOSPC, EPERM, etc. — surface as BRIEF_BUILD with the OS error
      // message so admins immediately see "tmpdir is full" rather than UNKNOWN.
      throw new GenerationError(
        "BRIEF_BUILD",
        `Failed to prepare workdir: ${(e as Error).message ?? String(e)}`,
        { notes: "mkdir/cpSync threw — likely disk space or permissions" },
      );
    }
    logger.info(`workdir ready at ${workdir}`);

    logger.phase("resolving admin brand library");
    const adminBrandIds = (
      portfolio.formData as { brands?: { brandId?: string }[] } | null
    )?.brands
      ?.map((b) => b.brandId)
      .filter((x): x is string => Boolean(x)) ?? [];
    // Only resolve brand ids that point at an *active* admin-library brand —
    // `formData.brands[].brandId` is public input; an arbitrary id must never
    // pull an inactive/internal brand's name + logo into the generated site.
    const adminBrands = adminBrandIds.length
      ? await prisma.portfolioBrand.findMany({
          where: { id: { in: adminBrandIds }, active: true },
          select: { id: true, name: true, logoPath: true },
        })
      : [];

    // Live example videos — resolve the CURRENT top picks for the saved
    // connected-account selection. Resolved FRESH on every build (the
    // selection persists, the videos never freeze): the brief gets a
    // build-time snapshot for correct static HTML, and the deployed site
    // re-hydrates from the public live endpoint between builds. Best-effort:
    // a pick failure degrades to a manual-style build (WARN, never fail the
    // job over a showcase nicety).
    let livePicks: LiveExamplePick[] | null = null;
    if (portfolio.liveExamplesEnabled) {
      if (!portfolio.publicId) {
        logger.warn(
          "live examples enabled but publicId missing — building without live examples",
        );
      } else {
        logger.phase("picking live example videos from connected accounts");
        livePicks = await getLiveExamplesForPortfolio(portfolio).catch((e) => {
          logger.warn(
            `live example pick failed (continuing without): ${(e as Error).message ?? String(e)}`,
          );
          return null;
        });
        logger.info(
          `live examples: ${livePicks?.length ?? 0} video(s) picked across ${
            new Set((livePicks ?? []).map((p) => p.brand ?? "organic")).size
          } brand bucket(s) from ${portfolio.liveExampleAccountIds.length} account(s)`,
        );
      }
    }

    logger.phase("writing brief + signing assets");
    let brief;
    try {
      brief = await buildBrief({
        portfolio,
        assets: portfolio.assets,
        adminBrands,
        feedback: jobRow.feedback,
        liveExamples: livePicks,
      });
    } catch (e) {
      // S3 presign failure is the typical culprit here ("Resolved credential
      // object is not valid" when AWS_* are missing).
      throw new GenerationError(
        "ASSET_SIGNING",
        `Failed to sign assets: ${(e as Error).message ?? String(e)}`,
        { notes: "buildBrief threw" },
      );
    }

    // Write a sanitized brief for the skill: assets are already downloaded to
    // ./assets, so blank out the short-lived signed S3 URLs — the skill only
    // needs `localFile`, and a leaked signed URL could otherwise be copied
    // into the published static site. The `signedUrl` key is kept (the
    // scaffold's brief.schema.json requires it) but carries no live URL.
    //
    // Construct the SANITIZED brief here BEFORE asset download so the
    // brief hash is computed against it. The raw `brief` contains
    // freshly-presigned S3 URLs whose query string (X-Amz-Date,
    // X-Amz-Signature, ...) is REGENERATED on every run — hashing the
    // raw brief would make the hash non-deterministic and the
    // skill-output cache would never hit. The sanitized brief blanks
    // signedUrl to "", so identical inputs produce identical hashes
    // across retries. See lib/portfolio/skill-output-cache.ts.
    const sanitizedBrief = {
      ...brief,
      assets: brief.assets.map((a) => ({ ...a, signedUrl: "" })),
    };

    briefHash = createHash("sha256")
      .update(JSON.stringify(sanitizedBrief))
      .digest("hex")
      .slice(0, 16);
    logger.info(`brief hash: ${briefHash}`);

    const assetsDir = path.join(workdir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    const failedAssetIds: string[] = [];
    await Promise.all(
      brief.assets.map((a) =>
        downloadTo(
          a.signedUrl,
          path.join(assetsDir, path.basename(a.localFile)),
          assetsDir,
        ).catch((e) => {
          // Per-asset failures don't fail the whole job — the original code
          // intentionally tolerates this. Log so admins can see which one.
          failedAssetIds.push(a.id);
          logger.warn(`asset ${a.id} skipped: ${(e as Error).message ?? String(e)}`);
        }),
      ),
    );
    // Surface a single high-visibility summary when any asset failed to
    // download. We still proceed (tolerate-and-continue, by design), but the
    // generated site may now reference missing images — without this summary
    // that fact was buried in per-asset WARN lines and invisible in the job
    // log's terminal phase. ERROR level so admins polling the job log see it.
    if (failedAssetIds.length > 0) {
      logger.error(
        `${failedAssetIds.length}/${brief.assets.length} asset(s) failed to download and are MISSING from the published site: ${failedAssetIds.join(", ")}`,
      );
    }
    try {
      writeFileSync(
        path.join(workdir, "brief.json"),
        JSON.stringify(sanitizedBrief, null, 2),
      );
    } catch (e) {
      // Disk-full / read-only mount — tag as BRIEF_BUILD so the failure phase
      // is meaningful (we have NOT yet invoked the CLI).
      throw new GenerationError(
        "BRIEF_BUILD",
        `Failed to write brief.json: ${(e as Error).message ?? String(e)}`,
        { briefHash, notes: "writeFileSync threw" },
      );
    }
    logger.info(`brief.json written (${brief.assets.length} assets)`);

    // 4. Skill-output cache lookup — skip the 10-15 min Claude CLI on retry.
    //
    // The brief is fully validated and its hash is now known. The
    // `(skillSourceHash, portfolioId, briefHash)` triple uniquely
    // identifies the work the Claude CLI would do, so we can short-circuit
    // the expensive step by restoring a cached `./out/` from S3 if one
    // was stashed by a previous successful CLI run against the SAME
    // skill source. The skill-source hash is the codex P1.1 fix —
    // without it, a SKILL.md edit would still hit stale cache.
    //
    // Admin override: `forceFreshGenerate` on the job data bypasses the
    // cache lookup entirely. After P1.1 a SKILL.md change already
    // auto-invalidates cache (different hash prefix → different S3
    // namespace), so this flag is now reserved for same-skill-source
    // debugging / deterministic-output verification.
    //
    // Best-effort by design: any failure during cache lookup or extract
    // returns `false`, the worker logs a WARN, and we fall through to
    // the normal CLI path as if there had been a cache miss. See
    // lib/portfolio/skill-output-cache.ts for the contract.
    const siteDir = path.join(workdir, "out");
    const forceFresh = data.forceFreshGenerate === true;
    if (forceFresh) {
      logger.info(
        "forceFreshGenerate=true — bypassing skill-output cache lookup",
      );
    }
    const cacheHit = forceFresh
      ? false
      : await downloadSkillOutputCache({
          skillSourceHash: SKILL_SOURCE_HASH,
          portfolioId,
          briefHash,
          outDir: siteDir,
          logger,
        });

    if (!cacheHit) {
      // 4a. Seed the workdir with the custom skills the Claude CLI must invoke.
      //
      // The CLI resolves skills relative to its `cwd` (and ancestors). Our
      // workdir lives under `os.tmpdir()` whose ancestors contain no
      // `.claude/skills/`, so without this step the CLI only sees its
      // BUILT-IN skills and reports `/ugc-portfolio-maker` as "not in the
      // list of available skills" — the run finishes cleanly without ever
      // producing `./out`, which surfaces downstream as an OUT_MISSING
      // failure with no useful root cause in the log.
      //
      // Phase tag is `BRIEF_BUILD` (matches the rest of the pre-CLI setup
      // phase) so a missing source skill or a disk-full failure here shows
      // up next to brief.json / asset-download failures in the admin panel.
      logger.phase("seeding workdir with skill + scaffold");
      const seedResult = seedWorkdirSkills({ repoRoot: REPO_ROOT, workdir });
      logger.info(
        `seeded skills: ${seedResult.seeded.join(", ")} → ${seedResult.destSkillsDir}`,
      );

      // 4a-bis. Copy the repo's `.claude/settings.json` into the workdir so
      // the spawned Claude CLI picks up the project-level MCP declarations
      // (specifically the 21st.dev `magic` MCP). Best-effort: when the
      // settings file is absent the seeding is a no-op and the CLI runs
      // with whatever MCPs its global config / env declares — see
      // SKILL.md "21st.dev `magic` MCP — selective usage".
      try {
        const settingsResult = seedWorkdirProjectSettings({
          repoRoot: REPO_ROOT,
          workdir,
        });
        if (settingsResult.copied) {
          logger.info(`seeded project .claude/settings.json → ${settingsResult.dest}`);
        } else {
          logger.info(
            "no repo .claude/settings.json — skill runs with global MCP config only",
          );
        }
      } catch (e) {
        // GenerationError("BRIEF_BUILD") from a real I/O failure. Re-throw
        // so the worker tags this as a setup-phase failure rather than
        // silently swallowing disk-full at workdir seed time.
        throw e;
      }

      // 4b. Prune the seeded `design-refs/` to just the references picked
      // for THIS brief. The skill reads the surviving refs as its "style
      // bible" — keeping the focused set instead of the full corpus reduces
      // the noise the design-review chain has to sift through. Best-effort:
      // a failure here does NOT fail the job — the skill is allowed to run
      // with the full corpus (or none), see SKILL.md "Design references".
      try {
        const refsResult = seedDesignRefs({
          repoRoot: REPO_ROOT,
          workdir,
          vibe: brief.form.aesthetic.vibe,
          niche: brief.form.niches?.[0],
          logger,
        });
        logger.info(
          `design-refs picked for vibe=${brief.form.aesthetic.vibe}: [${refsResult.kept.join(", ") || "none"}]`,
        );
      } catch (e) {
        logger.warn(
          `design-refs seeding failed (best-effort): ${(e as Error).message ?? String(e)}`,
        );
      }

      // 5. Run the Claude Code CLI headless against the skill.
      // The metered ANTHROPIC_API_KEY fallback is gated on either the admin
      // `PortfolioSettings.apiFallbackEnabled` toggle OR the legacy
      // PORTFOLIO_API_FALLBACK=1 env var.
      const apiFallbackOn =
        settings?.apiFallbackEnabled === true ||
        process.env.PORTFOLIO_API_FALLBACK === "1";
      // Resolve the timeout per-job so a Railway env tweak picks up on the
      // next run without a redeploy; invalid values clamp to the default and
      // emit a WARN via the logger (visible in the live admin/creator feed).
      const cliTimeoutMs = resolveCliTimeoutMs(process.env, logger);
      logger.phase(
        `spawning claude CLI (apiFallback=${apiFallbackOn ? "on" : "off"}, timeout=${formatTimeoutShort(cliTimeoutMs)})`,
      );
      // Force subscription auth by DELETING `ANTHROPIC_API_KEY` from the child
      // env when fallback is off, and strip an empty/whitespace inherited
      // value so it can't shadow `CLAUDE_CODE_OAUTH_TOKEN`. See
      // lib/claude/child-env.ts. (Note: the AWS SDK emits a similarly-worded
      // `"Resolved credential object is not valid"` error when AWS_* env vars
      // are unset — that is unrelated to Claude auth and is caught earlier by
      // the S3 client in lib/storage.ts.)
      try {
        await runClaudeCli(workdir, apiFallbackOn, logger, cliTimeoutMs);
      } catch (e) {
        // Re-throw with workdir snapshot context for OUT_MISSING-style debugging.
        if (isGenerationError(e)) {
          const snap = snapshotWorkdir(workdir, (p) =>
            readdirSync(p, { withFileTypes: true })
              // LLM-emitted filenames may carry newlines / ANSI escapes — see
              // lib/portfolio/log-sanitize.ts. Sanitize before they land in
              // GenerationError.context (admin-readable).
              .map((d) => sanitizeLogEntry(`${d.name}${d.isDirectory() ? "/" : ""}`)),
          );
          throw new GenerationError(e.phase, e.message, {
            ...e.context,
            workdirEntries: snap.entries,
            workdirChecks: snap.checks,
            briefHash,
          });
        }
        throw e;
      }
      // The CLI ran to completion — this is the real Claude-CLI spend the daily
      // cap exists to bound, so KEEP the reserved slot (the `finally` will not
      // release it). Cache hits skip this branch entirely, so their slot is
      // released below.
      cliConsumedSlot = true;
      logger.phase("claude CLI exited cleanly — checking ./out");
    }

    // 6. Build the generated site.
    //
    // `./out/` must be a REAL directory inside the workdir. The skill is
    // LLM-authored from untrusted public input — a hostile run could create
    // `out` as a symlink pointing outside the workdir (which would cause
    // `npm install` + `npm run build` to operate on a directory we don't
    // own), or as a regular file. We require lstat-isDirectory + realpath
    // containment under the workdir before either the cleanup step or the
    // build runs. Validation is in lib/portfolio/validate-out-dir.ts so it
    // is unit-testable without booting the worker.
    //
    // This validation runs on BOTH paths (cache hit + cache miss). On a
    // cache hit we just extracted into `./out/`, but the tarball is
    // ultimately user data round-tripped through S3 — we still re-validate
    // before npm install touches it.
    validateOutDir({
      workdir,
      siteDir,
      briefHash,
      snapshot: () =>
        snapshotWorkdir(workdir, (p) =>
          readdirSync(p, { withFileTypes: true })
            // LLM-emitted filenames may carry newlines / ANSI escapes — see
            // lib/portfolio/log-sanitize.ts. Sanitize before they land in
            // GenerationError.context (admin-readable).
            .map((d) =>
              sanitizeLogEntry(`${d.name}${d.isDirectory() ? "/" : ""}`),
            ),
        ),
    });
    logger.info("./out directory present");

    // Surface the design plan (Step 2.5 contract) into the live log.
    //
    // Why here: this runs BEFORE the npm install / build steps so the
    // plan is visible to the admin / creator alongside the per-step
    // progress, and on BOTH paths (cache hit AND fresh CLI run) since
    // ./out/_meta/plan.md rides into the S3 tarball with the rest of
    // ./out/. Without this echo the live regen log captured every other
    // Step 2.5 checkpoint (`Final Gate /critique` checklist, divergence
    // counts, etc.) but never the plan itself — admins debugging a
    // regen had no record of what the skill planned.
    //
    // The canonical path is <workdir>/out/_meta/plan.md (per SKILL.md
    // Step 2.5). The helper also falls back to <workdir>/plan.md (the
    // workdir-root miswrite path, preserved by the workdir-root cleanup
    // step's allowlist) so the live log still shows the plan even if
    // Claude wrote it to the wrong place. Both paths are best-effort:
    // read failures log a WARN and never fail the job (the plan is an
    // audit/observability artifact, not a build dependency).
    //
    // Belt-and-braces: wrap the whole thing in try/catch so a future
    // contract change to skillOutputCacheKey (which validates its
    // inputs + throws on malformed strings) cannot fail an otherwise-
    // healthy generation. The current call is provably safe —
    // SKILL_SOURCE_HASH resolves at boot, portfolioId is DB-vetted,
    // briefHash is sha256 hex — but observability paths must never
    // gate the build pipeline.
    try {
      logPlanMd({
        workdir,
        logger,
        // S3 cache key the full plan rides into — echoed alongside
        // the truncated body so an admin debugging a regen can pull
        // the full plan from S3 even if the live log truncated it.
        s3CacheKey: skillOutputCacheKey(
          SKILL_SOURCE_HASH,
          portfolioId,
          briefHash,
        ),
      });
    } catch (e) {
      // logPlanMd itself is throw-safe, but the s3CacheKey computation
      // could theoretically throw on a future input-validation change.
      // Swallow + WARN so the build proceeds.
      logger.warn(
        `plan-md: log step failed (continuing): ${(e as Error).message ?? String(e)}`,
      );
    }

    // 6a. Cache the skill output for the NEXT retry.
    //
    // Only on the CLI path (cacheHit === false) — re-uploading a tarball
    // we just downloaded would be wasteful and risk introducing identity
    // drift if tar's compression isn't deterministic across runs.
    //
    // Best-effort: any failure logs a WARN and continues. A failed cache
    // write must NEVER fail the job — the generation has already succeeded
    // at this point and the deploy step is still ahead. See
    // lib/portfolio/skill-output-cache.ts.
    if (!cacheHit) {
      await uploadSkillOutputCache({
        skillSourceHash: SKILL_SOURCE_HASH,
        portfolioId,
        briefHash,
        outDir: siteDir,
        logger,
      });
    }

    // Defensive cleanup of the WORKDIR ROOT before building `./out/`.
    //
    // The worker copied the entire `portfolio-scaffold/` contents into the
    // workdir root (line ~738) so the skill could read the template. That
    // copy includes the scaffold's `tsconfig.json`, which extends
    // `"astro/tsconfigs/strict"`. When Astro builds `./out/`, it walks UP
    // from `./out/src/pages/*.astro` looking for a tsconfig, finds the
    // workdir-root one, and tries to resolve `astro/*` from a directory that
    // has NO `node_modules` (because `npm install` runs inside `./out/`
    // only). That kills the build with:
    //   [astro:build] failed to resolve "extends":"astro/tsconfigs/strict"
    //                 Cannot find module 'astro/tsconfigs/strict/tsconfig.json'
    // See lib/portfolio/clean-workdir-root.ts for the full failure mode.
    //
    // The skill has finished and `./out/` exists at this point, so the
    // scaffold leftovers at the workdir root are no longer needed. Strip
    // every non-allowlisted direct child. The cleanup is DIRECT-CHILDREN
    // ONLY — nothing inside `./out/`, `.claude/`, `assets/`, or any other
    // preserved entry is touched.
    logger.phase("cleaning workdir root before build");
    const cleanResult = cleanWorkdirRoot({ workdir, logger });
    logger.info(
      `workdir root cleanup: ${cleanResult.removed.length} removed, ${cleanResult.preserved.length} preserved`,
    );

    // `--ignore-scripts`: the generated `out/package.json` is LLM-authored
    // from untrusted public input — never let dependency install hooks
    // (preinstall/postinstall) run with the worker's production secrets.
    logger.phase("npm install (generated site)");
    await runInStream(
      "npm",
      ["install", "--no-audit", "--no-fund", "--ignore-scripts"],
      siteDir,
      BUILD_TIMEOUT_MS,
      logger,
      "BUILD",
    );

    logger.phase("npm run build (generated site)");
    await runInStream("npm", ["run", "build"], siteDir, BUILD_TIMEOUT_MS, logger, "BUILD");

    // Astro defaults `outDir` to `./dist` relative to project root, and the
    // project root for our run is the npm cwd (`siteDir`). So the build
    // output MUST land at `<siteDir>/dist/`. The formula is centralized in
    // `expectedDistDir(npmCwd)` and pinned by
    // __tests__/lib/portfolio-dist-path.test.ts — do not inline it here or
    // the colocated regression test will not catch a future drift.
    const distDir = expectedDistDir(siteDir);
    // Symlink-escape guard on dist/. The LLM-authored Astro config could set
    // `outDir` to a path outside the workdir (or write `dist` as a symlink
    // to an outside dir). Without this, `collectStaticFiles()` would
    // traverse + deploy files we don't own. lstat rejects symlinks at the
    // path itself; realpath catches symlink chains/bind mounts.
    let distLst;
    try {
      distLst = lstatSync(distDir);
    } catch {
      distLst = null;
    }
    const distKind = !distLst
      ? "missing"
      : distLst.isSymbolicLink()
        ? "symlink"
        : distLst.isDirectory()
          ? "directory"
          : distLst.isFile()
            ? "file"
            : "other";
    if (distKind !== "directory") {
      // Two-level snapshot — capture both:
      //   (a) the workdir ROOT, so we can spot the LLM-builds-in-wrong-place
      //       failure mode (e.g. Astro wrote to `<workdir>/dist/` because the
      //       skill modified `astro.config.mjs` or built from the wrong cwd).
      //   (b) the siteDir (npm cwd), so we can see what Astro produced inside
      //       what it considered the project root.
      // Both are written to the live log AND the structured error context so
      // operators see "which dirs DO exist" without re-running.
      // The generated site is LLM-authored from untrusted public input — a
      // hostile build could name a file with embedded newlines, ANSI
      // escapes, or other control characters that mangle the persisted log
      // row and the admin display. `sanitizeLogEntry` (from
      // lib/portfolio/log-sanitize.ts — kept as a shared helper so other
      // snapshot/log call sites can use the same formula) JSON-encodes
      // each entry so control characters surface as visible escape
      // sequences rather than acting on the terminal / log row / admin UI.
      const rootSnap = snapshotWorkdir(workdir, (p) =>
        readdirSync(p, { withFileTypes: true })
          .map((d) => sanitizeLogEntry(`${d.name}${d.isDirectory() ? "/" : ""}`)),
      );
      const siteSnap = snapshotWorkdir(siteDir, (p) =>
        readdirSync(p, { withFileTypes: true })
          .map((d) => sanitizeLogEntry(`${d.name}${d.isDirectory() ? "/" : ""}`)),
      );
      const relDist = path.relative(workdir, distDir) || ".";
      const relSite = path.relative(workdir, siteDir) || ".";
      logger.warn(
        `BUILD: expected dist at ${relDist} ` +
          `but it is ${distKind}. workdir root entries: [${rootSnap.entries.join(", ")}]; ` +
          `site dir entries: [${siteSnap.entries.join(", ")}]`,
      );
      logger.warn(
        `BUILD: workdir-root output-dir checks: ${JSON.stringify(rootSnap.checks)}; ` +
          `site-dir output-dir checks: ${JSON.stringify(siteSnap.checks)}`,
      );
      throw new GenerationError(
        "BUILD",
        distKind === "symlink"
          ? "Generated site dist/ is a symlink — refusing to deploy"
          : `Generated site build produced no dist/ output (found: ${distKind})`,
        {
          // workdirEntries/checks carry the WORKDIR ROOT snapshot — this is
          // the most useful view for spotting "build wrote one level up"
          // bugs. siteDir info goes in `notes`.
          //
          // Notes composition: the GenerationError sanitizer keeps the LAST
          // ~4 KB of `notes` (tail-truncates the front). Put the volume-y
          // siteDir entries FIRST and the key invariant — "expected distDir
          // under npm cwd" — LAST, so a huge dir listing truncates from the
          // front and the diagnostic line is always preserved.
          workdirEntries: rootSnap.entries,
          workdirChecks: rootSnap.checks,
          briefHash,
          notes:
            `siteDir entries=[${siteSnap.entries.join(", ")}]; ` +
            `siteDir checks=${JSON.stringify(siteSnap.checks)}; ` +
            `expected distDir=${relDist} (under npm cwd ${relSite}); found=${distKind}`,
        },
      );
    }
    // Belt-and-braces: dist/ is a real directory by lstat, but verify its
    // realpath is still inside siteDir (catches bind-mounts / future
    // symlink-chain tricks that lstat-isSymbolicLink alone misses).
    // Throws GenerationError("BUILD", ...) on escape.
    validateDistDir({ siteDir, distDir, briefHash });
    const files = collectStaticFiles(distDir);
    if (files.length === 0) {
      throw new GenerationError("BUILD", "dist/ is empty", { briefHash });
    }
    logger.info(`dist/ contains ${files.length} files`);

    // 7. Deploy to Vercel — reuse the project on regenerations.
    logger.phase("deploying to Vercel");
    let vercelProjectId = portfolio.vercelProjectId;
    if (!vercelProjectId) {
      const project = await createPortfolioProject(portfolio.slug).catch((e) => {
        throw new GenerationError(
          "DEPLOY",
          `createPortfolioProject failed: ${(e as Error).message ?? String(e)}`,
          { briefHash },
        );
      });
      vercelProjectId = project.id;
      // Persist the project id immediately. If a later step (deploy / domain)
      // fails and the job retries, the retry must REUSE this project instead
      // of creating a second orphaned Vercel project on every attempt.
      // Wrap as DEPLOY — if THIS write fails the retry would orphan the
      // newly-created Vercel project (no record on our side) and re-create
      // it on the next attempt, which can hit a name conflict and dead-end.
      try {
        await prisma.portfolio.update({
          where: { id: portfolioId },
          data: { vercelProjectId },
        });
      } catch (e) {
        throw new GenerationError(
          "DEPLOY",
          `Failed to persist vercelProjectId after createProject: ${(e as Error).message ?? String(e)}`,
          {
            briefHash,
            notes: `created vercelProjectId=${vercelProjectId} but DB update failed — manual cleanup required`,
          },
        );
      }
    }
    const deployment = await deployStaticSite({
      projectName: `pf-${portfolio.slug}`,
      files,
    }).catch((e) => {
      throw new GenerationError(
        "DEPLOY",
        `deployStaticSite failed: ${(e as Error).message ?? String(e)}`,
        { briefHash },
      );
    });
    const subdomain = subdomainFor(portfolio.slug);
    try {
      await addProjectDomain(vercelProjectId, subdomain);
    } catch (e) {
      // A "domain already attached" error is expected on a regeneration (the
      // project keeps its domain). On an INITIAL run a genuine failure means
      // the site would be unreachable — surface it so the job retries.
      const msg = e instanceof Error ? e.message : String(e);
      const alreadyAttached = /409|already|exists|in use/i.test(msg);
      if (!alreadyAttached) {
        logger.warn(`addProjectDomain failed: ${msg}`);
        throw new GenerationError(
          "DEPLOY",
          `Could not attach subdomain ${subdomain}: ${msg}`,
          { briefHash },
        );
      }
      logger.info(`subdomain ${subdomain} already attached — ok`);
    }
    logger.phase("deploy complete");

    return {
      vercelProjectId,
      deploymentUrl: `https://${deployment.url}`,
      subdomain,
    };
  } finally {
    // Release the reserved daily-cap slot whenever this run did NOT spend real
    // Claude-CLI cost — a skill-output cache hit (no CLI run) or a failure
    // before/at the CLI step. The cap counts ACTUAL generations, not attempts
    // that never ran the CLI; without this release a cache hit or an early
    // failure would permanently leak a slot for the rest of the UTC day. The
    // reservation is idempotent on `jobId`, so a BullMQ retry that re-reserves
    // and then runs the CLI keeps exactly one slot.
    if (!cliConsumedSlot) {
      await releaseDailyGenerationSlot(jobId).catch(() => {});
    }
    // Always clean the temp workdir.
    try {
      rmSync(workdir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failures */
    }
  }
}

// ─── Worker ──────────────────────────────────────────────────────────────────

const portfolioWorker = new Worker<PortfolioJobData>(
  PORTFOLIO_QUEUE_NAME,
  async (job: Job<PortfolioJobData>) => {
    const startedAt = Date.now();
    const { portfolioId, jobId } = job.data;
    console.log(`[portfolio-worker] generating ${portfolioId} (job ${jobId})`);

    const logger = createJobLogger(jobId);
    logger.phase(`job ${jobId} started for portfolio ${portfolioId}`);

    try {
      const outcome = await generatePortfolio(job.data, logger);

      await prisma.portfolio.update({
        where: { id: portfolioId },
        data: {
          vercelProjectId: outcome.vercelProjectId,
          vercelDeploymentUrl: outcome.deploymentUrl,
          subdomain: outcome.subdomain,
        },
      });
      // The portfolio is included FREE on every plan (2026-08-08), so a
      // successful build is permanent immediately — no trial window, no
      // take-down clock, nothing to pay. `isPortfolioFreeForId` is now an
      // existence precondition rather than a plan gate (see
      // lib/portfolio/entitlement.ts); the `markLiveTrial` fallback survives
      // only for the row-vanished-mid-build case, where it no-ops.
      if (await isPortfolioFreeForId(portfolioId)) {
        await markPortfolioPaidFree(portfolioId);
      } else {
        await markLiveTrial(portfolioId);
      }
      // Flush pending log rows BEFORE marking the job terminal — the client
      // polling the logs endpoint stops as soon as it sees status=SUCCEEDED.
      // Without this drain, a poll landing between job-status-update and the
      // `finally { logger.close() }` would terminate the stream early and
      // lose the trailing "build complete / deploy complete" lines.
      logger.phase(`job ${jobId} succeeded`);
      await logger.flush();
      await prisma.portfolioJob.update({
        where: { id: jobId },
        data: {
          status: "SUCCEEDED",
          finishedAt: new Date(),
          durationMs: Date.now() - startedAt,
        },
      });

      // Notify the creator (best-effort).
      //
      // ⚠️ THIS USED TO BE GATED ON `portfolio?.trialEndsAt`, and that gate had
      // to go. A permanently-granted portfolio never gets a trial window
      // written (markPortfolioPaidFree writes none), so now that EVERY
      // portfolio is granted, the trial-shaped condition would have silently
      // suppressed the "your portfolio is live" email for every creator. The
      // email is about the site being live; it has nothing to do with billing.
      const portfolio = await prisma.portfolio.findUnique({
        where: { id: portfolioId },
      });
      if (portfolio) {
        const displayName =
          (portfolio.formData as { displayName?: string } | null)
            ?.displayName ?? "there";
        const link = await createMagicLink({
          portfolioId,
          email: portfolio.email,
          purpose: "MANAGE",
        });
        await sendPortfolioLiveEmail({
          to: portfolio.email,
          displayName,
          liveUrl: `https://${portfolio.subdomain}`,
          statusUrl: buildStatusUrl(link.rawToken),
        });
      }
      console.log(`[portfolio-worker] ${portfolioId} live ✓`);
    } catch (err) {
      // ─── PortfolioJobSkip short-circuit ───────────────────────────────────
      //
      // "no-op"  — the target row is gone or already done. Mark THIS job's
      //            row as FAILED with phase=SKIPPED for audit, but ONLY if
      //            it isn't already terminal (updateMany guard so a stale
      //            SUCCEEDED → SUCCEEDED row is NEVER overwritten). Do NOT
      //            touch the portfolio row, do NOT email the creator, do
      //            NOT rethrow so BullMQ marks the job completed.
      // "retry"  — operational backoff (daily cap). The cap is per-UTC-day
      //            and BullMQ only has 2 attempts on a 60s fixed backoff,
      //            so rethrowing here would either (a) burn the second
      //            attempt in 60s on a still-exhausted cap and silently
      //            leave the DB row in a "stuck QUEUED" state once BullMQ
      //            stops retrying, or (b) succeed by coincidence on the
      //            second attempt. Neither is acceptable. Persist a
      //            TERMINAL row with phase=RATE_LIMIT so admins can see
      //            the deferral, do NOT email the creator / alert admins,
      //            and do NOT rethrow. The lifecycle cron + admin retry
      //            button restart the job on the next UTC day.
      if (isPortfolioJobSkip(err)) {
        const message = err.message;
        console.log(`[portfolio-worker] ${portfolioId} skipped (${err.kind}): ${message}`);
        if (err.kind === "no-op") {
          logger.info(`job ${jobId} skipped (no-op): ${message}`);
        } else {
          logger.warn(`job ${jobId} deferred (retry): ${message}`);
        }
        await logger.flush();

        // Idempotency guard — never overwrite a row that's already terminal
        // (SUCCEEDED in particular). `updateMany` with a status filter is the
        // compare-and-set we need; `.update` would resurrect SUCCEEDED rows
        // by clobbering them to FAILED.
        await prisma.portfolioJob
          .updateMany({
            where: { id: jobId, status: { notIn: ["SUCCEEDED"] } },
            data: {
              status: "FAILED",
              finishedAt: new Date(),
              errorMessage: message.slice(0, 4000),
              errorPhase: err.kind === "retry" ? "RATE_LIMIT" : "SKIPPED",
              errorContext: {
                durationMs: Date.now() - startedAt,
                notes:
                  err.kind === "retry"
                    ? "daily generation cap — re-run after the next UTC midnight or via the admin retry button"
                    : "stale enqueue — target gone or already completed",
              },
              durationMs: Date.now() - startedAt,
            },
          })
          .catch(() => {});

        // For the daily-cap deferral we also need to flip the portfolio
        // row out of PENDING / GENERATING — otherwise the public status
        // page (StatusView.tsx) keeps showing "Queued" / "Building"
        // forever even though the job row is now terminal. Use
        // updateMany w/ a not-LIVE_TRIAL / not-DELETED guard so a
        // regeneration deferral doesn't accidentally clobber the live
        // portfolio status (which only the success path mutates).
        //
        // The "no-op" branch deliberately leaves Portfolio.status alone
        // because the portfolio is either DELETED (terminal) or simply
        // not the row we want to touch (stale enqueue against a row
        // that's moved on).
        if (err.kind === "retry") {
          await prisma.portfolio
            .updateMany({
              where: {
                id: portfolioId,
                status: { in: ["PENDING", "GENERATING"] },
              },
              data: {
                status: "GENERATION_FAILED",
                generationError:
                  "Daily generation cap reached — your portfolio is queued for the next available slot.",
              },
            })
            .catch(() => {});
        }

        // Both kinds: do NOT rethrow so BullMQ marks the job completed and
        // stops retrying. The DB row's RATE_LIMIT / SKIPPED phase carries
        // the audit signal admins need.
        return;
      }

      const phase: GenerationErrorPhase = isGenerationError(err)
        ? err.phase
        : "UNKNOWN";
      const context: GenerationErrorContext = isGenerationError(err)
        ? err.context
        : {};
      const message =
        err instanceof Error ? err.message : String(err);
      console.error(
        `[portfolio-worker] ${portfolioId} failed (${phase}):`,
        message,
      );
      logger.error(`job ${jobId} failed (${phase}): ${message}`);

      // Same drain rationale as the success path — flush pending log rows
      // BEFORE marking the job FAILED so the client polling logs sees the
      // trailing error context (CLI tail, workdir snapshot lines, etc.)
      // instead of stopping the moment status flips terminal.
      await logger.flush();

      await prisma.portfolioJob
        .update({
          where: { id: jobId },
          data: {
            status: "FAILED",
            finishedAt: new Date(),
            errorMessage: message.slice(0, 4000),
            errorPhase: phase,
            errorContext: {
              ...context,
              // Always include the duration so the UI can show total wall time.
              durationMs: context.durationMs ?? Date.now() - startedAt,
            },
            durationMs: Date.now() - startedAt,
          },
        })
        .catch(() => {});

      // Only flip the portfolio to FAILED on the final attempt.
      const isFinalAttempt =
        job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (isFinalAttempt) {
        await prisma.portfolio
          .update({
            where: { id: portfolioId },
            data: {
              status: "GENERATION_FAILED",
              generationError: message.slice(0, 4000),
            },
          })
          .catch(() => {});

        const portfolio = await prisma.portfolio.findUnique({
          where: { id: portfolioId },
        });
        if (portfolio) {
          const displayName =
            (portfolio.formData as { displayName?: string } | null)
              ?.displayName ?? "there";
          const link = await createMagicLink({
            portfolioId,
            email: portfolio.email,
            purpose: "MANAGE",
          });
          await sendGenerationFailedEmail({
            to: portfolio.email,
            displayName,
            statusUrl: buildStatusUrl(link.rawToken),
          });
          await sendAdminFailureAlert({
            portfolioId,
            slug: portfolio.slug,
            error: `[${phase}] ${message}`,
          });
        }
      }
      throw err; // let BullMQ handle retry/backoff
    } finally {
      // Always flush + close the logger so the last batch lands.
      await logger.close();
    }
  },
  {
    connection: getRedisConnection(),
    concurrency: 1, // generation is heavy — never run two at once
    // Lock must outlast the WORST-CASE single attempt: the CLI can run up to
    // MAX_CLI_TIMEOUT_MS (60min) before its own hard timeout fires, then build
    // (BUILD_TIMEOUT_MS, 8min) + deploy/upload. The old 20-min lock was shorter
    // than the 40-min default CLI timeout, so a long-but-legitimate generation
    // tripped the BullMQ stalled-job check → the job was re-delivered to another
    // worker and ran a SECOND time concurrently (duplicate portfolio generation,
    // doubled CLI spend). Size the lock above the worst case so a slow-but-alive
    // attempt is never declared stalled.
    lockDuration: MAX_CLI_TIMEOUT_MS + BUILD_TIMEOUT_MS + 10 * 60 * 1000,
  },
);

portfolioWorker.on("failed", (job, err) => {
  console.error(`[portfolio-worker] job ${job?.id} failed:`, err.message);
});
portfolioWorker.on("completed", (job) => {
  console.log(`[portfolio-worker] job ${job.id} completed`);
});

// ─── Lifecycle cron (hourly) ─────────────────────────────────────────────────

async function runLifecycleSweep(): Promise<void> {
  const now = new Date();

  // 1. Take down expired trials.
  const expiring = await prisma.portfolio.findMany({
    where: { status: "LIVE_TRIAL", trialEndsAt: { lte: now } },
    take: 100,
  });
  for (const portfolio of expiring) {
    if (!shouldTakeDown(portfolio, now)) continue;
    // EVERY owner is entitled (2026-08-08) → keep the site live for free.
    // Promote to PAID so this LIVE_TRIAL sweep stops re-selecting it. In
    // practice this branch always wins, which is the point: the take-down path
    // below is retained ONLY as the fail-safe for a portfolio the entitlement
    // check could not answer for, and it must never fire for non-payment.
    if (await isPortfolioFreeForEmail(portfolio.email)) {
      await prisma.portfolio.update({
        where: { id: portfolio.id },
        data: { status: "PAID", takenDownAt: null, purgeAfter: null },
      });
      continue;
    }
    try {
      // Record the take-down FIRST. `recordTakeDown` is the atomic,
      // paid-guarded write (status=LIVE_TRIAL AND paidAt=null) that decides
      // whether the take-down actually applied. If a Stripe payment landed in
      // the race window between the `findMany` above and this write, it returns
      // `false` (0 rows) and the portfolio is now PAID — in which case we must
      // NOT tear down the domain and must NOT email "your site was taken down"
      // to a paying customer. Previously the return was ignored and the domain
      // removal ran first, so a paid race both pulled the live site's domain
      // and sent a wrong take-down email.
      const tookDown = await recordTakeDown(portfolio.id);
      if (!tookDown) {
        console.log(
          `[portfolio-worker] take-down skipped ${portfolio.id} — paid in race window or already taken down`,
        );
        continue;
      }
      if (portfolio.vercelProjectId && portfolio.subdomain) {
        await removeProjectDomain(
          portfolio.vercelProjectId,
          portfolio.subdomain,
        ).catch((e) =>
          console.warn("[portfolio-worker] removeProjectDomain:", e),
        );
      }
      const displayName =
        (portfolio.formData as { displayName?: string } | null)
          ?.displayName ?? "there";
      const link = await createMagicLink({
        portfolioId: portfolio.id,
        email: portfolio.email,
        purpose: "MANAGE",
      });
      await sendTakenDownEmail({
        to: portfolio.email,
        displayName,
        statusUrl: buildStatusUrl(link.rawToken),
      });
      console.log(`[portfolio-worker] took down ${portfolio.id}`);
    } catch (e) {
      console.error(`[portfolio-worker] take-down failed ${portfolio.id}:`, e);
    }
  }

  // 2. 24h reminders for soon-to-expire trials.
  const reminderWindow = await prisma.portfolio.findMany({
    where: {
      status: "LIVE_TRIAL",
      trialEndsAt: {
        gt: now,
        lte: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
    },
    take: 100,
  });
  for (const portfolio of reminderWindow) {
    if (!shouldSendReminder(portfolio, now)) continue;
    // Entitled (i.e. everyone) → there is no deadline to remind them about.
    // Promote to permanent instead of emailing; the reminder copy is retained
    // for the unreachable case but the correct action here is to make the
    // "expiring" row simply stop expiring.
    if (await isPortfolioFreeForEmail(portfolio.email)) {
      await prisma.portfolio.update({
        where: { id: portfolio.id },
        data: { status: "PAID", takenDownAt: null, purgeAfter: null },
      });
      continue;
    }
    // De-dup: `shouldSendReminder` is true for the WHOLE final-24h window, and
    // this cron runs hourly — so without a guard the reminder would be re-sent
    // ~24 times per trial. There is no `reminderSentAt` column (schema
    // migration deferred), so claim a Redis "send-once" marker keyed by
    // (portfolioId, trialEndsAt). Only the first claimer of each trial window
    // sends; every later tick collapses onto the same key and skips. Fails
    // CLOSED on a Redis error (no send), which is the safe direction here.
    if (!portfolio.trialEndsAt) continue;
    const firstClaim = await claimTrialReminder(
      portfolio.id,
      portfolio.trialEndsAt,
    );
    if (!firstClaim) continue;
    try {
      const displayName =
        (portfolio.formData as { displayName?: string } | null)
          ?.displayName ?? "there";
      const link = await createMagicLink({
        portfolioId: portfolio.id,
        email: portfolio.email,
        purpose: "MANAGE",
      });
      await sendTrialReminderEmail({
        to: portfolio.email,
        displayName,
        statusUrl: buildStatusUrl(link.rawToken),
        hoursLeft: trialMsRemaining(portfolio, now) / (60 * 60 * 1000),
      });
    } catch (e) {
      console.error(`[portfolio-worker] reminder failed ${portfolio.id}:`, e);
    }
  }

  // 3. Hard-delete purged portfolios.
  const purgeable = await prisma.portfolio.findMany({
    where: {
      status: { in: ["TAKEN_DOWN", "DELETED"] },
      purgeAfter: { lte: now },
    },
    include: { assets: true },
    take: 50,
  });
  for (const portfolio of purgeable) {
    if (portfolio.status === "TAKEN_DOWN" && !shouldPurge(portfolio, now)) {
      continue;
    }
    try {
      // Delete the Vercel project.
      if (portfolio.vercelProjectId) {
        await deleteProject(portfolio.vercelProjectId).catch((e) =>
          console.warn("[portfolio-worker] deleteProject:", e),
        );
      }
      // Delete S3 assets.
      for (const asset of portfolio.assets) {
        await deleteStorageObject(asset.storagePath).catch((e) =>
          console.warn("[portfolio-worker] deleteStorageObject:", e),
        );
      }
      // Hard-delete the row (cascades assets/jobs/links).
      await deletePortfolioRow(portfolio.id);
      console.log(`[portfolio-worker] purged ${portfolio.id}`);
    } catch (e) {
      console.error(`[portfolio-worker] purge failed ${portfolio.id}:`, e);
    }
  }
}

// ─── Process-level safety net (pre-launch hardening) ─────────────────────────
// The portfolio worker runs heavy generate-portfolio jobs (Claude CLI, npm
// install, Vercel deploy). Without these handlers, an unhandled rejection
// anywhere outside the BullMQ job try/catch crashes the worker silently.
// Mirror the main worker: stay alive through a transient async failure,
// restart cleanly on an unknown sync exception. (The lifecycle cron below is
// already individually .catch()'d.)
process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error("[portfolio-worker] UNHANDLED REJECTION:", err);
  void recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.WORKER_PROCESS,
    code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    message: `[portfolio-worker] Unhandled promise rejection: ${err.message}`,
    error: err,
  }).catch(() => {});
});

process.on("uncaughtException", (err) => {
  console.error("[portfolio-worker] UNCAUGHT EXCEPTION — exiting for restart:", err);
  void recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.WORKER_PROCESS,
    code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
    message: `[portfolio-worker] Uncaught exception: ${err.message}`,
    error: err,
  })
    .catch(() => {})
    .finally(() => {
      setTimeout(() => process.exit(1), 1000).unref();
    });
});

cron.schedule("0 * * * *", () => {
  // 30 min TTL — purges expired portfolios; under the hourly interval so it
  // auto-expires before the next tick if a replica crashes mid-sweep.
  void withCronLock("portfolio-lifecycle-sweep", 30 * 60 * 1000, () =>
    runLifecycleSweep(),
  ).catch((e) =>
    console.error("[portfolio-worker] lifecycle sweep error:", e),
  );
});

console.log(
  "[portfolio-worker] Ready — listening for generate-portfolio jobs + hourly lifecycle cron",
);
