/**
 * Worker-side loader for the vendored design references.
 *
 * The references live as markdown files with YAML frontmatter under
 * `.claude/skills/ugc-portfolio-maker/design-refs/`. This module reads them
 * from disk at worker job time and parses each into a `DesignRef`. The
 * portfolio worker then calls `pickDesignRefsForVibe` to pick the per-brief
 * subset and writes those into the seeded skill dir before spawning the CLI.
 *
 * Worker-only: imports node `fs`. Never bundled into the client form. Kept
 * separate from `design-refs.ts` (which is the pure selector) so the client
 * bundle can `import { pickDesignRefsForVibe }` without dragging fs in.
 */
import { readdirSync, readFileSync, existsSync, lstatSync } from "fs";
import path from "path";
import { toDesignRef, type AestheticVibe, type DesignRef } from "./design-refs";

const ALLOWED_VIBES = new Set<AestheticVibe>([
  "MINIMAL",
  "BOLD_EDITORIAL",
  "PLAYFUL",
  "LUXURY",
  "DARK_MODE",
  "VIBRANT",
]);

/**
 * Parse a YAML frontmatter block out of a markdown file body.
 *
 * Returns `{ frontmatter, body }` when a `---` delimited frontmatter block
 * is present, or `null` when the file does not start with one. The parser
 * is intentionally minimal — we only need string scalars and inline `[a, b]`
 * arrays of string scalars. A real YAML parser would be overkill (and add
 * a heavy dep to the worker) for this curated, hand-authored corpus.
 */
function parseFrontmatter(raw: string): {
  frontmatter: Record<string, string | readonly string[]>;
  body: string;
} | null {
  if (!raw.startsWith("---")) return null;
  // Frontmatter must end with a line that is exactly "---" (with no
  // trailing content). Scan for the closing marker.
  const lines = raw.split("\n");
  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return null;
  const fmLines = lines.slice(1, endIdx);
  const body = lines.slice(endIdx + 1).join("\n").trimStart();

  const fm: Record<string, string | string[]> = {};
  for (const line of fmLines) {
    // Ignore blank / comment lines.
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    const valRaw = m[2].trim();
    if (valRaw.startsWith("[") && valRaw.endsWith("]")) {
      const arr = valRaw
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
      fm[key] = arr;
    } else {
      fm[key] = valRaw.replace(/^["']|["']$/g, "");
    }
  }
  return { frontmatter: fm, body };
}

/** Coerce a value into a string-array, dropping non-strings. */
function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((s): s is string => typeof s === "string");
  if (typeof v === "string") return [v];
  return [];
}

/**
 * Load + parse every `.md` file under `<srcSkillDir>/design-refs/`.
 *
 * Returns an empty array (NOT throw) when the directory is missing — the
 * skill is allowed to run without design refs (degraded but functional).
 * Malformed files are skipped with a `console.warn` so an operator can spot
 * them in the worker log without breaking the run.
 *
 * @param srcSkillDir — absolute path to the `ugc-portfolio-maker` skill in
 *   the repo (the parent of `design-refs/`).
 */
export function loadDesignRefsCorpus(srcSkillDir: string): readonly DesignRef[] {
  const refsDir = path.join(srcSkillDir, "design-refs");
  if (!existsSync(refsDir)) return [];

  let stat;
  try {
    stat = lstatSync(refsDir);
  } catch {
    return [];
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return [];

  let entries: string[];
  try {
    entries = readdirSync(refsDir).filter((n) => n.endsWith(".md"));
  } catch {
    return [];
  }

  const refs: DesignRef[] = [];
  for (const name of entries) {
    const full = path.join(refsDir, name);
    let raw: string;
    try {
      raw = readFileSync(full, "utf-8");
    } catch {
      continue;
    }
    const parsed = parseFrontmatter(raw);
    if (!parsed) {
      console.warn(`[design-refs] skipping ${name} — no frontmatter`);
      continue;
    }
    const fm = parsed.frontmatter;
    const slug = typeof fm.slug === "string" ? fm.slug : name.replace(/\.md$/, "");
    const title = typeof fm.title === "string" ? fm.title : slug;
    const vibesRaw = asStringArray(fm.vibes);
    const vibes = vibesRaw.filter((v): v is AestheticVibe =>
      ALLOWED_VIBES.has(v as AestheticVibe),
    );
    if (vibes.length === 0) {
      console.warn(
        `[design-refs] skipping ${name} — no valid vibes in frontmatter`,
      );
      continue;
    }
    const niches = asStringArray(fm.niches);
    refs.push(
      toDesignRef(
        {
          slug,
          title,
          vibes,
          niches,
          source: typeof fm.source === "string" ? fm.source : undefined,
          license: typeof fm.license === "string" ? fm.license : undefined,
        },
        parsed.body,
      ),
    );
  }

  return refs;
}
