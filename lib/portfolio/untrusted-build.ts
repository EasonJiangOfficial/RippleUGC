/**
 * Guards for the two npm steps `worker/portfolio.ts` runs against
 * LLM-authored output (`<workdir>/out/`).
 *
 * THE CLASS
 * ---------
 * Everything under `./out/` — `package.json`, `package-lock.json`,
 * `.npmrc`, `node_modules/`, `astro.config.mjs`, every `.astro` file — is
 * written by a model whose only instruction set is `brief.json`, and
 * `brief.json` is filled in from an UNAUTHENTICATED public form
 * (`POST /api/portfolio/submit`, and again via the magic-link
 * `regenerate` free-text `feedback`). So every one of those files is
 * attacker-influenced text, and the worker then EXECUTES that tree.
 *
 * The pre-existing `--ignore-scripts` on `npm install` recorded the right
 * threat model and then covered only one door: install lifecycle hooks.
 * `npm run build` reads `scripts.build` straight out of the same
 * LLM-authored `package.json` and runs it with the worker's full
 * production env — DATABASE_URL, the AWS keys for the shared bucket,
 * VERCEL_TOKEN, CLAUDE_CODE_OAUTH_TOKEN. Two doors, one write; only one
 * door did the work.
 *
 * Two predicates close it, and both must be used together:
 *
 *   1. {@link pinSiteManifest} — restore the dependency manifest from the
 *      known-good `portfolio-scaffold/`, so `npm` can only ever resolve
 *      the scaffold's pinned tree and only ever run the scaffold's
 *      `scripts`. Also drops the LLM's `.npmrc` (which can repoint the
 *      registry at an attacker host, and which `--ignore-scripts` does
 *      not neutralise) and its `node_modules/` (which can arrive
 *      pre-poisoned via the S3 skill-output cache tarball, and which
 *      `npm install` will not re-verify file-by-file).
 *      This enforces what SKILL.md rule 8 already demands ("No new heavy
 *      dependencies") — it removes no capability the skill was promised.
 *
 *   2. {@link buildUntrustedBuildEnv} — hand those npm steps an ALLOWLIST
 *      env instead of `{ ...process.env }`. Build-time JS execution is
 *      inherent to Astro's SSG model (`.astro` frontmatter and
 *      `astro.config.mjs` both run in node during `astro build`, and the
 *      skill is explicitly told to edit `astro.config.mjs`), so the
 *      build WILL run model-authored code no matter what. What it must
 *      not have is the secrets.
 *
 * ponytail: this is not a sandbox. The build still runs as the worker
 * user with filesystem and network access, and on Linux it can still read
 * the PARENT process's `/proc/<ppid>/environ`. Closing that needs a
 * container/user boundary around the npm steps (a dedicated low-privilege
 * uid, or running the build in its own container), not another env
 * filter. Tracked separately — see the report on this change.
 *
 * Pure module — no Prisma, no env reads, no child_process.
 */
import { copyFileSync, existsSync, rmSync } from "fs";
import path from "path";
import { GenerationError } from "./generation-error";
import { sanitizeLogEntry } from "./log-sanitize";

/**
 * The ONLY env vars an npm step running on LLM-authored output inherits.
 *
 * Everything absent from this list is absent from the child — including
 * every secret. Add a key here only when a build genuinely cannot run
 * without it, and never add a key that can carry a credential.
 *
 * Deliberately NOT here:
 *   - `NODE_ENV` — pinned to "development" by the builder rather than
 *     inherited; a production value makes `npm install` skip
 *     devDependencies and the build then fails on missing tooling.
 *   - `NODE_OPTIONS` — an inherited value is attacker-irrelevant but
 *     lets deployment config change how the untrusted build's node
 *     starts; the generated site is tiny and needs no heap bump.
 *   - a blanket `npm_config_*` / `NPM_CONFIG_*` prefix — npm's config
 *     namespace is exactly where a registry `_authToken` lives.
 */
export const UNTRUSTED_BUILD_ENV_KEYS = [
  // Without PATH there is no `npm`; without HOME npm cannot find its
  // cache or `~/.npmrc`.
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "TERM",
  "USER",
  "LOGNAME",
  // Registry + cache location, when a deployment overrides them. Named
  // one by one rather than by prefix — see the note above.
  "NPM_CONFIG_REGISTRY",
  "npm_config_registry",
  "NPM_CONFIG_CACHE",
  "npm_config_cache",
  // Egress proxy. A proxy URL can embed credentials, which is why this
  // is the one judgement call in the list: without it `npm install`
  // cannot reach the registry at all on a proxied deployment, and a
  // proxy credential is not in the same class as DATABASE_URL or the
  // shared-bucket AWS keys.
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
] as const;

/**
 * Build the env for a child process that executes LLM-authored code.
 *
 * Allowlist, not denylist: a new secret added to the worker's
 * environment is excluded by default instead of leaking until somebody
 * remembers to name it.
 *
 * @param sourceEnv Base env to filter (typically `process.env`).
 * @returns A new env object containing only {@link UNTRUSTED_BUILD_ENV_KEYS}
 *          entries that are present and non-empty. Never mutates
 *          `sourceEnv`.
 */
export function buildUntrustedBuildEnv(
  sourceEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  // Pinned, not inherited. A worker running with NODE_ENV=production makes
  // `npm install` skip devDependencies and the Astro build then dies on
  // missing tooling; Vite sets its own NODE_ENV for the build anyway.
  // `NODE_ENV` is deliberately absent from UNTRUSTED_BUILD_ENV_KEYS, so
  // nothing below can overwrite this.
  const childEnv: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  for (const key of UNTRUSTED_BUILD_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) {
      childEnv[key] = value;
    }
  }
  return childEnv;
}

/**
 * Files restored verbatim from the scaffold. `package.json` decides what
 * `npm run build` executes; `package-lock.json` decides which code npm
 * fetches.
 */
export const PINNED_MANIFEST_FILES = [
  "package.json",
  "package-lock.json",
] as const;

/**
 * LLM-authored entries deleted outright before install. None of these has
 * a legitimate counterpart in the scaffold, and each is an execution or
 * resolution path of its own.
 */
export const DROPPED_SITE_ENTRIES = [
  // Can repoint `registry`, set `script-shell`, or carry `_authToken`.
  ".npmrc",
  // Overrides package-lock.json entirely if present.
  "npm-shrinkwrap.json",
  // May arrive pre-populated (the skill runs its own `npm install`, and
  // the S3 skill-output cache tarballs `./out/` wholesale). `npm
  // install` reconciles the tree against the lockfile but does not
  // re-verify the CONTENTS of packages already on disk.
  "node_modules",
] as const;

export interface PinSiteManifestOptions {
  /** Absolute path to the trusted `portfolio-scaffold/` directory. */
  scaffoldDir: string;
  /** Absolute path to the LLM-authored site directory (`<workdir>/out`). */
  siteDir: string;
  /** Optional brief hash, passed through to `GenerationError.context`. */
  briefHash?: string;
}

export interface PinSiteManifestResult {
  /** Manifest files restored from the scaffold. */
  pinned: string[];
  /** LLM-authored entries removed. */
  removed: string[];
}

/**
 * Replace the LLM-authored dependency manifest under `siteDir` with the
 * scaffold's, and delete the sibling files that could reintroduce
 * attacker-chosen code into the install.
 *
 * MUST run after `validateOutDir` (so `siteDir` is known to be a real,
 * contained directory) and BEFORE `npm install` / `npm run build`.
 *
 * @throws GenerationError("BUILD") when the scaffold has no
 *         `package.json` (a broken deployment — failing the job is the
 *         only safe outcome, since the alternative is building the
 *         attacker's manifest).
 */
export function pinSiteManifest(
  options: PinSiteManifestOptions,
): PinSiteManifestResult {
  const { scaffoldDir, siteDir, briefHash } = options;

  const scaffoldPkg = path.join(scaffoldDir, "package.json");
  if (!existsSync(scaffoldPkg)) {
    throw new GenerationError(
      "BUILD",
      "trusted scaffold package.json is missing — refusing to build the generated manifest",
      {
        briefHash,
        notes: `expected ${sanitizeLogEntry(scaffoldPkg)}`,
      },
    );
  }

  const pinned: string[] = [];
  const removed: string[] = [];

  for (const name of PINNED_MANIFEST_FILES) {
    const src = path.join(scaffoldDir, name);
    const dest = path.join(siteDir, name);
    // `rmSync` first: `dest` may be a symlink (copyFileSync would follow
    // it and write THROUGH the link) or a directory.
    rmSync(dest, { recursive: true, force: true });
    if (existsSync(src)) {
      copyFileSync(src, dest);
      pinned.push(name);
    } else {
      // The scaffold has no such file, so neither may the generated
      // site — a stale LLM-authored one would out-rank the pinned
      // package.json (this is exactly the npm-shrinkwrap case).
      removed.push(name);
    }
  }

  for (const name of DROPPED_SITE_ENTRIES) {
    const dest = path.join(siteDir, name);
    if (existsSync(dest)) removed.push(name);
    rmSync(dest, { recursive: true, force: true });
  }

  return { pinned, removed };
}
