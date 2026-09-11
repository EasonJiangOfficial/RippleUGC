/**
 * ⛳ A KILL SWITCH THAT FAILS OPEN IS NOT A KILL SWITCH.
 *
 * Owner 2026-09-11: *"have a kill switch on admin dashboard not set as an env"*.
 * Moving the Swello gate out of `process.env` and into
 * `SiteSettings.swelloEnabled` bought an operator a brake they can pull without
 * a deploy, and bought a new failure mode with it: the gate is a database read
 * now, and a database read can fail. `process.env.X === "true"` could not.
 *
 * Three states must all mean OFF, and every one of them is exercised here
 * against the REAL `getSwelloEnabled` and the REAL `lib/swello/config.ts` — the
 * sibling Swello tests mock the reader, so they can only prove their own mocks:
 *
 *   1. the column says false (an operator pulled the brake);
 *   2. the singleton row is ABSENT (a fresh database, or a deploy that landed
 *      before its migration) — `absentRowFailClosedSettings`;
 *   3. the read THROWS (a Supavisor brownout, a pool timeout, or the column
 *      itself not existing yet because the migration has not run).
 *
 * State 3 is the one with teeth. `getSiteSettings` deliberately RETHROWS a
 * transient read failure rather than serving fail-closed defaults — right for
 * payouts, where "we could not read the settings" must not be laundered into a
 * routing decision. Propagated here it would not read as OFF at all: it would
 * surface as an exception on a publish path whose callers are documented never
 * to fall back to a second rail, and a post would be left stamped for a rail
 * that cannot deliver — commit e56dd3e84's bug, which lost creators' posts AND
 * left them unbilled. So this one getter swallows it and answers OFF.
 *
 * And the fourth thing, which is the point of the whole exclusion: the SAME
 * thrown read that refuses dispatch must leave SHADOW mode permitted. Live and
 * shadow stay mutually exclusive in the failure state too, and
 * `scripts/check-swello-readiness.ts` keeps its "runs anywhere" promise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { siteSettings: { findUnique: db.findUnique } } }));
import { getSwelloEnabled, invalidateSettingsCache } from "@/lib/site-settings";
import {
  swelloScheduleDispatchConfig,
  swelloShadowDispatchConfig,
  swelloSweepConfig,
  swelloSweepEnabled,
} from "../config";
import { swelloTransportSelectionEnabled } from "../transport-selection";

/** A pooler/connector failure, spelled the way `isTransientSiteSettingsReadError`
 * recognises it — i.e. the case `getSiteSettings` is MOST determined to rethrow. */
const brownout = () => Object.assign(new Error("Timed out fetching a new connection from the pool"), { code: "P2024" });
/** The other real shape: the migration has not applied, so the column is absent. */
const missingColumn = () => Object.assign(new Error('The column `SiteSettings.swelloEnabled` does not exist'), { code: "P2022" });

/**
 * ⛳ EVERY LEGACY ENV FLAG IS STUBBED **ON** THROUGHOUT THIS FILE.
 *
 * They no longer exist, and that is the point: if any of these five strings
 * were still a gate anywhere, every case below would find Swello ENABLED and
 * fail on a network call or a forbidden query. Stubbing them on is what makes
 * these tests fail against the pre-migration code instead of passing against it
 * for the uninteresting reason that nothing set them.
 */
const LEGACY_SWELLO_FLAGS = [
  "SWELLO_SCHEDULE_DISPATCH_ENABLED",
  "SWELLO_ACCOUNT_SYNC_ENABLED",
  "SWELLO_RECEIPT_RECONCILIATION_ENABLED",
  "SWELLO_STATUS_SYNC_ENABLED",
  "SWELLO_METRICS_SYNC_ENABLED",
] as const;

const row = (over: Record<string, unknown> = {}) => ({ id: "default", swelloEnabled: true, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  invalidateSettingsCache();
  // A credential IS configured throughout, so nothing below can pass merely
  // because the key was missing. The switch is the only thing under test.
  vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
  for (const legacy of LEGACY_SWELLO_FLAGS) vi.stubEnv(legacy, "true");
});

describe("the switch is the only thing that turns Swello on", () => {
  it("ON means on, at every seam", async () => {
    db.findUnique.mockResolvedValue(row());
    expect(await getSwelloEnabled()).toBe(true);
    expect(await swelloScheduleDispatchConfig()).toEqual({ apiKey: "sw_test_synthetic" });
    expect(await swelloSweepConfig()).toEqual({ apiKey: "sw_test_synthetic" });
    expect(await swelloSweepEnabled()).toBe(true);
    expect(await swelloTransportSelectionEnabled()).toBe(true);
    // …and shadow mode is refused, because this box is live.
    expect(await swelloShadowDispatchConfig()).toBeNull();
  });

  it("a stored false closes every seam", async () => {
    db.findUnique.mockResolvedValue(row({ swelloEnabled: false }));
    expect(await getSwelloEnabled()).toBe(false);
    expect(await swelloScheduleDispatchConfig()).toBeNull();
    expect(await swelloSweepConfig()).toBeNull();
    expect(await swelloSweepEnabled()).toBe(false);
    expect(await swelloTransportSelectionEnabled()).toBe(false);
    expect(await swelloShadowDispatchConfig()).not.toBeNull();
  });

  it("an ABSENT settings row is OFF, not on", async () => {
    db.findUnique.mockResolvedValue(null);
    expect(await getSwelloEnabled()).toBe(false);
    expect(await swelloScheduleDispatchConfig()).toBeNull();
    expect(await swelloTransportSelectionEnabled()).toBe(false);
  });

  it("a row that predates the column — undefined, not false — is OFF", async () => {
    // `=== true`, not truthy, and not `!== false`: "the column is not there yet"
    // is never permission to start a partner integration.
    db.findUnique.mockResolvedValue({ id: "default" });
    expect(await getSwelloEnabled()).toBe(false);
    expect(await swelloScheduleDispatchConfig()).toBeNull();
  });
});

describe("a settings read that THROWS is OFF", () => {
  it.each([
    ["a pooler brownout", brownout],
    ["the migration not yet applied", missingColumn],
  ])("%s closes dispatch, the sweeps and transport selection", async (_label, error) => {
    db.findUnique.mockRejectedValue(error());
    expect(await getSwelloEnabled()).toBe(false);
    expect(await swelloScheduleDispatchConfig()).toBeNull();
    expect(await swelloSweepConfig()).toBeNull();
    expect(await swelloSweepEnabled()).toBe(false);
    expect(await swelloTransportSelectionEnabled()).toBe(false);
  });

  it("does not leak the database failure onto the publish path", async () => {
    db.findUnique.mockRejectedValue(brownout());
    // Not `rejects`: an exception here is not "Swello is off", it is an
    // unhandled rejection inside `submitReadySwelloPost` and the enqueue
    // transaction that calls it.
    await expect(swelloScheduleDispatchConfig()).resolves.toBeNull();
    await expect(swelloTransportSelectionEnabled()).resolves.toBe(false);
  });

  it("leaves SHADOW mode permitted, so live and shadow stay exclusive even here", async () => {
    db.findUnique.mockRejectedValue(brownout());
    expect(await swelloShadowDispatchConfig()).not.toBeNull();
  });

  it("the dispatch read is FRESH — a cached answer cannot outlive an operator's flip", async () => {
    // ⚠️ THIS TEST USED TO PROVE NOTHING, and it is worth saying why so it is
    // not rewritten back. It rejected the read with `brownout()` and then
    // asserted the call count grew. A REJECTED read never populates the 30 s
    // cache, so the count grows whether or not `{ fresh: true }` is passed —
    // the assertion passed identically against a fully cached implementation.
    // Caught by adversarial verification, 2026-09-11.
    //
    // A SUCCEEDING read is the whole point: only then does a cache exist to
    // bypass.
    invalidateSettingsCache();
    db.findUnique.mockResolvedValue({ swelloEnabled: true });

    await swelloScheduleDispatchConfig();
    const afterFirst = db.findUnique.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    await swelloScheduleDispatchConfig();
    // `{ fresh: true }` bypasses the 30 s cache: an operator's flip must be seen
    // within one dispatch, not up to 30 s and one more published post later.
    expect(db.findUnique.mock.calls.length).toBeGreaterThan(afterFirst);

    // ⛳ AND THE OTHER DIRECTION, so the assertion above cannot pass for the
    // uninteresting reason that nothing caches at all: a NON-fresh read of the
    // same settings must NOT re-query. If this ever fails, the test above has
    // stopped proving freshness and started proving the absence of a cache.
    const beforeCached = db.findUnique.mock.calls.length;
    await getSwelloEnabled();
    expect(db.findUnique.mock.calls.length).toBe(beforeCached);
  });
});
