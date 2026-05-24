/**
 * Defensive cleanup of the portfolio generation workdir ROOT.
 *
 * The worker copies the entire `portfolio-scaffold/` Astro project (its
 * CONTENTS, not as a subdir) into the temp workdir root before invoking the
 * Claude Code CLI. The skill is then expected to produce a complete copy of
 * the scaffold — customized for the creator — into `./out/`, which is what
 * the worker subsequently builds.
 *
 * Problem: the scaffold's own `tsconfig.json` lands at the workdir ROOT and
 * extends `"astro/tsconfigs/strict"`. When `npm install` runs inside
 * `./out/`, `node_modules` exists ONLY there, not at the workdir root. Astro
 * walks UP from `./out/src/pages/*.astro` looking for a `tsconfig.json`, hits
 * the workdir-root one, tries to resolve `astro/tsconfigs/strict` from the
 * workdir root, fails (no `node_modules` there), and the build dies with:
 *
 *     [astro:build] failed to resolve "extends":"astro/tsconfigs/strict"
 *                   in /tmp/<workdir>/tsconfig.json
 *     Caused by: Cannot find module 'astro/tsconfigs/strict/tsconfig.json'
 *
 * Fix: after the skill has produced `./out/` (verified by the caller) and
 * BEFORE running `npm install` / `npm run build`, strip every non-allowlisted
 * direct child of the workdir root. The allowlist preserves what the worker
 * itself owns and what `./out/`'s build genuinely needs to reach:
 *
 *   - `.claude/`            — skill directory used by the Claude CLI resolver
 *   - `.DS_Store`           — harmless macOS Finder leftover
 *   - `.gitignore`          — harmless VCS marker (the scaffold ships one)
 *   - `portfolio-scaffold/` — defensive: never produced by current worker,
 *                             but allowed in case a future change copies the
 *                             scaffold as a SUBDIR rather than spreading its
 *                             contents at the workdir root
 *   - `out/`                — the generated site we're about to build
 *   - `brief.json`          — worker-owned input the skill reads
 *   - `assets/`             — worker-owned downloaded assets
 *
 * Anything else at the workdir root is removed. The cleanup is bounded to
 * DIRECT CHILDREN of the workdir — it NEVER touches anything inside
 * `./out/`, `.claude/`, `portfolio-scaffold/`, `assets/`, or any other
 * preserved entry.
 *
 * Pure module — no Prisma, no env reads, no child_process. The caller passes
 * a `JobLogger`-shaped sink so this is fully testable with a fake logger.
 */
import { lstatSync, readdirSync, rmSync } from "fs";
import path from "path";
import { GenerationError } from "./generation-error";
import { sanitizeLogEntry } from "./log-sanitize";

/**
 * Direct-child names that must survive cleanup. Anything else at the workdir
 * root is unsafe to leave in place once `./out/` is the actual build target
 * (see file-level docstring for the failure mode).
 *
 * NOTE — the allowlist is intentionally NARROW, not "any dotfile". The skill
 * runs `npm install` inside untrusted LLM-authored input; leaving every
 * hidden entry behind (`.env.local`, `.npmrc`, `.yarnrc`, etc.) at the
 * workdir root would let a hostile generation read or override package
 * manager / runtime config. The hidden allowlist below covers only the
 * scaffold's own harmless leftovers.
 *
 * `plan.md` — defense-in-depth allowlist entry. The skill's Step 2.5
 * authoritative path is `<workdir>/out/_meta/plan.md` (lives INSIDE the
 * `out/` preserved tree, survives this cleanup, rides into the S3 cache
 * tarball, is picked up by the worker's live log surface). But Claude has
 * historically dropped `plan.md` at the workdir root anyway — observed in
 * live regen logs where this cleanup then warned `removed stray
 * workdir-root file plan.md` and the auditable plan was lost forever.
 * Allowlisting `plan.md` here means the misplaced file is preserved
 * instead of stripped. The worker's plan-md-logger first looks under
 * `./out/_meta/` (the canonical path) and falls back to `<workdir>/plan.md`
 * so admins still see the design contract in the live log even on the
 * misplaced-write path.
 *
 * `plan.md` is NOT a resolver-walks-up file (Astro doesn't read it) and
 * NOT a sensitive-config file (no `npm install` behavior), so leaving it
 * at the workdir root is safe — it neither breaks the build nor exposes
 * a config-injection surface.
 */
export const WORKDIR_ROOT_PRESERVED: ReadonlySet<string> = new Set([
  ".claude",
  ".DS_Store",
  ".gitignore",
  "portfolio-scaffold",
  "out",
  "brief.json",
  "assets",
  "plan.md",
]);

/**
 * Critical filenames that — if present at the workdir root after cleanup —
 * are KNOWN to reproduce the original Astro `astro/tsconfigs/strict` build
 * failure (or analogous resolver-walks-up failures from npm / Astro / Vite).
 * If we fail to remove one of these, we MUST fail closed: continuing the
 * build would replay the same opaque error.
 */
const CRITICAL_ROOT_FILES: ReadonlySet<string> = new Set([
  "tsconfig.json",
  "jsconfig.json",
  "package.json",
  "package-lock.json",
  "astro.config.mjs",
  "astro.config.ts",
  "astro.config.js",
  "vite.config.ts",
  "vite.config.mjs",
  "vite.config.js",
]);

/**
 * Sensitive-config filenames whose removal MUST also fail closed. Even
 * though leaving these behind doesn't reproduce the Astro tsconfig bug,
 * they CAN drive `npm install` / the worker / the deployed site behavior
 * (npm registry override, env var leak, npm auth, etc.). Allowing the
 * build to continue with one of these left at the workdir root would
 * defeat the entire security purpose of stripping them in the first
 * place.
 *
 * Note: `.env.*` entries are matched via prefix in `isSensitiveRootFile`,
 * not via this Set, since the set of `.env.*` suffixes is open-ended.
 */
const SENSITIVE_ROOT_FILES: ReadonlySet<string> = new Set([
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmrc",
  ".node-version",
  ".nvmrc",
  ".tool-versions",
]);

/** True if `name` matches the sensitive-config policy (file OR `.env*`). Exported for tests. */
export function isSensitiveRootFile(name: string): boolean {
  if (SENSITIVE_ROOT_FILES.has(name)) return true;
  // `.env` and any `.env.<suffix>` — package managers and Node.js
  // frameworks consume these silently.
  if (name === ".env" || name.startsWith(".env.")) return true;
  return false;
}

/**
 * Minimal logger surface used by `cleanWorkdirRoot`. Matches the subset of
 * the worker's `JobLogger` we actually need so tests can pass a fake without
 * pulling in the Prisma-backed logger.
 */
export interface CleanWorkdirRootLogger {
  warn: (message: string) => void;
  info: (message: string) => void;
}

export interface CleanWorkdirRootOptions {
  /** Absolute path to the workdir whose ROOT direct children we clean. */
  workdir: string;
  /** Logger sink for WARN (per removed entry) + INFO (summary). */
  logger: CleanWorkdirRootLogger;
}

export interface CleanWorkdirRootResult {
  /** Direct-child names that were removed. Sorted for deterministic logs. */
  removed: readonly string[];
  /** Direct-child names that were preserved. Sorted for deterministic logs. */
  preserved: readonly string[];
  /**
   * Direct-child names a removal was ATTEMPTED on but failed (EPERM, race,
   * etc.). NEVER includes a critical-file failure — those throw before they
   * reach the result. Sorted for deterministic logs.
   */
  failed: readonly string[];
}

/**
 * Strip every non-allowlisted direct child of `workdir`. Returns the lists
 * of removed, preserved, and (non-critical) failed names — all sorted
 * alphabetically — so callers can assert on behavior in tests.
 *
 * Guarantees:
 *   - Only DIRECT children of `workdir` are inspected. Nothing inside a
 *     preserved directory is ever traversed or removed.
 *   - The allowlist is NARROW. Hidden entries OTHER than the scaffold's
 *     known-benign leftovers (`.claude`, `.DS_Store`, `.gitignore`) are
 *     REMOVED — including `.env*`, `.npmrc`, `.yarnrc`, etc. — so a
 *     hostile generation cannot plant package-manager / runtime config the
 *     subsequent `npm install` would honor.
 *   - Symlinks at the workdir root are removed via `rmSync` like any other
 *     non-allowlisted entry — `rmSync` does NOT follow link targets, so an
 *     escape symlink can never leak the removal into another directory.
 *   - FAIL CLOSED on critical files. If a `tsconfig.json` / `package.json`
 *     / `astro.config.*` / similar resolver-walks-up file remains at the
 *     workdir root after removal failed, this throws a phase-tagged
 *     `GenerationError("BUILD", ...)`. Continuing would replay the original
 *     opaque Astro resolver error.
 *   - Untrusted filenames AND error messages are sanitized with
 *     `sanitizeLogEntry` before they reach the logger or the thrown error
 *     message — a hostile filename with newlines / ANSI escapes / C1
 *     controls can never forge log rows or terminal escapes in the admin
 *     panel. The fs error messages typically include the full path which
 *     itself carries the hostile filename, so sanitization is applied to
 *     `Error.message` as well.
 *   - PRESERVED-NAME SYMLINKS are removed defensively. The CLI runs between
 *     scaffold copy and this cleanup; a hostile generation could replace
 *     `.claude`, `brief.json`, `assets/`, or even `out/` with a symlink to
 *     an outside path. `out/` is also guarded by `validateOutDir`; for the
 *     others, this cleanup strips the link node (without following it).
 *
 * FAILS CLOSED:
 *   - `readdirSync` on the workdir throws → throw `GenerationError("BUILD")`.
 *     Cannot proceed when we cannot enumerate the root: a critical
 *     resolver-walks-up file may still be present.
 *   - Critical resolver-walks-up files (`tsconfig.json`, `package.json`,
 *     `astro.config.*`, etc.) that survive removal → throw
 *     `GenerationError("BUILD")`. Continuing would replay the original
 *     opaque Astro resolver error.
 */
export function cleanWorkdirRoot(
  options: CleanWorkdirRootOptions,
): CleanWorkdirRootResult {
  const { workdir, logger } = options;

  let entries: string[];
  try {
    entries = readdirSync(workdir);
  } catch (e) {
    // readdir failed (workdir vanished, EPERM, etc). FAIL CLOSED: a build
    // started with an unreadable workdir root may still contain the
    // critical resolver-walks-up files we exist to remove, which would
    // replay the exact Astro tsconfig failure this module fixes.
    const safeMsg = sanitizeLogEntry(
      (e as Error).message ?? String(e),
    );
    logger.warn(
      `cleanWorkdirRoot: readdir failed for ${sanitizeLogEntry(workdir)}: ${safeMsg}`,
    );
    throw new GenerationError(
      "BUILD",
      `cleanWorkdirRoot: cannot enumerate workdir root: ${safeMsg}`,
      {
        notes:
          "readdirSync threw on the workdir root before cleanup ran. " +
          "Critical files like tsconfig.json may still be present and would " +
          "replay the Astro resolver failure. Refusing to start build.",
      },
    );
  }

  const removed: string[] = [];
  const preserved: string[] = [];
  const failed: string[] = [];
  const criticalFailures: string[] = [];

  for (const name of entries) {
    const safeName = sanitizeLogEntry(name);
    const target = path.join(workdir, name);

    if (shouldPreserve(name)) {
      // Defense-in-depth: a preserved entry MUST NOT be a symlink. Even
      // though the worker creates `.claude/`, `brief.json`, `assets/`, and
      // `./out/` itself (and validateOutDir guards `./out/`), the CLI runs
      // between scaffold copy and this cleanup — a hostile generation
      // could replace any of them with a symlink to an outside path. If
      // so, REMOVE the symlink so downstream callers (deploy collector,
      // future log persistence, etc.) cannot follow it. The build does not
      // depend on these specific entries — the build runs inside `./out/`
      // exclusively — so removing a hostile preserved-name symlink is
      // safe.
      let preservedLst;
      try {
        preservedLst = lstatSync(target);
      } catch (e) {
        // Race / EPERM during preflight on a preserved entry: log + treat
        // as failed.
        const safeMsg = sanitizeLogEntry((e as Error).message ?? String(e));
        logger.warn(
          `cleanWorkdirRoot: preserved-entry lstat failed for ${safeName}: ${safeMsg}`,
        );
        if (CRITICAL_ROOT_FILES.has(name)) criticalFailures.push(name);
        else failed.push(name);
        continue;
      }
      if (preservedLst.isSymbolicLink()) {
        // Strip the hostile symlink. `rmSync` does NOT follow the link
        // target — the link node is unlinked in place.
        try {
          rmSync(target, { force: true });
          removed.push(name);
          logger.warn(
            `cleanWorkdirRoot: removed hostile preserved-name symlink ${safeName}`,
          );
        } catch (e) {
          const safeMsg = sanitizeLogEntry(
            (e as Error).message ?? String(e),
          );
          logger.warn(
            `cleanWorkdirRoot: failed to remove preserved-name symlink ${safeName}: ${safeMsg}`,
          );
          failed.push(name);
        }
        continue;
      }
      preserved.push(name);
      continue;
    }

    // Non-allowlisted entry: lstat + remove.
    // Safety net: lstat (does NOT follow symlinks) before removal — if the
    // entry is gone between readdir and rmSync (race), or unreadable, skip
    // and WARN. We never want a cleanup race to take down the build —
    // UNLESS the un-removed entry is a critical resolver-walks-up file
    // (`tsconfig.json` etc.). Those go in `criticalFailures` and turn into
    // a thrown GenerationError at the end of the function.
    // Helper to classify a failed removal: critical (Astro resolver bug),
    // sensitive (config injection), or non-critical (best-effort).
    const trackFailure = (n: string): void => {
      if (CRITICAL_ROOT_FILES.has(n) || isSensitiveRootFile(n)) {
        criticalFailures.push(n);
      } else {
        failed.push(n);
      }
    };

    let kind: "file" | "directory" | "symlink" | "other";
    try {
      const lst = lstatSync(target);
      if (lst.isSymbolicLink()) kind = "symlink";
      else if (lst.isDirectory()) kind = "directory";
      else if (lst.isFile()) kind = "file";
      else kind = "other";
    } catch (e) {
      const safeMsg = sanitizeLogEntry((e as Error).message ?? String(e));
      logger.warn(
        `cleanWorkdirRoot: lstat failed for ${safeName}: ${safeMsg}`,
      );
      trackFailure(name);
      continue;
    }

    try {
      // `recursive: true` removes directory trees; `force: true` swallows
      // missing-file races so a vanished entry doesn't break cleanup.
      // `rmSync` does NOT follow symlinks at the path itself — a symlink is
      // unlinked, never traversed into.
      rmSync(target, { recursive: true, force: true });
      removed.push(name);
      logger.warn(
        `cleanWorkdirRoot: removed stray workdir-root ${kind} ${safeName}`,
      );
    } catch (e) {
      const safeMsg = sanitizeLogEntry((e as Error).message ?? String(e));
      logger.warn(
        `cleanWorkdirRoot: failed to remove ${safeName}: ${safeMsg}`,
      );
      trackFailure(name);
    }
  }

  removed.sort();
  preserved.sort();
  failed.sort();
  criticalFailures.sort();

  logger.info(
    `cleanWorkdirRoot: removed ${removed.length} stray, preserved ${preserved.length}, failed ${failed.length}`,
  );

  if (criticalFailures.length > 0) {
    // Fail closed: continuing the build would either
    //   - replay the same opaque
    //     `[astro:build] failed to resolve "extends":"astro/tsconfigs/strict"`
    //     error from the workdir-root tsconfig (Astro resolver walks up to
    //     a parent without node_modules), OR
    //   - leave package-manager / runtime config the subsequent
    //     `npm install` would honor (`.npmrc`, `.env.local`, etc.).
    // Either way, the cleanup contract is broken; throw a phase-tagged
    // BUILD error with the file names so admins immediately see WHY.
    const safeNames = criticalFailures.map(sanitizeLogEntry).join(", ");
    throw new GenerationError(
      "BUILD",
      `Failed to remove critical/sensitive workdir-root file(s): ${safeNames}`,
      {
        notes:
          `cleanWorkdirRoot could not strip [${safeNames}] from the workdir root — ` +
          "either Astro will walk up and replay the resolver failure, OR " +
          "npm install will honor leftover package-manager config. " +
          "Likely cause: EPERM / read-only mount on /tmp.",
      },
    );
  }

  return { removed, preserved, failed };
}

/**
 * Decide whether a direct-child name should survive cleanup. Exported for
 * tests; not for use outside this module.
 *
 * Rules:
 *   1. Empty name — never preserved (defensive).
 *   2. Name in `WORKDIR_ROOT_PRESERVED` — preserved.
 *   3. Everything else — removed (INCLUDING `.env*`, `.npmrc`, etc).
 *
 * The narrow allowlist is intentional: a hostile generation must not be
 * able to plant package-manager / runtime config at the workdir root that
 * the subsequent `npm install` would honor.
 */
export function shouldPreserve(name: string): boolean {
  if (name.length === 0) return false;
  return WORKDIR_ROOT_PRESERVED.has(name);
}
