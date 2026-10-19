/** Boosted platforms Ripple charges 0 credits for. Empty: every Boosted
 * platform costs 0.5 credits per target, Snapchat included (owner ruling
 * 2026-10-19, overruling SPEC D2). Swello itself bills Snapchat as free;
 * Ripple's 0.5 is margin. Kept as the one seam: server billing and every
 * client cost preview import it. */
export const FREE_BOOSTED_PLATFORMS: readonly string[] = [];

export function isFreeBoostedPlatform(platform: string): boolean {
  return FREE_BOOSTED_PLATFORMS.includes(platform.toUpperCase());
}

/** How many of these targets cost credits (every non-free platform). */
export function billableBoostedTargetCount(platforms: readonly string[]): number {
  return platforms.filter(platform => !isFreeBoostedPlatform(platform)).length;
}
