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
 * An email-shaped display name (e.g. `alex@example.com`) must NOT become the
 * {Student} segment — it would leak the local-part into the profile label
 * (`Alexexamplecom-...`). Treat it as missing so the @handle fallback wins.
 */
function isEmailLike(raw: string | null | undefined): boolean {
  return typeof raw === "string" && raw.includes("@");
}

/**
 * `{Student}-{Brand}` — the deterministic Chrome profile name for a warmup
 * task. Pure: identical inputs always yield the identical name.
 */
export function deriveChromeProfileName(input: ChromeProfileNameInput): string {
  // An email-like name is dropped in favour of the @handle (Codex MEDIUM).
  const nameSegment = isEmailLike(input.creatorFirstName)
    ? undefined
    : input.creatorFirstName;
  const student = sanitizeSegment(
    nameSegment ?? input.handle,
    STUDENT_FALLBACK,
  );
  const brand = sanitizeSegment(input.brandName, BRAND_FALLBACK);
  return `${student}-${brand}`;
}
