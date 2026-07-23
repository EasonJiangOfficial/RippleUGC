/**
 * Required-platforms — brand-set subset of `Platform` (schema enum: INSTAGRAM
 * | TIKTOK | YOUTUBE | FACEBOOK) a campaign requires a creator to post to.
 * Empty (default) = no requirement, today's behavior unchanged.
 *
 * Pure, framework-free (mirrors lib/campaign-categories.ts / lib/platform-display.ts
 * conventions — no Prisma/Next imports) so it is trivially unit-testable and
 * safe to import from both server routes and client components.
 *
 * Enforcement is VISIBILITY-ONLY: this module never blocks anything — it only
 * computes "what's missing" so callers can render a warning/nudge/forced-on
 * destination checkbox. Whether an unposted-to-required-platform video should
 * affect PAY ELIGIBILITY is an explicit open owner question — see the PR
 * description; nothing here (or anywhere in this feature) touches payout
 * calculation.
 */

/** The four platforms a campaign may require, in canonical display order. */
export const REQUIRED_PLATFORM_OPTIONS = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
] as const;

export type RequiredPlatform = (typeof REQUIRED_PLATFORM_OPTIONS)[number];

/** Human-facing label. Facebook reads "Facebook Reels" per the owner's own
 *  wording — the enum value stays plain FACEBOOK. */
export const PLATFORM_LABELS: Record<RequiredPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook Reels",
};

/** Type guard — true only for an exact, case-sensitive match on the enum. */
export function isRequiredPlatform(value: unknown): value is RequiredPlatform {
  return (
    typeof value === "string" &&
    (REQUIRED_PLATFORM_OPTIONS as readonly string[]).includes(value)
  );
}

/**
 * Validates + dedupes a raw `requiredPlatforms` payload (e.g. a PATCH body
 * array). Returns `null` on ANY invalid entry (not an array, non-string
 * member, or unknown platform value) so the caller can 400 — this is the
 * schema-validation boundary the feature's mutation-check targets. Order of
 * first occurrence is preserved on success.
 */
export function parseRequiredPlatforms(
  raw: unknown,
): RequiredPlatform[] | null {
  if (!Array.isArray(raw)) return null;
  const out: RequiredPlatform[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRequiredPlatform(entry)) return null;
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/**
 * Required platforms the creator has NOT connected, in canonical
 * REQUIRED_PLATFORM_OPTIONS order (stable for rendering). `connectedPlatforms`
 * is matched case-insensitively against the canonical uppercase enum values
 * (ConnectedAccount.platform is already uppercase, but callers passing a
 * lowercased list — e.g. legacy chart code — still resolve correctly).
 * Unknown/garbage entries in `required` are ignored rather than throwing —
 * this stays a pure display helper, never a validator (use
 * {@link parseRequiredPlatforms} for that).
 */
export function missingRequiredPlatforms(
  required: readonly string[],
  connectedPlatforms: readonly string[],
): RequiredPlatform[] {
  const connected = new Set(connectedPlatforms.map((p) => p.toUpperCase()));
  const requiredSet = new Set(required.map((p) => p.toUpperCase()));
  return REQUIRED_PLATFORM_OPTIONS.filter(
    (p) => requiredSet.has(p) && !connected.has(p),
  );
}
