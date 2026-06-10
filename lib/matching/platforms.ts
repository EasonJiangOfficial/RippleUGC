/**
 * The platforms unified-video matching operates on.
 *
 * As of the Facebook-matching extension, all four content platforms are
 * matchable: UnifiedVideo groups span Instagram / TikTok / YouTube / Facebook
 * ("max 4 posts, one per platform"). FACEBOOK was previously connect/post
 * only (PR #278) and deliberately rejected here; that documented follow-up
 * has now landed.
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
  "FACEBOOK",
] as const satisfies readonly Platform[];

export type MatchablePlatform = (typeof MATCHABLE_PLATFORMS)[number];

/** Whether `platform` is one of the four matchable platforms. */
export function isMatchablePlatform(
  platform: Platform,
): platform is MatchablePlatform {
  return (MATCHABLE_PLATFORMS as readonly Platform[]).includes(platform);
}

/**
 * Standard 400 message for a manual-match request that includes a post on a
 * non-matchable platform (a future Platform enum value outside the four
 * matchable ones). The UI only offers the matchable platforms, but the API
 * is the contract — fail closed, loudly.
 */
export function unsupportedMatchPlatformMessage(platform: Platform): string {
  return `${platform} posts are not supported for matching — a unified video can only group Instagram, TikTok, YouTube, and Facebook posts.`;
}
