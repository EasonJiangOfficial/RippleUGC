/**
 * Shared helper to fetch SiteSettings.
 *
 * K-5 (codex findings 4 + 7): this is a PURE READ — `findUnique` + in-memory
 * defaults, NEVER a write-capable `upsert`. Seeding the singleton row lazily on
 * read made the funding-preview GET a writer (a write on a read-only route) AND
 * forced a SECOND pooled connection inside the funding-locked Connect transfer tx
 * (`createTransfer → assertEnabled → getSiteSettings`), which self-blocks at
 * `connection_limit=1` and amplifies pool exhaustion under concurrent workers. The
 * `default` row is now seeded by migration (…_seed_site_settings_default) and by
 * the admin settings/costs `upsert` on first write; a read never creates it.
 */
import { prisma } from "@/lib/prisma";
import { Prisma, type SiteSettings } from "@prisma/client";

let cached: SiteSettings | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000; // 30 seconds

/**
 * In-memory default used ONLY when the `default` row does not exist yet. Mirrors
 * the schema `@default(...)` for every column so a fresh DB (pre-seed) reads the
 * documented defaults — critically both payout kill switches default ON. Never
 * persisted; the migration/admin-write path owns the real row.
 */
function defaultSiteSettings(): SiteSettings {
  return {
    id: "default",
    prePostScrollMin: 5,
    postPostScrollMin: 5,
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 5,
    viewFreezeDays: 30,
    maintenanceMode: false,
    stripeConnectEnabled: true,
    wisePayoutsEnabled: true,
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 3,
    inspirationMaxScrapePerRun: 100,
    autoRefreshEnabled: true,
    autoRefreshHour: 6,
    refreshOrchestratorHour: null,
    costOverrides: {},
    brandSeatPriceUsd: new Prisma.Decimal(49),
    brandCalendlyUrl: null,
    opsAlertEmails: null,
    updatedAt: new Date(),
  };
}

/**
 * Returns the single SiteSettings row, or the in-memory defaults when it does not
 * exist yet. Result is cached in-memory for 30 s to avoid hitting the DB on every
 * request; `{ fresh: true }` bypasses the cache (money kill-switch freshness).
 * NEVER writes — see the module doc comment.
 */
export async function getSiteSettings(opts?: {
  fresh?: boolean;
}): Promise<SiteSettings> {
  if (!opts?.fresh && cached && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cached;
  }

  const row = await prisma.siteSettings.findUnique({
    where: { id: "default" },
  });
  const settings = row ?? defaultSiteSettings();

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
