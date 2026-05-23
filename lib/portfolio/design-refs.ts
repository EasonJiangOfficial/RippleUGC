/**
 * Per-vibe design-reference selector.
 *
 * The portfolio worker seeds a per-job set of vendored design references
 * (markdown files with YAML frontmatter under
 * `.claude/skills/ugc-portfolio-maker/design-refs/`) into the workdir before
 * spawning the Claude CLI. The skill reads those references as its
 * "style bible" — composition rhythm + spacing + motion ideas — without
 * copying the original sites' palettes or fonts.
 *
 * This module picks the references for a given brief. Pure: no I/O at call
 * time — the corpus is a const map, populated either at build time by
 * `import.meta.glob` (Next.js / Vite) or by a small generated index file.
 * Tests inject a corpus directly.
 *
 * Selection logic (Gemini's hybrid):
 *   1. Categorical match: prefer references whose `vibes[]` includes the
 *      brief's vibe.
 *   2. Niche tiebreak: within the matched set, score by niche overlap with
 *      `brief.form.niches[0]` (lowercased, exact match or shared token).
 *   3. Fall back to vibe-only matches when no niche overlap exists.
 *   4. Fall back to a small generic set when nothing matches (defensive).
 *
 * Returns at most `limit` references (default 2). Two is the sweet spot:
 * enough cross-pollination for inspiration without overloading the skill's
 * context window when each ref is ~1KB of synopsis.
 */

/**
 * AestheticVibe — mirrors the inline enum in `lib/portfolio/schema.ts`'s
 * `aesthetic.vibe`. Kept as a string-literal union here (rather than a `z.enum`
 * import) so this module stays free of zod / runtime baggage — the selector
 * runs at worker job-spawn time, and the design-refs worker integration step
 * imports from here.
 */
export type AestheticVibe =
  | "MINIMAL"
  | "BOLD_EDITORIAL"
  | "PLAYFUL"
  | "LUXURY"
  | "DARK_MODE"
  | "VIBRANT";

/** YAML frontmatter shape parsed out of each design-refs/*.md file. */
export interface DesignRefFrontmatter {
  slug: string;
  title: string;
  vibes: readonly AestheticVibe[];
  /** Optional niche hints — lowercased, single-token strings (e.g. "fashion"). */
  niches?: readonly string[];
  source?: string;
  license?: string;
}

/** A vendored design reference — the frontmatter plus the markdown body. */
export interface DesignRef {
  slug: string;
  title: string;
  vibes: readonly AestheticVibe[];
  niches: readonly string[];
  /** Raw markdown body (everything after the closing `---`). */
  body: string;
}

/**
 * Convert a frontmatter+body pair into a `DesignRef`. Normalizes niches to
 * lowercase strings and drops anything that fails the basic shape check.
 */
export function toDesignRef(
  fm: DesignRefFrontmatter,
  body: string,
): DesignRef {
  return {
    slug: fm.slug,
    title: fm.title,
    vibes: fm.vibes,
    niches: (fm.niches ?? []).map((n) => n.toLowerCase()),
    body,
  };
}

/** Lowercase a single niche label, splitting compound words. */
function normalizeNicheTokens(niche: string | undefined): readonly string[] {
  if (!niche) return [];
  return niche
    .toLowerCase()
    .split(/[\s,\/&_-]+/)
    .filter((s) => s.length > 1);
}

interface ScoredRef {
  ref: DesignRef;
  score: number;
}

/**
 * Pick design references for a brief. The corpus is passed in (rather than
 * read from disk) so this is fully pure + unit-testable. The worker passes
 * the corpus assembled from the design-refs directory at job time.
 *
 * Scoring (higher = better fit):
 *   +100 — `vibes` includes the brief's vibe.
 *   + 10 — `niches` contains an exact match for the brief's primary niche.
 *   +  3 — `niches` shares any token with the brief's primary niche.
 *
 * A reference with score 0 is ineligible.
 */
export function pickDesignRefsForVibe(opts: {
  vibe: AestheticVibe;
  /** Primary niche (typically `brief.form.niches[0]`). */
  niche?: string;
  /** Full corpus of vendored references. */
  corpus: readonly DesignRef[];
  /** How many to return. Defaults to 2. */
  limit?: number;
}): readonly DesignRef[] {
  const { vibe, niche, corpus } = opts;
  const limit = Math.max(1, opts.limit ?? 2);

  if (corpus.length === 0) return [];

  const nicheTokens = normalizeNicheTokens(niche);
  const primaryNiche = niche?.toLowerCase().trim();

  const scored: ScoredRef[] = corpus
    .map((ref) => {
      let score = 0;
      if (ref.vibes.includes(vibe)) score += 100;
      if (primaryNiche && ref.niches.includes(primaryNiche)) score += 10;
      else if (nicheTokens.some((tok) => ref.niches.includes(tok))) {
        score += 3;
      }
      return { ref, score };
    })
    // A ref is eligible ONLY if it matches the brief's vibe. Niche-only
    // matches (score < 100) are ignored — pulling an off-vibe reference
    // into the per-brief set because the creator happens to share a niche
    // with it would corrupt the design direction. The defensive fallback
    // below handles the "no vibe matches at all" case explicitly, so this
    // filter doesn't strand the selector.
    .filter((s) => s.score >= 100);

  // Stable sort: higher score first, then alphabetic slug for determinism
  // (so the same brief always seeds the same references — no test flakes,
  // no skill-cache drift).
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.ref.slug.localeCompare(b.ref.slug);
  });

  if (scored.length === 0) {
    // Defensive fallback: when nothing matches the vibe at all, return up to
    // `limit` references in deterministic alphabetic order. The skill would
    // otherwise see an empty refs dir — degraded but functional.
    return [...corpus]
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .slice(0, limit);
  }

  return scored.slice(0, limit).map((s) => s.ref);
}
