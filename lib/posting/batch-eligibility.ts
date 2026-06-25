import type { Platform } from "@prisma/client";

export interface BatchEligibilityTarget {
  provider: string;
  platform: Platform;
}

/**
 * Whether a ScheduledPost's targets can be published in ONE PFM
 * social_accounts[] call instead of N per-target calls.
 *
 * Eligible only when ALL of:
 *  - there are ≥2 targets (a single target gains nothing from batching),
 *  - EVERY target routes through POST_FOR_ME (the only provider with the
 *    batch endpoint), and
 *  - each platform appears AT MOST ONCE.
 *
 * The last rule is the critical safety guard: PFM's `platform_configurations`
 * is keyed per-PLATFORM, so two same-platform accounts with divergent per-target
 * options (e.g. different Instagram trial-reel settings, or different TikTok
 * privacy) cannot both be represented in a single batched call. Those posts
 * fall back to the proven per-target path rather than silently dropping a
 * target's settings.
 */
export function isBatchEligible(targets: BatchEligibilityTarget[]): boolean {
  if (targets.length < 2) return false;
  if (!targets.every((t) => t.provider === "POST_FOR_ME")) return false;

  const seen = new Set<Platform>();
  for (const t of targets) {
    if (seen.has(t.platform)) return false;
    seen.add(t.platform);
  }
  return true;
}
