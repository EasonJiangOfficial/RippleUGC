/**
 * lib/community/opportunities/niches.ts — server-side niche normalization.
 *
 * The DB column is `niches String[]` with an inline cardinality CHECK (≤10) and
 * per-item length is capped in zod (≤40). Whatever a client sends, the server
 * NORMALIZES on write to keep the tag space from fragmenting (plan §2.3):
 *   - trim each item,
 *   - lower-case,
 *   - drop empties,
 *   - de-duplicate (first occurrence wins, order preserved),
 *   - cap at {@link MAX_NICHES}.
 *
 * Returns a BRAND-NEW array every time — never the caller's array by reference
 * (immutability rail / verifier C7): the returned value is what gets persisted,
 * and it must not alias the request-parsed array.
 */
export const MAX_NICHES = 10;

export function normalizeNiches(input: readonly string[] | undefined): string[] {
  if (!input || input.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const v = raw.trim().toLowerCase();
    if (v.length === 0) continue;
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= MAX_NICHES) break;
  }
  return out;
}
