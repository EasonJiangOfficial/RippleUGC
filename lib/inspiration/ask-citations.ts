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
 * Deliberately light — checks `kind`/`index` only, not every field per
 * citation kind — so it doesn't become brittle against additive field
 * changes to AskVideoCitation/AskCreatorCitation/AskFormatCitation.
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
 */
export function sanitizeAskCitations(value: unknown): AskCitation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isPlausibleAskCitation);
}

function isPlausibleAskCitation(entry: unknown): entry is AskCitation {
  if (!entry || typeof entry !== "object") return false;
  const { kind, index } = entry as { kind?: unknown; index?: unknown };
  if (typeof index !== "number" || !Number.isFinite(index)) return false;
  return kind === "video" || kind === "creator" || kind === "format";
}
