/**
 * Read plan.md (the Step 2.5 design contract) from a portfolio workdir and
 * format it for the live admin/creator log surface.
 *
 * Why this exists: the live regen log used to capture every other Step 2.5
 * checkpoint (`Final Gate /critique` mandatory checklist, "10 divergences
 * documented in plan.md `## Divergences`", etc.) but the plan itself was
 * never echoed into the log because Claude wrote it to `<workdir>/plan.md`
 * and the defensive `cleanWorkdirRoot` stripped it before the build, with
 * a single WARN line:
 *
 *     cleanWorkdirRoot: removed stray workdir-root file plan.md
 *
 * That left admins debugging a regen with NO record of what the skill
 * actually planned. The fix is two-fold:
 *
 *   1. SKILL.md was updated to write plan.md to the canonical path
 *      `<workdir>/out/_meta/plan.md` — that path lives inside the `./out/`
 *      preserved tree, survives the workdir-root cleanup, and rides into
 *      the S3 skill-output cache tarball.
 *   2. `clean-workdir-root.ts` was updated to allowlist `plan.md` at the
 *      workdir root as defense-in-depth: if Claude writes plan.md at the
 *      workdir root anyway, the cleanup preserves it instead of stripping.
 *
 * This helper picks the right copy and emits an INFO row carrying the
 * plan's first ~1500 chars plus the S3 cache key for full retrieval. The
 * helper is PURE: callers inject `readFileText` / `fileExists` / the
 * logger, so unit tests do not touch the filesystem and do not need a
 * Prisma-backed logger.
 *
 * Operationally:
 *   - INFO row when plan.md is present at either path. The canonical
 *     `./out/_meta/plan.md` is preferred; the workdir-root fallback fires
 *     only if Claude wrote plan.md to the wrong place and the cleanup
 *     allowlist preserved it.
 *   - One-line INFO when plan.md is absent on BOTH paths — operators see
 *     "no plan.md" without an error, since the skill SHOULD have written
 *     one but a missing plan is not a deploy-blocker.
 *   - Best-effort read: any I/O failure logs a WARN and the worker
 *     continues. The plan is an audit/observability artifact, NOT a build
 *     dependency, so a read error must NEVER fail the job.
 */
import path from "path";

/**
 * Max bytes of plan.md echoed into the live log. The full plan rides in
 * the S3 cache; the live log is for "what did the skill plan in broad
 * strokes" rather than an audit-grade dump. ~1500 chars matches the spec
 * the parent task gave: enough to see all 8 Step 2.5 plan section
 * headings and the first few bullets under each, bounded to avoid
 * flooding the live log viewport on a long plan.
 */
export const PLAN_MD_LOG_LIMIT = 1500;

/**
 * Minimal logger surface used by this module. Matches the subset of the
 * worker's `JobLogger` we need so unit tests can pass a fake. Kept in
 * sync with the other `lib/portfolio/*Logger` interfaces.
 */
export interface PlanMdLogLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export interface LogPlanMdOptions {
  /** Absolute path to the workdir whose plan.md we surface. */
  workdir: string;
  /** Logger sink for INFO (plan content) + WARN (read failures). */
  logger: PlanMdLogLogger;
  /**
   * The S3 cache key the full plan rides into. Echoed alongside the
   * truncated body so an admin debugging a regen can pull the full plan
   * from S3 even if the live log truncated it. Optional — when the
   * caller hasn't computed it (e.g. tests, force-fresh bypass), the
   * "(truncated, full plan at ...)" suffix omits the URL.
   */
  s3CacheKey?: string | undefined;
  /**
   * Injection seam for unit tests so we never touch the real filesystem
   * from tests. Defaults to a `fs.existsSync` + `fs.readFileSync` pair
   * scoped to the workdir.
   */
  fileExists?: (absPath: string) => boolean;
  readFileText?: (absPath: string) => string;
}

/**
 * Result of one logPlanMd invocation — exported for unit tests to assert
 * which path was used and whether the body was truncated.
 */
export interface LogPlanMdResult {
  /** Absolute path of the plan.md actually read, or null if both paths missed. */
  readFrom: string | null;
  /** Byte count of the original file (before truncation). null if not read. */
  originalBytes: number | null;
  /** True when the body was truncated to PLAN_MD_LOG_LIMIT. */
  truncated: boolean;
  /** True when neither candidate path existed. */
  missing: boolean;
  /** True when read or fs.existsSync threw. */
  errored: boolean;
}

/**
 * Build the prioritized candidate paths for plan.md:
 *   1. canonical: `<workdir>/out/_meta/plan.md` — the SKILL.md Step 2.5 path.
 *   2. fallback:  `<workdir>/plan.md` — workdir-root miswrite, preserved by
 *      `cleanWorkdirRoot`'s allowlist.
 *
 * The canonical path is preferred so a creator that diverged (wrote BOTH
 * paths somehow) gets the deliberate one in the live log.
 *
 * Exported separately so the worker — and tests — can reuse the list
 * without duplicating the constants.
 */
export function planMdCandidatePaths(workdir: string): readonly string[] {
  return [
    path.join(workdir, "out", "_meta", "plan.md"),
    path.join(workdir, "plan.md"),
  ];
}

/**
 * Truncate `content` to at most `PLAN_MD_LOG_LIMIT` BYTES (UTF-8), tagging
 * the tail with a `... (truncated, full plan at <url>)` suffix when the
 * limit fires. Pure — exported for tests.
 *
 * Byte-aware truncation (not char-aware) so a multi-byte char doesn't
 * sneak past the cap. The chip-down loop matches `lib/portfolio/job-log.ts`
 * `truncate()` so the persistence path stays predictable.
 */
export function truncateForLog(
  content: string,
  s3CacheKey?: string,
): { body: string; truncated: boolean } {
  const fastUnderCap =
    content.length <= PLAN_MD_LOG_LIMIT &&
    Buffer.byteLength(content, "utf8") <= PLAN_MD_LOG_LIMIT;
  if (fastUnderCap) {
    return { body: content, truncated: false };
  }
  let sliced = content.slice(0, PLAN_MD_LOG_LIMIT);
  while (Buffer.byteLength(sliced, "utf8") > PLAN_MD_LOG_LIMIT) {
    sliced = sliced.slice(0, Math.floor(sliced.length * 0.9));
  }
  const suffix = s3CacheKey
    ? ` ... (truncated, full plan at s3://${s3CacheKey})`
    : " ... (truncated)";
  return { body: sliced + suffix, truncated: true };
}

/**
 * Inject default fs operations (existsSync + readFileSync). Imported
 * lazily inside the default impls so tests that pass their own seams
 * never pull `fs` into module evaluation order.
 */
function defaultFileExists(absPath: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  return fs.existsSync(absPath);
}
function defaultReadFileText(absPath: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  return fs.readFileSync(absPath, "utf8");
}

/**
 * Read `<workdir>/out/_meta/plan.md` (or the workdir-root fallback) and
 * log its first ~1500 chars at INFO. No-ops gracefully when the plan is
 * absent. Best-effort: any read failure logs a WARN and returns without
 * throwing — the worker MUST continue to the build even if plan-md
 * inspection failed.
 *
 * The returned `LogPlanMdResult` lets tests assert the exact behavior
 * (which path was used, whether the body was truncated, etc.) without
 * scraping logger calls.
 */
export function logPlanMd(options: LogPlanMdOptions): LogPlanMdResult {
  const {
    workdir,
    logger,
    s3CacheKey,
    fileExists = defaultFileExists,
    readFileText = defaultReadFileText,
  } = options;

  const candidates = planMdCandidatePaths(workdir);

  for (const candidate of candidates) {
    let exists: boolean;
    try {
      exists = fileExists(candidate);
    } catch (e) {
      // Permission denied on the parent, etc. — treat as "not there" but
      // surface a WARN so admins can spot a misbehaving fs.
      logger.warn(
        `plan-md: existsSync threw for ${candidate}: ${(e as Error).message ?? String(e)}`,
      );
      continue;
    }
    if (!exists) continue;

    let raw: string;
    try {
      raw = readFileText(candidate);
    } catch (e) {
      // Best-effort: a read failure must NEVER fail the job. Log + move
      // on to the next candidate (so a broken canonical path can still
      // surface the fallback plan).
      logger.warn(
        `plan-md: failed to read ${candidate}: ${(e as Error).message ?? String(e)}`,
      );
      // Record the error but continue to the fallback candidate.
      const isLast = candidate === candidates[candidates.length - 1];
      if (isLast) {
        return {
          readFrom: null,
          originalBytes: null,
          truncated: false,
          missing: false,
          errored: true,
        };
      }
      continue;
    }

    const originalBytes = Buffer.byteLength(raw, "utf8");
    const { body, truncated } = truncateForLog(raw, s3CacheKey);

    // Tag the INFO row with the candidate path (relative-to-workdir) so the
    // operator can see which copy was surfaced. The plan body follows on
    // subsequent lines so it doesn't all get squeezed into one row by the
    // log viewer.
    const relPath = path.relative(workdir, candidate) || candidate;
    const header =
      `plan-md: design plan from ${relPath} ` +
      `(${originalBytes} bytes${truncated ? `, truncated to ~${PLAN_MD_LOG_LIMIT} bytes in log` : ""})`;
    logger.info(header);
    if (s3CacheKey) {
      logger.info(`plan-md: full plan available at s3://${s3CacheKey}`);
    }
    logger.info(body);

    return {
      readFrom: candidate,
      originalBytes,
      truncated,
      missing: false,
      errored: false,
    };
  }

  // Neither path produced a plan. Single INFO so the live log shows the
  // absence (skill SHOULD have written one per Step 2.5) without
  // dramatizing it as an error.
  logger.info(
    "plan-md: no plan.md found at ./out/_meta/plan.md or workdir root — skill did not produce a design plan",
  );
  return {
    readFrom: null,
    originalBytes: null,
    truncated: false,
    missing: true,
    errored: false,
  };
}
