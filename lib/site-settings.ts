/**
 * Shared helper to fetch SiteSettings (upserts default row if missing).
 */
import { prisma } from "@/lib/prisma";
import type { SiteSettings } from "@prisma/client";

let cached: SiteSettings | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000; // 30 seconds

/**
 * Returns the single SiteSettings row, creating it with defaults if it
 * doesn't exist yet.  Result is cached in-memory for 30 s to avoid
 * hitting the DB on every request.
 */
export async function getSiteSettings(): Promise<SiteSettings> {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cached;
  }

  const settings = await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });

  cached = settings;
  cachedAt = Date.now();
  return settings;
}

/** Invalidate the in-memory cache (call after PATCH). */
export function invalidateSettingsCache() {
  cached = null;
  cachedAt = 0;
}
