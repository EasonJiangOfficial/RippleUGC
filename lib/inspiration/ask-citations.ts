/**
 * Defensive parsing for `TrendAskQuery.citations` — a Prisma `Json?` column
 * (see prisma/schema.prisma). A DB Json column is untrusted input by
 * definition (hand-edited rows, a future schema change, a partially-written
 * row from a crashed worker), so callers must treat it as `unknown` and skip
 * malformed entries rather than trust it blindly. Mirrors the
 * `sanitizeCpmTiers` pattern in lib/pay-cpm.ts: array-check, then a light
 * structural check per entry, filtering out anything that doesn't look like
 * a citation instead of throwing.
 *
 * Deliberately light on SCALAR fields — checks `kind`/`index` only, not every
 * scalar per citation kind — so it doesn't become brittle against additive
 * field changes to AskVideoCitation/AskCreatorCitation/AskFormatCitation.
 *
 * ARRAY fields are the one exception, and they are repaired rather than merely
 * checked. A citation's declared `T[]` fields are the ones the UI dereferences
 * without a guard (`citation.exampleVideos.length`, `citation.nicheNames.map`),
 * because TypeScript promises they exist. A `Json` column makes that promise
 * unenforceable: rows written by an older worker predate fields added later.
 * Production proof — of 22 persisted `format` citations, 14 were written before
 * `exampleVideos` existed (added in #54 / reshaped in #1006) and read back with
 * the key absent. Those rows passed the old kind/index check unchanged and then
 * crashed CitationCard at `citation.exampleVideos.length` with
 * "TypeError: Cannot read properties of undefined (reading 'length')" —
 * escaping to the /inspiration route error boundary and white-screening the
 * page (SystemAlert client/render CLIENT_RENDER_CRASH, route "/inspiration").
 * Normalizing here — at the single trust boundary every citation crosses — is
 * what makes the component's `Array<…>` type honest again, rather than
 * sprinkling `?? []` over every render site.
 *
 * Split out of ask.ts (which imports `@/lib/prisma`) into its own
 * server-safe, dependency-free module so client components — AskPanel, which
 * renders citations fetched over the wire — can import the sanitizer without
 * pulling Prisma into the browser bundle. ask.ts re-exports this for
 * server-side callers so `AskCitation` + its sanitizer both trace back to one
 * source of truth.
 */
import type { AskCitation } from "./ask";

/**
 * Parse a `TrendAskQuery.citations` Json value (or any citations array
 * received over the wire) into a safe `AskCitation[]`.
 *
 * - Non-array input (null, a string, an object) → `[]`. Covers legacy rows
 *   (citations column added after existing rows were written — those read
 *   back `null`) and any other unexpected shape.
 * - Array entries that don't look like a citation (missing/wrong-typed
 *   `kind` or `index`) are dropped rather than crashing the caller.
 * - Surviving entries get their declared array fields NORMALIZED to a real
 *   array (see ARRAY_FIELDS_BY_KIND) so the UI's unguarded `.length` / `.map`
 *   can never hit `undefined`.
 */
export function sanitizeAskCitations(value: unknown): AskCitation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isPlausibleAskCitation).map(normalizeArrayFields);
}

/**
 * Every array-typed field each citation kind declares. Keep in sync with the
 * `AskVideoCitation` / `AskCreatorCitation` / `AskFormatCitation` interfaces in
 * lib/inspiration/ask.ts — a new `T[]` field there needs an entry here, or a
 * legacy row missing it re-opens the same crash. `lib/inspiration/__tests__/
 * ask-citations.test.ts` asserts this list against those interfaces' current
 * array fields so the drift is caught by the suite rather than by a user.
 */
const ARRAY_FIELDS_BY_KIND: Record<AskCitation["kind"], readonly string[]> = {
  video: [],
  creator: [],
  format: ["nicheNames", "exampleVideos"],
};

/**
 * Force every declared array field to an actual array. Missing (legacy rows) or
 * wrong-typed (hand-edited rows) values become `[]` — an empty citation renders
 * as "no examples", which is exactly what those rows mean; a crash is not.
 * Returns a copy so the caller's input object is never mutated.
 */
function normalizeArrayFields(citation: AskCitation): AskCitation {
  const fields = ARRAY_FIELDS_BY_KIND[citation.kind];
  if (fields.length === 0) return citation;
  const source = citation as unknown as Record<string, unknown>;
  let patch: Record<string, unknown> | null = null;
  for (const field of fields) {
    if (Array.isArray(source[field])) continue;
    patch ??= {};
    patch[field] = [];
  }
  return patch ? ({ ...citation, ...patch } as AskCitation) : citation;
}

function isPlausibleAskCitation(entry: unknown): entry is AskCitation {
  if (!entry || typeof entry !== "object") return false;
  const { kind, index } = entry as { kind?: unknown; index?: unknown };
  if (typeof index !== "number" || !Number.isFinite(index)) return false;
  return kind === "video" || kind === "creator" || kind === "format";
}
