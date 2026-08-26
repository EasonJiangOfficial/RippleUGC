/**
 * Tests for lib/site-settings — the DB-backed Stripe Connect toggle read helper
 * that replaced the STRIPE_CONNECT_ENABLED env flag.
 *
 * Focus: default ON, the 30 s in-memory cache, and — critically for the money
 * kill-switch — that `{ fresh: true }` BYPASSES the cache so the worker halts
 * payouts within one tick instead of up to 30 s later (#6).
 *
 * K-5 (codex findings 4 + 7): the read path is now a PURE READ — `findUnique` +
 * in-memory defaults, NEVER a write-capable `upsert`. These tests PROVE no write
 * statement is issued on the read/preview path (the funding-preview GET and the
 * funding-locked transfer tx both reach getSiteSettings).
 *
 * L-2 (Lens-3 LOW#2): a genuinely MISSING row yields the NON-money schema defaults
 * but fails the payout money seams CLOSED (stripeConnectEnabled + wiseAutoBatchEnabled
 * + wiseAllSendsEnabled → false, launch allowlist → empty) — a missing settings row
 * must never enable money movement. When the row EXISTS its real values win (the
 * fail-closed path is never consulted).
 *
 * Wise-launch (spec 3.1): the legacy `wisePayoutsEnabled` Prisma field is renamed to
 * `wiseAutoBatchEnabled` (kept as the same DB column via @map) and defaults OFF; two
 * new switches (`wiseAllSendsEnabled` emergency stop, `payoutLaunchAllowlist`) are
 * exercised here. `getWisePayoutsEnabled` survives as a deprecated delegating alias.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique, upsert, create, update } },
}));

import {
  getSiteSettings,
  getStripeConnectEnabled,
  getWiseAutoBatchEnabled,
  getWiseAllSendsEnabled,
  getPayoutLaunchAllowlist,
  getWisePayoutsEnabled,
  invalidateSettingsCache,
  isTransientSiteSettingsReadError,
  SITE_SETTINGS_ID,
  SITE_SETTINGS_UNIQUE_WHERE,
} from "@/lib/site-settings";

function row(
  overrides: Partial<{
    stripeConnectEnabled: boolean;
    wiseAutoBatchEnabled: boolean;
    wiseAllSendsEnabled: boolean;
    payoutLaunchAllowlist: string[];
  }> = {},
) {
  return {
    id: "default",
    stripeConnectEnabled: true,
    // Post Wise-launch the seeded DB row is fail-closed; the mock reflects that
    // baseline and individual tests toggle it explicitly.
    wiseAutoBatchEnabled: false,
    wiseAllSendsEnabled: false,
    payoutLaunchAllowlist: [] as string[],
    ...overrides,
  };
}

beforeEach(() => {
  invalidateSettingsCache();
  findUnique.mockReset();
  upsert.mockReset();
  create.mockReset();
  update.mockReset();
});

describe("getStripeConnectEnabled — default + read", () => {
  it("returns the row's value (a fresh SiteSettings row defaults ON)", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
  });

  it("returns false when the stored toggle is OFF", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});

describe("K-5: PURE READ — never a write-capable upsert/create", () => {
  it("uses findUnique and NEVER upserts/creates when the row exists", async () => {
    findUnique.mockResolvedValue(row());
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(SITE_SETTINGS_UNIQUE_WHERE).toEqual({ id: SITE_SETTINGS_ID });
    expect(SITE_SETTINGS_ID).toBe("default");
    expect(findUnique).toHaveBeenCalledWith({
      where: SITE_SETTINGS_UNIQUE_WHERE,
    });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "default" } });
    // The read/preview path AND the funding-locked transfer path both reach here;
    // a write would make the GET a writer + take a second pooled connection under lock.
    expect(upsert).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("a MISSING row (findUnique → null) falls back to defaults WITHOUT creating it, but the payout money seams fail CLOSED", async () => {
    findUnique.mockResolvedValue(null);
    const settings = await getSiteSettings();
    // L-2: a genuinely absent settings row must NEVER enable money movement —
    // every payout kill switch fails CLOSED (false) and the launch allowlist is empty.
    expect(settings.stripeConnectEnabled).toBe(false);
    expect(settings.wiseAutoBatchEnabled).toBe(false);
    expect(settings.wiseAllSendsEnabled).toBe(false);
    expect(settings.payoutLaunchAllowlist).toEqual([]);
    // The NON-money fields keep their schema default surface for every other caller.
    expect(settings.maxFreeRefreshes).toBe(1);
    // Pay stack 3: DEFAULT_VIEW_FREEZE_DAYS was bumped 30 → 14.
    expect(settings.viewFreezeDays).toBe(14);
    expect(String(settings.brandSeatPriceUsd)).toBe("49");
    expect(settings.maintenanceMode).toBe(false);
    // Pay stack 3: a missing row's cycle-payout-maturity fields fall back to
    // the platform default (tracking window ends at cycle close; 14-day
    // maturity window is only consulted when a campaign opts in).
    expect(settings.cyclePayoutMode).toBe("CYCLE_ONLY");
    expect(settings.maturityWindowDays).toBe(14);
    // CRITICAL: the absent row was NOT lazily written.
    expect(upsert).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("all Wise switches fail CLOSED from a missing row (L-2: a missing settings row can never enable a payout money seam)", async () => {
    findUnique.mockResolvedValue(null);
    await expect(getStripeConnectEnabled({ fresh: true })).resolves.toBe(false);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(null);
    await expect(getWiseAutoBatchEnabled({ fresh: true })).resolves.toBe(false);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(null);
    await expect(getWiseAllSendsEnabled({ fresh: true })).resolves.toBe(false);
    // The deprecated alias delegates to getWiseAutoBatchEnabled — same fail-closed value.
    invalidateSettingsCache();
    findUnique.mockResolvedValue(null);
    await expect(getWisePayoutsEnabled({ fresh: true })).resolves.toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a PRESENT row's payout toggles are UNCHANGED — an existing row that is ON stays ON (L-2 only touches the absent case)", async () => {
    // A seeded row with the Wise batch switch flipped ON by an admin → the fail-closed
    // fallback is NEVER consulted; the row's real values win.
    findUnique.mockResolvedValue(
      row({ stripeConnectEnabled: true, wiseAutoBatchEnabled: true }),
    );
    const settings = await getSiteSettings({ fresh: true });
    expect(settings.stripeConnectEnabled).toBe(true);
    expect(settings.wiseAutoBatchEnabled).toBe(true);
  });
});

describe("Wise-launch switches — getWiseAutoBatchEnabled + alias, emergency stop, allowlist", () => {
  it("getWiseAutoBatchEnabled reads the renamed switch (default OFF), and its ON value passes through", async () => {
    findUnique.mockResolvedValue(row({ wiseAutoBatchEnabled: false }));
    await expect(getWiseAutoBatchEnabled()).resolves.toBe(false);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(row({ wiseAutoBatchEnabled: true }));
    await expect(getWiseAutoBatchEnabled()).resolves.toBe(true);
  });

  it("getWisePayoutsEnabled is a deprecated alias that returns the SAME value as getWiseAutoBatchEnabled", async () => {
    findUnique.mockResolvedValue(row({ wiseAutoBatchEnabled: true }));
    await expect(getWisePayoutsEnabled()).resolves.toBe(true);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(row({ wiseAutoBatchEnabled: false }));
    await expect(getWisePayoutsEnabled()).resolves.toBe(false);
  });

  it("getWiseAllSendsEnabled reads the emergency-stop switch independently of the batch switch", async () => {
    // Batch lane ON but the global emergency stop OFF — the two are independent.
    findUnique.mockResolvedValue(
      row({ wiseAutoBatchEnabled: true, wiseAllSendsEnabled: false }),
    );
    await expect(getWiseAllSendsEnabled()).resolves.toBe(false);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(row({ wiseAllSendsEnabled: true }));
    await expect(getWiseAllSendsEnabled()).resolves.toBe(true);
  });

  it("getPayoutLaunchAllowlist returns the stored allowlist (empty by default)", async () => {
    findUnique.mockResolvedValue(row());
    await expect(getPayoutLaunchAllowlist()).resolves.toEqual([]);
    invalidateSettingsCache();
    findUnique.mockResolvedValue(row({ payoutLaunchAllowlist: ["brand_1", "brand_2"] }));
    await expect(getPayoutLaunchAllowlist()).resolves.toEqual(["brand_1", "brand_2"]);
  });

  it("a FRESH read of the emergency stop bypasses the stale cache (kill-switch freshness)", async () => {
    findUnique.mockResolvedValue(row({ wiseAllSendsEnabled: false }));
    await expect(getWiseAllSendsEnabled()).resolves.toBe(false); // caches OFF
    // Admin flips the emergency stop ON in another process.
    findUnique.mockResolvedValue(row({ wiseAllSendsEnabled: true }));
    // Cached read still sees the stale OFF; fresh read sees the new ON immediately.
    await expect(getWiseAllSendsEnabled()).resolves.toBe(false);
    await expect(getWiseAllSendsEnabled({ fresh: true })).resolves.toBe(true);
  });
});

describe("caching + #6 kill-switch freshness", () => {
  it("caches the cached read (one DB hit) but a FRESH read bypasses the stale cache", async () => {
    // First read populates the 30 s cache with the current DB value (ON).
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Admin flips the DB toggle OFF in another process.
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));

    // The CACHED read still returns the stale ON value (no new DB hit) — this is
    // exactly why non-money read seams may lag up to 30 s.
    await expect(getStripeConnectEnabled()).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // The FRESH read hits the DB again and sees the new OFF value immediately —
    // the money seams (worker tick, connect worker, cycle-close) use this so an
    // OFF-toggle halts payouts within one tick, not 30 s later.
    await expect(getStripeConnectEnabled({ fresh: true })).resolves.toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("invalidateSettingsCache forces the next cached read back to the DB", async () => {
    findUnique.mockResolvedValue(row());
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Without invalidation the cache would serve the second read.
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(1);

    invalidateSettingsCache();
    await getSiteSettings();
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("a fresh read refreshes the cache so later cached reads see the new value", async () => {
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: true }));
    await getStripeConnectEnabled(); // cache ON
    findUnique.mockResolvedValue(row({ stripeConnectEnabled: false }));
    await getStripeConnectEnabled({ fresh: true }); // fresh OFF, refreshes cache
    // A subsequent CACHED read now returns the refreshed OFF value.
    await expect(getStripeConnectEnabled()).resolves.toBe(false);
  });
});

const PRODUCTION_CHECKOUT_TIMEOUT = Object.assign(
  new Error(
    "\nInvalid `prisma.siteSettings.findUnique()` invocation in\n" +
      "/app/lib/site-settings.ts:128:41\n\n" +
      "  125   return cached;\n" +
      "→ 128 const row = await prisma.siteSettings.findUnique(\n" +
      "Error in connector: Error querying the database: FATAL: (ECHECKOUTTIMEOUT) " +
      "unable to check out connection from the pool after 15000ms in Transaction mode",
  ),
  { name: "PrismaClientKnownRequestError" },
);

describe("getSiteSettings — findUnique where shape + transient pooler retry", () => {
  it("classifies the production Auto View Refresh banner as transient", () => {
    expect(isTransientSiteSettingsReadError(PRODUCTION_CHECKOUT_TIMEOUT)).toBe(
      true,
    );
    expect(
      isTransientSiteSettingsReadError(
        Object.assign(new Error("column does not exist"), { code: "P2022" }),
      ),
    ).toBe(false);
  });

  it("retries a transient ECHECKOUTTIMEOUT and returns the LIVE row (never fail-closed defaults)", async () => {
    findUnique
      .mockRejectedValueOnce(PRODUCTION_CHECKOUT_TIMEOUT)
      .mockRejectedValueOnce(PRODUCTION_CHECKOUT_TIMEOUT)
      .mockResolvedValueOnce(row({ stripeConnectEnabled: true }));

    const settings = await getSiteSettings({ retries: 3, retryDelayMs: 0 });

    expect(findUnique).toHaveBeenCalledTimes(3);
    for (const call of findUnique.mock.calls) {
      expect(call[0]).toEqual({ where: { id: "default" } });
      expect(call[0]).toEqual({ where: SITE_SETTINGS_UNIQUE_WHERE });
    }
    // Fail-closed defaults would flip Connect OFF. The job must load the row.
    expect(settings.stripeConnectEnabled).toBe(true);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("throws after retries are exhausted — does not swallow into absent-row defaults", async () => {
    findUnique.mockRejectedValue(PRODUCTION_CHECKOUT_TIMEOUT);
    await expect(
      getSiteSettings({ retries: 2, retryDelayMs: 0 }),
    ).rejects.toThrow(/ECHECKOUTTIMEOUT/);
    expect(findUnique).toHaveBeenCalledTimes(3);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("does not retry a non-transient Prisma error (request paths fail fast by default)", async () => {
    const missingColumn = Object.assign(
      new Error("The column `SiteSettings.nope` does not exist"),
      { code: "P2022" },
    );
    findUnique.mockRejectedValue(missingColumn);
    await expect(getSiteSettings()).rejects.toThrow(/does not exist/);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
