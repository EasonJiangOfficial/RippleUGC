/**
 * lib/va/profile-name.ts — derive the VA's Chrome profile name for a warmup
 * task, `{Student}-{Brand}` (ultra-workflow-v2.md §2.1).
 *
 * The profile name is DERIVED, never stored: the VA runs one Chrome profile per
 * student+brand (IG + TikTok in two tabs), named deterministically so the
 * runsheet + calendar can name the EXACT profile to open. Pure + unit-testable;
 * shared by the runsheet read (lib/va/runsheet.ts) and the agenda/calendar.
 *
 *   Student = first whitespace token of `creator.name` (User has no firstName —
 *             only `name String?`), or the `handle` fallback.
 *   Brand   = `campaign.brand.brandName ?? campaign.name`.
 *
 * Each segment is sanitized to a single alphanumeric token (non-alphanumerics
 * stripped) and capitalized, so `Jake` + `NutriCo` → `Jake-NutriCo`. Internal
 * capitalization inside a token is preserved (NutriCo, GlowSkin). Empty/blank
 * segments fall back to `Student` / `Brand` so a name is ALWAYS renderable.
 */

export interface ChromeProfileNameInput {
  /** The creator's display name; the first token becomes {Student}. */
  readonly creatorFirstName?: string | null;
  /** Fallback identity when the creator has no name (e.g. an @handle). */
  readonly handle?: string | null;
  /** The brand name ({Brand}); falls back to the campaign name upstream. */
  readonly brandName?: string | null;
}

/** Default segment values when an input is missing/blank (never render ""). */
const STUDENT_FALLBACK = "Student";
const BRAND_FALLBACK = "Brand";

/**
 * Reduce a raw string to a single alphanumeric token: take the first
 * whitespace-delimited token, strip every non-alphanumeric character, and
 * capitalize the first character. Returns `fallback` when nothing survives.
 */
function sanitizeSegment(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const firstToken = raw.trim().split(/\s+/)[0] ?? "";
  const alnum = firstToken.replace(/[^a-zA-Z0-9]/g, "");
  if (alnum.length === 0) return fallback;
  return alnum.charAt(0).toUpperCase() + alnum.slice(1);
}

/**
 * Return the name only if it's a usable {Student} segment. Treated as MISSING
 * (so the @handle fallback wins) when the name is:
 *   - blank/whitespace, or
 *   - email-shaped (`alex@example.com`, which would leak the local-part as
 *     `Alexexamplecom-...`), or
 *   - non-Latin / punctuation-only such that it does NOT SURVIVE segment
 *     sanitization (e.g. `王伟`, `محمد`, `!!!`) — those strip to an empty
 *     token and would otherwise silently collapse to the shared `Student`
 *     fallback, colliding two distinct creators onto one profile label and
 *     discarding a perfectly-usable ASCII @handle (Codex MEDIUM + refuter 1.2).
 */
function usableName(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.includes("@")) return undefined;
  // Mirror sanitizeSegment's reduction: a name that yields no ASCII
  // alphanumerics after taking the first token + stripping non-[a-zA-Z0-9]
  // is unusable — fall through to the @handle rather than to `Student`.
  const firstToken = trimmed.split(/\s+/)[0] ?? "";
  if (firstToken.replace(/[^a-zA-Z0-9]/g, "").length === 0) return undefined;
  return raw;
}

/**
 * `{Student}-{Brand}` — the deterministic Chrome profile name for a warmup
 * task. Pure: identical inputs always yield the identical name.
 */
export function deriveChromeProfileName(input: ChromeProfileNameInput): string {
  const student = sanitizeSegment(
    usableName(input.creatorFirstName) ?? input.handle,
    STUDENT_FALLBACK,
  );
  const brand = sanitizeSegment(input.brandName, BRAND_FALLBACK);
  return `${student}-${brand}`;
}
