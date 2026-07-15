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
  isPreferredOverrideRow,
  pickPreferredOverrideRow,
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

  it("ALLOWS two brand-locked REPLICAS of one decision (identical amount + reason)", () => {
    // The brand route copies one (amount, reason) onto every member — the NORMAL
    // shape of a propagated brand override, NOT a conflict.
    expect(findBrandLockGroupConflict([brand, { ...brand }])).toBeNull();
    const withReason = {
      ...brand,
      overrideReason: "launch bonus",
    };
    expect(
      findBrandLockGroupConflict([withReason, { ...withReason }]),
    ).toBeNull();
  });

  // F2: two DISTINCT brand decisions must never silently merge into one group —
  // merging them would drop one payout under the group's `.some()` resolution.
  it("FLAGS two brand-locked members with DIFFERENT amounts (distinct decisions)", () => {
    const brandHi = { ...brand, manualEarningsOverride: 99 };
    const conflict = findBrandLockGroupConflict([brand, brandHi]);
    // The divergent row is returned (for logging), so the caller 403s/skips.
    expect(conflict).toBe(brandHi);
  });

  it("FLAGS two brand-locked members with the SAME amount but DIFFERENT reasons", () => {
    const a = { ...brand, overrideReason: "reason A" };
    const b = { ...brand, overrideReason: "reason B" };
    expect(findBrandLockGroupConflict([a, b])).toBe(b);
  });

  it("treats a missing reason and an explicit null reason as the SAME (still replicas)", () => {
    const a = { ...brand }; // no overrideReason key
    const b = { ...brand, overrideReason: null };
    expect(findBrandLockGroupConflict([a, b])).toBeNull();
  });

  it("still FLAGS a distinct-amount pair even when a clean repost is also present", () => {
    const brandHi = { ...brand, manualEarningsOverride: 99 };
    // clean sibling is fine; the two divergent brand rows are the conflict.
    const conflict = findBrandLockGroupConflict([brand, clean, brandHi]);
    expect(conflict).toBe(brandHi);
  });

  it("a DIRTY non-brand sibling outranks the distinct-decision check (reported first)", () => {
    const brandHi = { ...brand, manualEarningsOverride: 99 };
    const excluded = { ...clean, excludeFromEarnings: true };
    // The dirty sibling is detected in pass (1), before the distinct-brand pass.
    expect(findBrandLockGroupConflict([brand, brandHi, excluded])).toBe(excluded);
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

describe("pickPreferredOverrideRow / isPreferredOverrideRow (deterministic BRAND-preferred resolver)", () => {
  const d = (iso: string) => new Date(iso);
  const brandRow = {
    id: "b1",
    overrideSource: OVERRIDE_SOURCE_BRAND,
    postedAt: d("2026-01-01"),
  };
  const selfRow = {
    id: "s1",
    overrideSource: OVERRIDE_SOURCE_SELF,
    postedAt: d("2026-06-01"),
  };
  const legacyRow = { id: "l1", overrideSource: null, postedAt: d("2026-06-01") };

  it("returns null for an empty list", () => {
    expect(pickPreferredOverrideRow([])).toBeNull();
  });

  it("prefers a BRAND row over SELF/legacy regardless of order or postedAt", () => {
    expect(pickPreferredOverrideRow([selfRow, brandRow, legacyRow])).toBe(brandRow);
    expect(pickPreferredOverrideRow([brandRow, selfRow, legacyRow])).toBe(brandRow);
    // The SELF row is chronologically LATER, yet BRAND still wins.
    expect(pickPreferredOverrideRow([selfRow, brandRow])?.id).toBe("b1");
  });

  it("is order-INDEPENDENT: every shuffle returns the SAME BRAND decision (cross-engine agreement)", () => {
    const perms = [
      [brandRow, selfRow, legacyRow],
      [legacyRow, selfRow, brandRow],
      [selfRow, legacyRow, brandRow],
      [legacyRow, brandRow, selfRow],
    ];
    for (const p of perms) {
      expect(pickPreferredOverrideRow(p)?.id).toBe("b1");
    }
  });

  it("among same-source rows, the LATER postedAt wins", () => {
    const early = {
      id: "b-early",
      overrideSource: OVERRIDE_SOURCE_BRAND,
      postedAt: d("2026-01-01"),
    };
    const late = {
      id: "b-late",
      overrideSource: OVERRIDE_SOURCE_BRAND,
      postedAt: d("2026-05-01"),
    };
    expect(pickPreferredOverrideRow([early, late])?.id).toBe("b-late");
    expect(pickPreferredOverrideRow([late, early])?.id).toBe("b-late");
  });

  it("EQUAL postedAt ties break by the smaller id (fully deterministic)", () => {
    const p = d("2026-03-03");
    const zzz = { id: "zzz", overrideSource: OVERRIDE_SOURCE_BRAND, postedAt: p };
    const aaa = { id: "aaa", overrideSource: OVERRIDE_SOURCE_BRAND, postedAt: p };
    expect(pickPreferredOverrideRow([zzz, aaa])?.id).toBe("aaa");
    expect(pickPreferredOverrideRow([aaa, zzz])?.id).toBe("aaa");
  });

  it("treats a null postedAt as the earliest (it loses the postedAt tiebreak)", () => {
    const noDate = {
      id: "b-nodate",
      overrideSource: OVERRIDE_SOURCE_BRAND,
      postedAt: null,
    };
    const dated = {
      id: "b-dated",
      overrideSource: OVERRIDE_SOURCE_BRAND,
      postedAt: d("2020-01-01"),
    };
    expect(pickPreferredOverrideRow([noDate, dated])?.id).toBe("b-dated");
  });

  it("isPreferredOverrideRow: BRAND beats non-BRAND directly", () => {
    expect(isPreferredOverrideRow(brandRow, selfRow)).toBe(true);
    expect(isPreferredOverrideRow(selfRow, brandRow)).toBe(false);
  });
});
