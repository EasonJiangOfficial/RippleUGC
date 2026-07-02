/**
 * Campaign/brand name similarity — pure, dependency-free (unit-testable in
 * node env). Used by the admin "Group campaigns" clustering (fuzzy-merge of
 * same-ish-named manual campaigns) and the join picker's "suggested for you"
 * strip. Suggestion-only — never drives an automatic write.
 */

/** Lowercase, strip punctuation, collapse whitespace. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Token set after normalization (empty for punctuation-only names). */
function tokens(name: string): Set<string> {
  const n = normalizeName(name);
  return new Set(n === "" ? [] : n.split(" "));
}

/**
 * Similarity in [0, 1]: exact normalized match = 1; otherwise the Jaccard
 * overlap of the token sets. "Glow Skincare" vs "glow  skincare!" → 1;
 * "Glow Skincare UGC" vs "Glow Skincare" → 2/3.
 */
export function nameSimilarity(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (na === "" || nb === "") return 0;
  if (na === nb) return 1;
  const ta = tokens(a);
  const tb = tokens(b);
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Default clustering threshold — tuned loose enough for spacing/punctuation
 *  variants and a stray extra token, tight enough to avoid unrelated names. */
export const NAME_CLUSTER_THRESHOLD = 0.6;

export interface NamedItem {
  id: string;
  name: string;
}

/**
 * Greedy single-link clustering: each item joins the first cluster whose SEED
 * name is similar enough, else seeds a new cluster. O(n·clusters) — fine for
 * the admin's ungrouped-campaign counts. Returns only clusters with ≥2 items
 * (singletons aren't group candidates).
 */
export function clusterBySimilarName<T extends NamedItem>(
  items: readonly T[],
  threshold: number = NAME_CLUSTER_THRESHOLD,
): T[][] {
  const clusters: { seed: string; members: T[] }[] = [];
  for (const item of items) {
    const hit = clusters.find(
      (c) => nameSimilarity(c.seed, item.name) >= threshold,
    );
    if (hit) hit.members.push(item);
    else clusters.push({ seed: item.name, members: [item] });
  }
  return clusters.filter((c) => c.members.length >= 2).map((c) => c.members);
}
