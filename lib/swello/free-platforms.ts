/** Boosted platforms the posting partner posts for free (its capabilities list
 * them as `unmetered_platforms`), so Ripple charges 0 credits for them.
 * Pure on purpose: server billing and every client cost preview import it. */
export const FREE_BOOSTED_PLATFORMS = ["SNAPCHAT"] as const;

export function isFreeBoostedPlatform(platform: string): boolean {
  return (FREE_BOOSTED_PLATFORMS as readonly string[]).includes(platform.toUpperCase());
}

/** How many of these targets cost credits (every non-free platform). */
export function billableBoostedTargetCount(platforms: readonly string[]): number {
  return platforms.filter(platform => !isFreeBoostedPlatform(platform)).length;
}
