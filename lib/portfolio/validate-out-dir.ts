/**
 * Validate that an LLM-authored output directory is a REAL directory
 * contained inside an expected parent.
 *
 * Two callers in `worker/portfolio.ts` need this guard:
 *
 *   1. `validateOutDir` — after the Claude CLI exits, verify that
 *      `<workdir>/out/` is a real directory under the workdir. Without this,
 *      a hostile generation could create `out` as a symlink to an outside
 *      path, then `npm install` + `npm run build` would operate on a
 *      directory we don't own.
 *   2. `validateDistDir` — after `npm run build`, verify that
 *      `<siteDir>/dist/` is a real directory under the siteDir. Without this,
 *      a hostile build could write `out/dist -> /some/outside/dir`, then
 *      `collectStaticFiles()` would traverse and deploy outside files.
 *
 * Both checks enforce three invariants:
 *
 *   a. `lstatSync(target).isDirectory()` — must be a directory.
 *   b. `lstatSync(target).isSymbolicLink() === false` — must NOT be a symlink.
 *   c. `realpathSync(target).startsWith(realpathSync(parent) + sep)` —
 *      must resolve to a path INSIDE the parent.
 *
 * Any violation throws a phase-tagged `GenerationError` so the failure
 * surfaces with structured admin diagnostics.
 *
 * Pure module — no Prisma, no env reads, no child_process.
 */
import { lstatSync, realpathSync, type Stats } from "fs";
import path from "path";
import {
  GenerationError,
  isGenerationError,
  type GenerationErrorPhase,
} from "./generation-error";
import { sanitizeLogEntry } from "./log-sanitize";

export interface ValidateDirContainedOptions {
  /** Absolute path to the directory that `target` MUST be inside. */
  parent: string;
  /** Absolute path to the directory being validated. */
  target: string;
  /** Label used in error messages (e.g. "./out", "dist"). */
  label: string;
  /** Phase to tag the GenerationError with on failure. */
  phase: GenerationErrorPhase;
  /**
   * Optional brief hash (for `GenerationError.context.briefHash`).
   * Pass-through; not used by validation logic itself.
   */
  briefHash?: string;
  /**
   * Optional pre-built parent snapshot (entries + checks) — passed verbatim
   * into `GenerationError.context` so the admin panel shows what existed
   * when validation failed. Built lazily in the worker so we don't pay
   * for it on the success path.
   */
  snapshot?: () => {
    entries: string[];
    checks: Record<string, boolean>;
  };
}

/**
 * Verify that `target` is a real directory, not a symlink, and resolves to
 * a path inside `parent`. Throws a phase-tagged `GenerationError` on any
 * violation; returns `void` on success.
 */
export function validateDirContained(
  options: ValidateDirContainedOptions,
): void {
  const { parent, target, label, phase, briefHash, snapshot } = options;

  let lst: Stats | null;
  try {
    lst = lstatSync(target);
  } catch {
    lst = null;
  }

  if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) {
    const kind = !lst
      ? "missing"
      : lst.isSymbolicLink()
        ? "symlink"
        : lst.isFile()
          ? "file"
          : "other";
    const snap = snapshot?.() ?? { entries: [], checks: {} };
    throw new GenerationError(
      phase,
      `${label} is not a usable directory (found: ${kind})`,
      {
        workdirEntries: snap.entries,
        workdirChecks: snap.checks,
        briefHash,
        notes:
          `${label} must be a real directory inside ${sanitizeLogEntry(parent)}; got ${kind}.`,
      },
    );
  }

  // Belt-and-braces: even though lstat said directory + not-a-symlink,
  // re-resolve via realpath and verify the resolved path is still under
  // the parent's realpath. Catches cases where `target` is a real dir
  // whose contents are bind-mounted from elsewhere, plus any TOCTOU
  // between this check and downstream consumers.
  try {
    const realTarget = realpathSync(target);
    const realParent = realpathSync(parent);
    if (!isPathContained(realParent, realTarget)) {
      throw new GenerationError(
        phase,
        `${label} resolves outside ${sanitizeLogEntry(parent)} — refusing to proceed`,
        {
          briefHash,
          notes:
            `realpath(${label})=${sanitizeLogEntry(realTarget)}, ` +
            `realpath(parent)=${sanitizeLogEntry(realParent)}`,
        },
      );
    }
  } catch (e) {
    if (isGenerationError(e)) throw e;
    throw new GenerationError(
      phase,
      `Failed to verify ${label} path containment: ${sanitizeLogEntry((e as Error).message ?? String(e))}`,
      { briefHash },
    );
  }
}

/**
 * Pure containment check used by `validateDirContained`. Exported so the
 * failure branch can be unit-tested without bind mounts.
 *
 * Returns `true` if `child` is strictly inside `parent` (separator-aware
 * prefix match). Both inputs must be ABSOLUTE realpaths — the caller is
 * responsible for resolving symlinks before passing them in.
 *
 * Examples (POSIX):
 *   isPathContained("/a", "/a/b")    → true
 *   isPathContained("/a", "/a")      → false  (equality is NOT containment)
 *   isPathContained("/a", "/ab")     → false  (sibling, not child)
 *   isPathContained("/a/", "/a/b")   → true   (trailing sep tolerated)
 *   isPathContained("/a", "/outside") → false
 */
export function isPathContained(parent: string, child: string): boolean {
  if (!parent || !child) return false;
  const containedPrefix = parent.endsWith(path.sep)
    ? parent
    : `${parent}${path.sep}`;
  return child.startsWith(containedPrefix);
}

export interface ValidateOutDirOptions {
  /** Absolute path to the workdir root. */
  workdir: string;
  /** Absolute path to the candidate site dir (`<workdir>/out`). */
  siteDir: string;
  /** Optional brief hash for GenerationError.context. */
  briefHash?: string;
  /** Optional pre-built workdir snapshot for GenerationError.context. */
  snapshot?: () => {
    entries: string[];
    checks: Record<string, boolean>;
  };
}

/**
 * Verify that `siteDir` is a real directory, not a symlink, and resolves to
 * a path inside `workdir`. Throws `GenerationError("OUT_MISSING", ...)` on
 * any violation. Convenience wrapper over `validateDirContained` for the
 * canonical worker call site with the OUT_MISSING-phase error tagging the
 * `./out` label.
 */
export function validateOutDir(options: ValidateOutDirOptions): void {
  validateDirContained({
    parent: options.workdir,
    target: options.siteDir,
    label: "./out",
    phase: "OUT_MISSING",
    briefHash: options.briefHash,
    snapshot: options.snapshot,
  });
}

export interface ValidateDistDirOptions {
  /** Absolute path to the npm cwd / site dir. */
  siteDir: string;
  /** Absolute path to the candidate dist dir (`expectedDistDir(siteDir)`). */
  distDir: string;
  /** Optional brief hash for GenerationError.context. */
  briefHash?: string;
  /** Optional pre-built parent snapshot for GenerationError.context. */
  snapshot?: () => {
    entries: string[];
    checks: Record<string, boolean>;
  };
}

/**
 * Verify that `distDir` is a real directory, not a symlink, and resolves to
 * a path inside `siteDir`. Throws `GenerationError("BUILD", ...)` on any
 * violation. Catches the post-build attacker scenario where an LLM-authored
 * Astro config writes `out/dist -> /some/outside/dir`.
 */
export function validateDistDir(options: ValidateDistDirOptions): void {
  validateDirContained({
    parent: options.siteDir,
    target: options.distDir,
    label: "dist",
    phase: "BUILD",
    briefHash: options.briefHash,
    snapshot: options.snapshot,
  });
}
