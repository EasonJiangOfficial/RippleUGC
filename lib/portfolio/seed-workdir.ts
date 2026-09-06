/**
 * Seed a portfolio generation workdir with the custom skills the Claude Code
 * CLI must be able to invoke.
 *
 * Claude Code resolves project skills relative to its `cwd` (and ancestors).
 * The portfolio worker spawns the `claude` CLI inside a freshly-created
 * `/tmp/portfolio-<id>-<ts>/` workdir, whose ancestors (`/tmp`, `/`) contain
 * no `.claude/skills/`. Without seeding, the CLI sees only its BUILT-IN
 * skills, the `/ugc-portfolio-maker` command is "not in the list of available
 * skills I can invoke", and the run finishes without producing `./out` —
 * the failure we tag as OUT_MISSING.
 *
 * This module copies the five skills the generation pipeline depends on
 * (the entrypoint plus its four design helpers) from the repo's
 * `.claude/skills/` into `<workdir>/.claude/skills/`, so the CLI's skill
 * resolver finds them when it starts up.
 *
 * Pure module — no Prisma, no env reads, no child_process. The repoRoot is
 * passed in by the caller so this is fully testable with a temp source dir.
 *
 * If any required skill source is missing on disk, this throws a
 * phase-tagged `GenerationError("BRIEF_BUILD", ...)` rather than letting the
 * CLI continue with a blind spot. That surfaces as a structured failure in
 * the live log AND the admin Portfolio Detail panel, rather than crashing
 * the worker with an opaque ENOENT.
 */
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync } from "fs";
import path from "path";
import { GenerationError } from "./generation-error";

/**
 * Skills the portfolio generation pipeline depends on. Order:
 *   1. `ugc-portfolio-maker` — the entrypoint command the worker invokes
 *      via the prompt "Run /ugc-portfolio-maker against ./brief.json ...".
 *   2-6. The five design helpers it chains into:
 *      - `ui-ux-pro-max`        (design intelligence + token data)
 *      - `design-taste-frontend` (sr. UI/UX engineering rules)
 *      - `critique`             (visual hierarchy + cognitive load review)
 *      - `bolder`               (amplify safe / boring designs)
 *      - `overdrive`            (push past the safe-template frame — vibe-conditional)
 *
 * These are vendored into the repo at `.claude/skills/<name>/` and ship with
 * the worker image because the Railway build copies the whole tree (there is
 * no Dockerfile any more — Dockerfile.worker was deleted on 2026-09-06, since
 * nothing built it and its CMD bypassed worker/start.ts's role dispatch).
 * Listed here so the seed step fails loudly with a phase-tagged error if any
 * one of them is missing.
 *
 * See `.gitignore` — `.claude/*` is excluded with explicit re-include
 * exceptions for these six directories so they're tracked in git.
 */
export const PORTFOLIO_SKILL_NAMES = [
  "ugc-portfolio-maker",
  "ui-ux-pro-max",
  "design-taste-frontend",
  "critique",
  "bolder",
  "overdrive",
] as const;

export interface SeedWorkdirOptions {
  /** Absolute path to the repo root (where `.claude/skills/` lives). */
  repoRoot: string;
  /** Absolute path to the destination workdir. Must already exist. */
  workdir: string;
  /** Override the list of skills to copy. Defaults to PORTFOLIO_SKILL_NAMES. */
  skills?: readonly string[];
}

export interface SeedWorkdirResult {
  /** Absolute path to the seeded `.claude/skills/` dir inside the workdir. */
  destSkillsDir: string;
  /** Names of the skills successfully copied (in order). */
  seeded: readonly string[];
}

/**
 * Copy the required `.claude/skills/<name>/` directories from `repoRoot`
 * into `<workdir>/.claude/skills/<name>/` so the Claude CLI's skill
 * resolver finds them when it starts inside `workdir`.
 *
 * Throws `GenerationError("BRIEF_BUILD", ...)` if:
 *   - Any required skill source directory is missing.
 *   - `cpSync` fails (disk full, EPERM, etc.) — wraps the OS error so it
 *     surfaces as a structured BRIEF_BUILD failure in the live log instead
 *     of crashing the worker with an opaque ENOENT.
 *
 * Notes:
 *   - `recursive: true` mirrors the entire subtree (SKILL.md, /data, /reference, etc.).
 *   - We do NOT use a `filter:` here. The skill dirs are tiny and we want
 *     `data/*.csv`, `reference/*.md`, etc. to come along verbatim.
 *   - We do NOT delete or overwrite anything outside the seeded skill
 *     directories — safe to call after the scaffold has already been
 *     copied into `workdir` (scaffold contains no `.claude/`).
 */
export function seedWorkdirSkills(
  options: SeedWorkdirOptions,
): SeedWorkdirResult {
  const { repoRoot, workdir } = options;
  const skills = options.skills ?? PORTFOLIO_SKILL_NAMES;

  if (!existsSync(workdir)) {
    throw new GenerationError(
      "BRIEF_BUILD",
      `Cannot seed skills — workdir does not exist: ${workdir}`,
      { notes: "seedWorkdirSkills called before workdir was created" },
    );
  }

  const srcSkillsRoot = path.join(repoRoot, ".claude", "skills");
  const destSkillsDir = path.join(workdir, ".claude", "skills");

  // Pre-flight: verify every required skill source is a real directory
  // containing a `SKILL.md` (the file Claude Code's resolver reads to
  // register the skill). Doing this BEFORE any copy means a partial seed
  // never leaves the workdir in a half-set-up state for the CLI to find.
  //
  // We also reject symlinks at this level: a vendored skill should never
  // be a symlink, and copying a symlink that escapes the `.claude/skills/`
  // root would silently leak unrelated repo paths into the workdir the
  // spawned Claude CLI then reads from.
  const missing: string[] = [];
  const malformed: string[] = [];
  for (const name of skills) {
    const src = path.join(srcSkillsRoot, name);
    if (!existsSync(src)) {
      missing.push(name);
      continue;
    }
    let lst;
    try {
      lst = lstatSync(src);
    } catch (e) {
      malformed.push(`${name} (lstat failed: ${(e as Error).message ?? String(e)})`);
      continue;
    }
    if (lst.isSymbolicLink()) {
      malformed.push(`${name} (symlink — refuse for safety)`);
      continue;
    }
    if (!lst.isDirectory()) {
      malformed.push(`${name} (not a directory)`);
      continue;
    }
    const skillMd = path.join(src, "SKILL.md");
    if (!existsSync(skillMd)) {
      malformed.push(`${name} (missing SKILL.md)`);
      continue;
    }
    // Use lstatSync so a symlink at SKILL.md is detected as such — statSync
    // would follow the link and `isFile()` would lie about its real nature,
    // letting a `SKILL.md -> /etc/passwd`-shaped path through preflight.
    let skillMdLst;
    try {
      skillMdLst = lstatSync(skillMd);
    } catch (e) {
      malformed.push(
        `${name} (SKILL.md lstat failed: ${(e as Error).message ?? String(e)})`,
      );
      continue;
    }
    if (skillMdLst.isSymbolicLink()) {
      malformed.push(`${name} (SKILL.md is a symlink — refuse for safety)`);
      continue;
    }
    if (!skillMdLst.isFile()) {
      malformed.push(`${name} (SKILL.md is not a file)`);
    }
  }
  if (missing.length > 0 || malformed.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
    if (malformed.length > 0) parts.push(`malformed: ${malformed.join("; ")}`);
    throw new GenerationError(
      "BRIEF_BUILD",
      `Required portfolio skill(s) unusable at ${srcSkillsRoot} — ${parts.join(" | ")}`,
      {
        notes:
          `repoRoot=${repoRoot}; expected each <repoRoot>/.claude/skills/<name>/SKILL.md to be a real file (no symlinks). ` +
          "Check the worker Docker image / .gitignore — these skills must be vendored.",
      },
    );
  }

  try {
    mkdirSync(destSkillsDir, { recursive: true });
  } catch (e) {
    throw new GenerationError(
      "BRIEF_BUILD",
      `Failed to create ${destSkillsDir}: ${(e as Error).message ?? String(e)}`,
      { notes: "mkdirSync threw inside seedWorkdirSkills" },
    );
  }

  for (const name of skills) {
    const src = path.join(srcSkillsRoot, name);
    const dest = path.join(destSkillsDir, name);
    try {
      // `verbatimSymlinks: true` preserves any symlink within the source
      // verbatim (vs. dereferencing it), but combined with the symlink
      // rejection in the preflight above, no symlinks at the skill-root
      // level are allowed. We still pass it so nested symlinks would be
      // copied as relative links (not silently resolved into out-of-tree
      // file contents).
      cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
    } catch (e) {
      throw new GenerationError(
        "BRIEF_BUILD",
        `Failed to copy skill ${name}: ${(e as Error).message ?? String(e)}`,
        {
          notes: `cpSync threw seeding ${src} → ${dest}`,
        },
      );
    }
  }

  return {
    destSkillsDir,
    seeded: skills,
  };
}

// ─── Project settings seeding (additive) ─────────────────────────────────────

export interface SeedWorkdirSettingsResult {
  /** True when the project's `.claude/settings.json` was copied into the workdir. */
  copied: boolean;
  /** Absolute destination path (always set, even when not copied). */
  dest: string;
}

/**
 * Copy the repo's `.claude/settings.json` into the workdir so the spawned
 * Claude CLI picks up project-level MCP declarations (specifically the
 * 21st.dev `magic` MCP). Best-effort: when the file is absent in the repo
 * the workdir gets none and the CLI runs with whatever MCPs its global
 * config / env declares.
 *
 * The file is sanitised on the way through:
 *   - Symlinks at the source path are REJECTED (defense in depth).
 *   - Anything that isn't a regular file is REJECTED.
 *
 * Returns `{ copied: false }` (rather than throw) on every "absent" / "wrong
 * shape" case so the caller can log + continue. A genuine I/O failure
 * (e.g. EACCES on the destination) DOES throw a phase-tagged
 * `GenerationError("BRIEF_BUILD", ...)` so disk-full is surfaced
 * structurally in the live log instead of crashing the worker.
 */
export function seedWorkdirProjectSettings(opts: {
  repoRoot: string;
  workdir: string;
}): SeedWorkdirSettingsResult {
  const { repoRoot, workdir } = opts;
  const src = path.join(repoRoot, ".claude", "settings.json");
  const destDir = path.join(workdir, ".claude");
  const dest = path.join(destDir, "settings.json");

  if (!existsSync(src)) return { copied: false, dest };

  // Reject symlink / non-file source — never copy something hostile into
  // the workdir where the CLI will load it as authoritative config.
  let srcStat;
  try {
    srcStat = lstatSync(src);
  } catch {
    return { copied: false, dest };
  }
  if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
    return { copied: false, dest };
  }

  try {
    mkdirSync(destDir, { recursive: true });
  } catch (e) {
    throw new GenerationError(
      "BRIEF_BUILD",
      `Failed to create ${destDir}: ${(e as Error).message ?? String(e)}`,
      { notes: "mkdirSync threw inside seedWorkdirProjectSettings" },
    );
  }
  // Pre-existing dest may be a symlink — `copyFileSync` follows symlinks at
  // the destination, which would let an attacker who pre-creates the file
  // redirect the write outside the workdir. Refuse to overwrite a symlink
  // at the destination and decline the seed in that case (best-effort:
  // the worker can keep going without project settings, see the
  // `result.copied === false` log site in worker/portfolio.ts).
  try {
    const destStat = lstatSync(dest);
    if (destStat.isSymbolicLink()) {
      return { copied: false, dest };
    }
  } catch {
    // ENOENT — dest does not exist yet, which is the expected path.
  }
  try {
    copyFileSync(src, dest);
  } catch (e) {
    throw new GenerationError(
      "BRIEF_BUILD",
      `Failed to copy .claude/settings.json into workdir: ${(e as Error).message ?? String(e)}`,
      { notes: `copyFileSync ${src} → ${dest} threw` },
    );
  }
  return { copied: true, dest };
}
