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
export async function getSiteSettings(opts?: {
  fresh?: boolean;
}): Promise<SiteSettings> {
  if (!opts?.fresh && cached && Date.now() - cachedAt < CACHE_TTL_MS) {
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

/**
 * Returns the master Stripe Connect payouts switch (`SiteSettings.stripeConnectEnabled`,
 * default ON). Replaces the legacy `STRIPE_CONNECT_ENABLED` env flag.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: the worker runs in a SEPARATE process with its OWN
 * 30 s cache, and `invalidateSettingsCache()` only clears the web process that
 * handled the admin PATCH. For MONEY-MOVEMENT seams (the worker payout tick, the
 * Connect payouts worker's `enabled()` gate, and the cycle-close routing
 * decision) pass `{ fresh: true }` so toggling OFF halts payouts within one tick
 * instead of up to 30 s later. Non-money read seams (funding-source 404 probes,
 * roster chip, webhook dispatch) may use the cached read.
 */
export async function getStripeConnectEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.stripeConnectEnabled;
}

/**
 * Returns the master Wise batch-payout switch (`SiteSettings.wisePayoutsEnabled`,
 * default ON). INDEPENDENT of `stripeConnectEnabled` — Wise pays creators from the
 * brand's OWN Wise balance, a separate rail, so the two kill switches never gate
 * each other.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: same worker/web split-cache caveat as
 * `getStripeConnectEnabled` — the cycle-close routing decision is a MONEY seam, so
 * it passes `{ fresh: true }` to halt the Wise lane within one close instead of up
 * to 30 s later.
 */
export async function getWisePayoutsEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.wisePayoutsEnabled;
}

/** Invalidate the in-memory cache (call after PATCH). */
export function invalidateSettingsCache() {
  cached = null;
  cachedAt = 0;
}
