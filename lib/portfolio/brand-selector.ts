/**
 * Pure helpers for the portfolio form's brand-library selector UI.
 *
 * Extracted out of `components/portfolio/FormSteps.tsx` so we can unit-test the
 * selection / matching / search / dedupe logic without rendering React. The
 * component renders the result of these helpers; all decisions live here.
 */
import type { PortfolioBrandRef } from "@/lib/portfolio/schema";

/** A brand from the public admin-library API (`GET /api/portfolio/brands`). */
export interface LibraryBrand {
  id: string;
  name: string;
  /** Public asset URL — may be `null` if storage is mis-configured. */
  logoUrl: string | null;
  /** Optional brand website — surfaced as a small hint in the picker. */
  websiteUrl?: string | null;
}

/**
 * Normalize a brand-name query so the picker matches regardless of casing or
 * stray whitespace. Strings only — never trust caller types in component code.
 */
export function normalizeBrandQuery(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * Filter and rank the library against a search query.
 *
 * Already-selected brand ids are removed so creators can't pick the same row
 * twice. Ranking puts `startsWith` matches above `includes` matches, which is
 * what users expect from a name-based picker.
 */
export function filterLibrary(
  library: LibraryBrand[],
  query: string,
  selectedIds: ReadonlyArray<string>,
): LibraryBrand[] {
  const q = normalizeBrandQuery(query);
  const selected = new Set(selectedIds);
  const available = library.filter((b) => !selected.has(b.id));
  if (!q) return available;

  const scored = available
    .map((b) => {
      const name = b.name.toLowerCase();
      if (name === q) return { brand: b, score: 0 };
      if (name.startsWith(q)) return { brand: b, score: 1 };
      if (name.includes(q)) return { brand: b, score: 2 };
      return null;
    })
    .filter((x): x is { brand: LibraryBrand; score: number } => x !== null);

  scored.sort((a, b) => a.score - b.score);
  return scored.map((x) => x.brand);
}

/**
 * Look up a library entry that matches the typed brand name exactly
 * (case-insensitive). The form auto-attaches the matching `brandId` so the
 * worker uses the admin library's vetted logo instead of treating the entry as
 * a fresh USER_SUBMITTED upload.
 */
export function findLibraryMatch(
  library: LibraryBrand[],
  name: string,
): LibraryBrand | null {
  const q = normalizeBrandQuery(name);
  if (!q) return null;
  return library.find((b) => b.name.toLowerCase() === q) ?? null;
}

/**
 * Build a draft `PortfolioBrandRef` entry from a chosen library brand. The
 * entry is "locked" — the creator can't edit the name or upload a logo,
 * because we already have a vetted one. Use `convertEntryToCustom` to swap.
 */
export function libraryBrandToEntry(brand: LibraryBrand): PortfolioBrandRef {
  return {
    brandId: brand.id,
    name: brand.name,
    websiteUrl: brand.websiteUrl ?? undefined,
  };
}

/**
 * Convert an existing draft entry into a "custom" one (no `brandId`,
 * no `customLogo`). Used when a creator clicks "unlink" on a library-matched
 * pill so they can re-type a different brand name.
 */
export function convertEntryToCustom(
  entry: PortfolioBrandRef,
): PortfolioBrandRef {
  return {
    name: entry.name,
    websiteUrl: entry.websiteUrl,
  };
}

/**
 * Attach an existing draft entry to a library brand. Drops any stale
 * `customLogo` upload because the admin library has the authoritative logo —
 * leaving a customLogo in the brief would waste an S3 object and could
 * accidentally trigger the auto-ingest pipeline.
 */
export function attachEntryToLibrary(
  entry: PortfolioBrandRef,
  brand: LibraryBrand,
): PortfolioBrandRef {
  return {
    brandId: brand.id,
    name: brand.name,
    websiteUrl: brand.websiteUrl ?? entry.websiteUrl,
  };
}

/**
 * True when a typed name collides with a brand already in the draft list
 * (ignoring case + surrounding whitespace). The picker uses this to surface
 * a "Already added" notice instead of silently creating a duplicate.
 */
export function isDuplicateName(
  brands: ReadonlyArray<PortfolioBrandRef>,
  name: string,
  ignoreIndex?: number,
): boolean {
  const q = normalizeBrandQuery(name);
  if (!q) return false;
  return brands.some(
    (b, i) =>
      i !== ignoreIndex && normalizeBrandQuery(b.name) === q,
  );
}

/**
 * Decide whether a draft entry counts as "library-matched" (uses an admin row)
 * vs "custom" (creator-uploaded logo). Used to switch between the two render
 * branches in the picker.
 */
export function isLibraryMatched(entry: PortfolioBrandRef): boolean {
  return typeof entry.brandId === "string" && entry.brandId.length > 0;
}
