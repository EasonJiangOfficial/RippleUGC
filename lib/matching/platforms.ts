/**
 * The platforms unified-video matching operates on.
 *
 * The Platform enum is wider than the matching feature: FACEBOOK exists for
 * account connect + posting (PR #278) but is deliberately NOT matchable —
 * UnifiedVideo groups stay Instagram / TikTok / YouTube ("max 3 posts, one
 * per platform"). Extending groups to 4 platforms is a documented follow-up,
 * not an accident a wider enum should be able to trigger.
 *
 * Every surface that ACCEPTS posts into a group must check this allowlist:
 *  - manual create/add-link routes (creator + brand) → explicit 400;
 *  - the cross-platform match trigger (lib/matching/trigger.ts).
 *
 * This module is a runtime-dependency-free leaf (the @prisma/client import
 * is type-only) so client components may import it too.
 */
import type { Platform } from "@prisma/client";

/** Platforms a UnifiedVideo group can contain — the matching allowlist. */
export const MATCHABLE_PLATFORMS = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
] as const satisfies readonly Platform[];

export type MatchablePlatform = (typeof MATCHABLE_PLATFORMS)[number];

/** Whether `platform` is one of the three matchable platforms. */
export function isMatchablePlatform(
  platform: Platform,
): platform is MatchablePlatform {
  return (MATCHABLE_PLATFORMS as readonly Platform[]).includes(platform);
}

/**
 * Standard 400 message for a manual-match request that includes a post on a
 * non-matchable platform (e.g. FACEBOOK). The UI only offers the three
 * matchable platforms, but the API is the contract — fail closed, loudly.
 */
export function unsupportedMatchPlatformMessage(platform: Platform): string {
  return `${platform} posts are not supported for matching — a unified video can only group Instagram, TikTok, and YouTube posts.`;
}
