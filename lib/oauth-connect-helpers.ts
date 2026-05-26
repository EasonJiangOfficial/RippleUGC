/**
 * Pure helpers for the campaign-page Connect-account flow.
 *
 * These are extracted so the OAuth-completion UI logic stays unit-testable
 * without pulling in Next.js, React, or the BullMQ worker layer.
 *
 * Two responsibilities:
 *
 *   1. `resolvePlatformLabel` — map a raw platform string (whatever shows up
 *      in the postMessage / localStorage / focus-fallback signal) to a
 *      human-readable label for the success toast. Case-insensitive, trims
 *      whitespace, falls back to a generic "Account" label instead of
 *      mis-labelling an unknown platform as "TikTok" (prior bug: a ternary
 *      defaulted to "TikTok" for ANY non-matching string).
 *
 *   2. `isPfmManaged` — tells the post-connect polling loop whether to run
 *      the Post-For-Me-specific reconcile + scrape + cross-platform-match
 *      phases. YouTube saves the account directly via Prisma in its OAuth
 *      callback, so all those PFM phases are no-ops (the
 *      sync-from-pfm endpoint can't pull YouTube, and the matching pass
 *      runs only for IG/TikTok cross-grouping). Running them anyway used
 *      to leave the spinner stuck for ~110 seconds.
 */

/** Canonical lowercase keys for every platform the Connect button supports. */
export const PFM_MANAGED_PLATFORMS = ["instagram", "tiktok"] as const;
export const NON_PFM_PLATFORMS = ["youtube"] as const;
export const SUPPORTED_PLATFORMS = [
  ...PFM_MANAGED_PLATFORMS,
  ...NON_PFM_PLATFORMS,
] as const;

export type SupportedPlatform = (typeof SUPPORTED_PLATFORMS)[number];

/**
 * Map from canonical lowercase platform key → user-facing display label.
 * Kept as a plain object so it's trivially extendable when we add a new
 * platform (e.g., "linkedin" → "LinkedIn").
 */
export const PLATFORM_LABELS: Readonly<Record<SupportedPlatform, string>> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
};

/** Generic label used when the incoming platform string is unrecognised. */
export const GENERIC_PLATFORM_LABEL = "Account";

/**
 * Normalise a raw platform string to a lowercase canonical key.
 *
 * Tolerates whitespace, mixed case, `null`, and `undefined`. Returns `null`
 * if the value can't be mapped to a supported platform — callers must
 * handle the unknown case explicitly (rather than silently misrouting it).
 */
export function normalisePlatform(
  platformRaw: string | null | undefined,
): SupportedPlatform | null {
  if (typeof platformRaw !== "string") return null;
  const key = platformRaw.toLowerCase().trim();
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(key)
    ? (key as SupportedPlatform)
    : null;
}

/**
 * Resolve the toast label for an OAuth completion event.
 *
 * Returns the canonical display label when the platform is known, or the
 * generic fallback ("Account") otherwise. Never throws.
 *
 * Bug history: this used to be an inline ternary that defaulted to "TikTok"
 * for any non-matching string, so a YouTube success showed a "TikTok
 * connected" toast. The fallback now goes through a single map plus a
 * defensive normalisation step.
 */
export function resolvePlatformLabel(
  platformRaw: string | null | undefined,
): string {
  const key = normalisePlatform(platformRaw);
  return key ? PLATFORM_LABELS[key] : GENERIC_PLATFORM_LABEL;
}

/**
 * Does this platform's Connect flow go through Post For Me?
 *
 * PFM-managed platforms (Instagram, TikTok) require the post-connect loop
 * to: (a) call `/api/accounts/sync-from-pfm` to reconcile the account,
 * (b) poll the videos endpoint while the feed scrape runs, and (c) poll
 * again while cross-platform matching settles.
 *
 * Non-PFM platforms (YouTube) save the account directly via Prisma in
 * their OAuth callback and use a different scrape worker — the PFM phases
 * are skipped entirely for them.
 *
 * Accepts UPPERCASE or lowercase. Unknown / null / undefined → false.
 */
export function isPfmManaged(
  platformRaw: string | null | undefined,
): boolean {
  const key = normalisePlatform(platformRaw);
  return key !== null && (PFM_MANAGED_PLATFORMS as readonly string[]).includes(key);
}
