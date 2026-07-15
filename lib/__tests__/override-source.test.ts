/**
 * Unit tests for lib/override-source — the single place server code decides
 * who owns a payout override and whether a unified group may be formed.
 *
 * These are pure-function tests (no DB): they pin the money-safety semantics
 * every route depends on, including the amount+source lock invariant.
 */
import { describe, it, expect } from "vitest";
import {
  OVERRIDE_SOURCE_BRAND,
  OVERRIDE_SOURCE_SELF,
  isBrandLockedOverride,
  findBrandLockGroupConflict,
} from "@/lib/override-source";

describe("isBrandLockedOverride", () => {
  it("locks a brand override (amount set + source BRAND)", () => {
    expect(
      isBrandLockedOverride({
        manualEarningsOverride: 42.5,
        overrideSource: OVERRIDE_SOURCE_BRAND,
      }),
    ).toBe(true);
  });

  it("does NOT lock a SELF override", () => {
    expect(
      isBrandLockedOverride({
        manualEarningsOverride: 42.5,
        overrideSource: OVERRIDE_SOURCE_SELF,
      }),
    ).toBe(false);
  });

  it("does NOT lock a legacy null-source override (creator-editable)", () => {
    expect(
      isBrandLockedOverride({
        manualEarningsOverride: 42.5,
        overrideSource: null,
      }),
    ).toBe(false);
  });

  // INVARIANT: the lock needs BOTH amount!=null AND source==="BRAND". A null
  // amount means there is no override to protect, so even a lingering "BRAND"
  // source is NOT locked. Writers must null amount + source together (pinned so
  // a future split of the two is caught here).
  it("does NOT lock when the amount is null even if source is BRAND (no money at stake)", () => {
    expect(
      isBrandLockedOverride({
        manualEarningsOverride: null,
        overrideSource: OVERRIDE_SOURCE_BRAND,
      }),
    ).toBe(false);
  });

  it("treats 0 as a real amount (a brand can override to $0)", () => {
    expect(
      isBrandLockedOverride({
        manualEarningsOverride: 0,
        overrideSource: OVERRIDE_SOURCE_BRAND,
      }),
    ).toBe(true);
  });

  it("is null-safe (null / undefined row → false)", () => {
    expect(isBrandLockedOverride(null)).toBe(false);
    expect(isBrandLockedOverride(undefined)).toBe(false);
  });
});

describe("findBrandLockGroupConflict", () => {
  const brand = {
    manualEarningsOverride: 42.5,
    overrideSource: OVERRIDE_SOURCE_BRAND,
    markedIrrelevantAt: null,
    excludeFromEarnings: false,
  };
  const clean = {
    manualEarningsOverride: null,
    overrideSource: null,
    markedIrrelevantAt: null,
    excludeFromEarnings: false,
  };

  it("returns null when there is NO brand-locked member (never over-blocks)", () => {
    const dirty = { ...clean, markedIrrelevantAt: new Date() };
    expect(findBrandLockGroupConflict([clean, dirty])).toBeNull();
  });

  it("returns null when a brand-locked member is grouped with CLEAN members (legit repost)", () => {
    expect(findBrandLockGroupConflict([brand, clean])).toBeNull();
  });

  it("flags a brand-locked + marked-irrelevant sibling", () => {
    const irrelevant = { ...clean, markedIrrelevantAt: new Date() };
    const conflict = findBrandLockGroupConflict([brand, irrelevant]);
    expect(conflict).toBe(irrelevant);
  });

  it("flags a brand-locked + excluded sibling", () => {
    const excluded = { ...clean, excludeFromEarnings: true };
    expect(findBrandLockGroupConflict([brand, excluded])).toBe(excluded);
  });

  it("flags a brand-locked + SELF-override sibling", () => {
    const self = {
      ...clean,
      manualEarningsOverride: 5,
      overrideSource: OVERRIDE_SOURCE_SELF,
    };
    expect(findBrandLockGroupConflict([brand, self])).toBe(self);
  });

  it("does NOT treat a second brand-locked member as the conflict (only non-brand-locked dirties count)", () => {
    // Two brand-locked rows (the brand copies its override onto every member) is
    // the NORMAL shape of a brand-overridden group — not a conflict.
    expect(findBrandLockGroupConflict([brand, { ...brand }])).toBeNull();
  });

  it("returns the FIRST offending sibling when several are dirty", () => {
    const irrelevant = { ...clean, markedIrrelevantAt: new Date() };
    const excluded = { ...clean, excludeFromEarnings: true };
    expect(findBrandLockGroupConflict([brand, irrelevant, excluded])).toBe(
      irrelevant,
    );
  });

  it("empty / single-member sets never conflict", () => {
    expect(findBrandLockGroupConflict([])).toBeNull();
    expect(findBrandLockGroupConflict([brand])).toBeNull();
  });
});
