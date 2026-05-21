/**
 * Portfolio Maker admin config — single-row `PortfolioSettings` accessor.
 *
 * Mirrors `lib/site-settings.ts`: upserts the default row on first read and
 * caches it in-memory for 30 s. The Portfolio Builder admin dashboard owns
 * this config surface (price, trial length, generation on/off, API fallback,
 * per-run caps).
 */
import { prisma } from "@/lib/prisma";
import type { PortfolioSettings } from "@prisma/client";

let cached: PortfolioSettings | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000;

/**
 * Returns the single `PortfolioSettings` row, creating it with defaults if it
 * does not exist. Cached in-memory for 30 s.
 */
export async function getPortfolioSettings(): Promise<PortfolioSettings> {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cached;
  }
  const settings = await prisma.portfolioSettings.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });
  cached = settings;
  cachedAt = Date.now();
  return settings;
}

/** Invalidate the in-memory cache — call after a PATCH. */
export function invalidatePortfolioSettingsCache(): void {
  cached = null;
  cachedAt = 0;
}
