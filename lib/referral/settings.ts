/**
 * Referral program settings — single-row admin config (id=default).
 */
import { prisma } from "@/lib/prisma";
import { REFERRAL_PROGRAM_ENABLED } from "@/lib/feature-flags";
import type { ReferralProgramSettings } from "@prisma/client";

let cached: ReferralProgramSettings | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000;

/**
 * Returns the single ReferralProgramSettings row, creating it with defaults
 * if missing. Cached in-memory for 30 s.
 */
export async function getReferralProgramSettings(): Promise<ReferralProgramSettings> {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cached;
  }

  const settings = await prisma.referralProgramSettings.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });

  cached = settings;
  cachedAt = Date.now();
  return settings;
}

/** Invalidate the in-memory cache (call after PATCH). */
export function invalidateReferralSettingsCache(): void {
  cached = null;
  cachedAt = 0;
}

/**
 * Program is active only when the env feature flag AND admin toggle are both on.
 */
export async function isReferralProgramActive(): Promise<boolean> {
  if (!REFERRAL_PROGRAM_ENABLED) return false;
  const settings = await getReferralProgramSettings();
  return settings.enabled;
}

/** Pure helper for unit tests — mirrors {@link isReferralProgramActive}. */
export function isReferralProgramActiveSync(
  settingsEnabled: boolean,
  flagEnabled: boolean = REFERRAL_PROGRAM_ENABLED,
): boolean {
  return flagEnabled && settingsEnabled;
}
