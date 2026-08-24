/**
 * Window math for the retroactive PFM view-freeze backfill.
 *
 * The live path (PR #1508) honours the window on NEW syncs. This script
 * stamps `viewsFrozen` on posts already synced past their EFFECTIVE window.
 * The planner is pure: every freeze/skip decision lives here, so it is what
 * is tested. The script itself is dry-run-by-default and is not run here.
 *
 * Owner ruling: per-campaign overrides are honoured, not flattened to 14.
 * A 60-day campaign must not freeze a day-30 post. A null override freezes
 * at the site/default 14.
 */
import { describe, it, expect } from "vitest";
import {
  isSyncedPastEffectiveWindow,
  daysAtSync,
  cpmDollarsForRow,
  planViewFreezeBackfill,
  type FreezeCandidateRow,
} from "@/scripts/backfill-pfm-view-freeze";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

const MS_PER_DAY = 86_400_000;
const POSTED = new Date("2026-01-01T00:00:00.000Z");

function syncedOnDay(day: number): Date {
  return new Date(POSTED.getTime() + day * MS_PER_DAY);
}

function row(over: Partial<FreezeCandidateRow> = {}): FreezeCandidateRow {
  return {
    id: "pp-1",
    platformPostId: "ig_1",
    platform: "INSTAGRAM",
    postedAt: POSTED,
    viewsSyncedAt: syncedOnDay(30),
    viewCount: 10_000,
    viewsFrozen: false,
    excludeFromEarnings: false,
    manualEarningsOverride: null,
    cpmRateSnapshot: 2,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmMinViewsSnapshot: null,
    campaignId: "camp-1",
    campaignName: "Test deal",
    campaignViewFreezeDays: null,
    ...over,
  };
}

describe("isSyncedPastEffectiveWindow", () => {
  it("a day-30 sync is INSIDE a 60-day window", () => {
    expect(
      isSyncedPastEffectiveWindow(POSTED, syncedOnDay(30), 60),
    ).toBe(false);
  });

  it("a day-30 sync is PAST a 14-day window", () => {
    expect(
      isSyncedPastEffectiveWindow(POSTED, syncedOnDay(30), 14),
    ).toBe(true);
  });

  it("exactly N days is NOT past (later-than, matching the interval measurement)", () => {
    expect(
      isSyncedPastEffectiveWindow(POSTED, syncedOnDay(14), 14),
    ).toBe(false);
    expect(
      isSyncedPastEffectiveWindow(
        POSTED,
        new Date(POSTED.getTime() + 14 * MS_PER_DAY + 1),
        14,
      ),
    ).toBe(true);
  });

  it("never-synced is not past any window", () => {
    expect(isSyncedPastEffectiveWindow(POSTED, null, 14)).toBe(false);
    expect(isSyncedPastEffectiveWindow(POSTED, undefined, 60)).toBe(false);
  });
});

describe("daysAtSync", () => {
  it("floors whole days from postedAt to the sync stamp", () => {
    expect(daysAtSync(POSTED, syncedOnDay(30))).toBe(30);
    expect(daysAtSync(POSTED, null)).toBeNull();
  });
});

describe("planViewFreezeBackfill — per-campaign overrides", () => {
  it("a 60-day campaign does NOT freeze a day-30 post", () => {
    const plan = planViewFreezeBackfill(
      [row({ campaignViewFreezeDays: 60, viewsSyncedAt: syncedOnDay(30) })],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freeze).toEqual([]);
    expect(plan.freezeCount).toBe(0);
    expect(plan.skip[0]?.reason).toBe("inside-window");
    expect(plan.skip[0]?.effectiveWindowDays).toBe(60);
    expect(plan.sparedByOverrideCount).toBe(1);
    expect(plan.flat14Count).toBe(1);
  });

  it("a null override freezes at 14 (site default)", () => {
    const plan = planViewFreezeBackfill(
      [row({ campaignViewFreezeDays: null, viewsSyncedAt: syncedOnDay(15) })],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freezeCount).toBe(1);
    expect(plan.freeze[0]?.reason).toBe("synced-past-window");
    expect(plan.freeze[0]?.effectiveWindowDays).toBe(14);
    expect(plan.sparedByOverrideCount).toBe(0);
  });

  it("a null override + unset site still freezes at the shared 14-day default", () => {
    const plan = planViewFreezeBackfill(
      [row({ campaignViewFreezeDays: null, viewsSyncedAt: syncedOnDay(15) })],
      null,
    );
    expect(plan.freeze[0]?.effectiveWindowDays).toBe(14);
    expect(plan.freezeCount).toBe(1);
  });

  it("a 30-day override keeps a day-20 post live and freezes a day-31 post", () => {
    const live = row({
      id: "inside",
      campaignViewFreezeDays: 30,
      viewsSyncedAt: syncedOnDay(20),
    });
    const past = row({
      id: "past",
      campaignViewFreezeDays: 30,
      viewsSyncedAt: syncedOnDay(31),
    });
    const plan = planViewFreezeBackfill([live, past], DEFAULT_VIEW_FREEZE_DAYS);
    expect(plan.freeze.map((d) => d.row.id)).toEqual(["past"]);
    expect(plan.skip[0]?.row.id).toBe("inside");
    expect(plan.skip[0]?.effectiveWindowDays).toBe(30);
  });

  it("a 36-day override keeps a day-30 post live", () => {
    const plan = planViewFreezeBackfill(
      [row({ campaignViewFreezeDays: 36, viewsSyncedAt: syncedOnDay(30) })],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freezeCount).toBe(0);
    expect(plan.sparedByOverrideCount).toBe(1);
    expect(plan.skip[0]?.effectiveWindowDays).toBe(36);
  });

  it("an invalid campaign 0 inherits the site 14 and freezes a day-15 post", () => {
    const plan = planViewFreezeBackfill(
      [row({ campaignViewFreezeDays: 0, viewsSyncedAt: syncedOnDay(15) })],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freeze[0]?.effectiveWindowDays).toBe(14);
    expect(plan.freezeCount).toBe(1);
  });
});

describe("planViewFreezeBackfill — refusals", () => {
  it("already-frozen rows are skipped even if they are past the window", () => {
    const plan = planViewFreezeBackfill(
      [
        row({
          viewsFrozen: true,
          viewsSyncedAt: syncedOnDay(40),
          campaignViewFreezeDays: null,
        }),
      ],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freezeCount).toBe(0);
    expect(plan.skip[0]?.reason).toBe("already-frozen");
  });

  it("never-synced rows are skipped", () => {
    const plan = planViewFreezeBackfill(
      [row({ viewsSyncedAt: null, campaignViewFreezeDays: null })],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freezeCount).toBe(0);
    expect(plan.skip[0]?.reason).toBe("never-synced");
    expect(plan.flat14Count).toBe(0);
  });
});

describe("cpmDollarsForRow / earnings delta", () => {
  it("$2 CPM on 10,000 views is $20", () => {
    expect(cpmDollarsForRow(row({ viewCount: 10_000, cpmRateSnapshot: 2 }))).toBe(
      20,
    );
  });

  it("excludeFromEarnings and a manual override contribute $0", () => {
    expect(cpmDollarsForRow(row({ excludeFromEarnings: true }))).toBe(0);
    expect(cpmDollarsForRow(row({ manualEarningsOverride: 50 }))).toBe(0);
  });

  it("the plan sums CPM only on rows that freeze", () => {
    const freezeMe = row({
      id: "freeze",
      campaignViewFreezeDays: null,
      viewsSyncedAt: syncedOnDay(20),
      viewCount: 10_000,
      cpmRateSnapshot: 2,
    });
    const keep = row({
      id: "keep",
      campaignViewFreezeDays: 60,
      viewsSyncedAt: syncedOnDay(30),
      viewCount: 1_000_000,
      cpmRateSnapshot: 2,
    });
    const plan = planViewFreezeBackfill(
      [freezeMe, keep],
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    expect(plan.freezeCount).toBe(1);
    expect(plan.cpmPayLockedDollars).toBe(20);
    expect(plan.sparedByOverrideCount).toBe(1);
    expect(plan.flat14Count).toBe(2);
  });
});
