/**
 * Per-brief design-references seeding.
 *
 * After `seedWorkdirSkills` has copied the entire `ugc-portfolio-maker` skill
 * (including all vendored references under `design-refs/`) into the workdir,
 * this step PRUNES that directory to just the references selected for THIS
 * brief by `pickDesignRefsForVibe`. The skill then opens a small, curated
 * set instead of the full corpus — keeps the design intent focused without
 * dropping the vendored content from the repo.
 *
 * Best-effort: a failure to read the corpus, pick refs, or prune the directory
 * logs a WARN via the passed logger and returns silently. The skill is allowed
 * to run without design refs (degraded but functional — see SKILL.md
 * "Design references" section) so this step must never fail the job.
 *
 * Worker-side only — imports node `fs`. Tests inject the picker (a pure
 * function from `design-refs.ts`) and a fake fs surface.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  rmSync,
} from "fs";
import path from "path";
import { loadDesignRefsCorpus } from "./design-refs-loader";
import {
  pickDesignRefsForVibe,
  type AestheticVibe,
  type DesignRef,
} from "./design-refs";

/** Minimal logger contract — matches the JobLogger surface we need. */
export interface SeedDesignRefsLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
}

export interface SeedDesignRefsOptions {
  /** Absolute path to the repo root (where the source skill lives). */
  repoRoot: string;
  /** Absolute path to the workdir (where the seeded skill lives). */
  workdir: string;
  /** The brief's vibe — drives reference selection. */
  vibe: AestheticVibe;
  /** Primary niche (typically `brief.form.niches[0]`). */
  niche?: string;
  /** How many references to retain. Defaults to 2. */
  limit?: number;
  /** Live-log surface. */
  logger?: SeedDesignRefsLogger;
}

export interface SeedDesignRefsResult {
  /** Slugs of the references kept in the workdir (in order of fit). */
  kept: readonly string[];
  /** Slugs that were present in the corpus but pruned for this brief. */
  pruned: readonly string[];
}

/**
 * Prune the seeded `design-refs/` directory to just the references picked
 * for the brief.
 *
 * Returns `{ kept: [], pruned: [] }` and logs a WARN when:
 *   - the seeded skill directory does not exist (call site sequencing bug),
 *   - the design-refs directory is empty / missing (no-op),
 *   - the corpus parses to zero entries (malformed frontmatter — see
 *     `design-refs-loader.ts`'s WARN logging).
 */
export function seedDesignRefs(
  options: SeedDesignRefsOptions,
): SeedDesignRefsResult {
  const { repoRoot, workdir, vibe, niche, limit, logger } = options;

  const srcSkillDir = path.join(
    repoRoot,
    ".claude",
    "skills",
    "ugc-portfolio-maker",
  );
  const destRefsDir = path.join(
    workdir,
    ".claude",
    "skills",
    "ugc-portfolio-maker",
    "design-refs",
  );

  if (!existsSync(destRefsDir)) {
    logger?.warn(
      `design-refs: workdir refs dir missing at ${destRefsDir} — skipping prune`,
    );
    return { kept: [], pruned: [] };
  }

  // lstat (not stat) so a malicious symlink doesn't get traversed.
  let stat;
  try {
    stat = lstatSync(destRefsDir);
  } catch (e) {
    logger?.warn(
      `design-refs: lstat failed at ${destRefsDir}: ${(e as Error).message ?? String(e)}`,
    );
    return { kept: [], pruned: [] };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    logger?.warn(
      `design-refs: ${destRefsDir} is not a real directory — skipping prune`,
    );
    return { kept: [], pruned: [] };
  }

  // Load the corpus from the REPO (not the workdir) — we want the canonical
  // shipped set as the picker's input, not whatever happens to be in the
  // workdir if a previous run mutated it.
  let corpus: readonly DesignRef[];
  try {
    corpus = loadDesignRefsCorpus(srcSkillDir);
  } catch (e) {
    logger?.warn(
      `design-refs: failed to load corpus from ${srcSkillDir}: ${(e as Error).message ?? String(e)}`,
    );
    return { kept: [], pruned: [] };
  }
  if (corpus.length === 0) {
    logger?.warn("design-refs: corpus is empty — skipping prune");
    return { kept: [], pruned: [] };
  }

  const picked = pickDesignRefsForVibe({ vibe, niche, corpus, limit });
  const keepSlugs = new Set(picked.map((p) => p.slug));

  // Enumerate the destination dir and prune anything NOT in the keep set.
  // Each design-ref ships as a single `.md` file named after its slug.
  let files: string[];
  try {
    files = readdirSync(destRefsDir).filter((n) => n.endsWith(".md"));
  } catch (e) {
    logger?.warn(
      `design-refs: readdir failed at ${destRefsDir}: ${(e as Error).message ?? String(e)}`,
    );
    return { kept: [], pruned: [] };
  }

  const pruned: string[] = [];
  for (const name of files) {
    const slug = name.replace(/\.md$/, "");
    if (keepSlugs.has(slug)) continue;
    try {
      rmSync(path.join(destRefsDir, name), { force: true });
      pruned.push(slug);
    } catch (e) {
      logger?.warn(
        `design-refs: failed to prune ${name}: ${(e as Error).message ?? String(e)}`,
      );
    }
  }

  const kept = picked.map((p) => p.slug);
  logger?.info(
    `design-refs: kept [${kept.join(", ") || "none"}], pruned ${pruned.length}`,
  );
  return { kept, pruned };
}
