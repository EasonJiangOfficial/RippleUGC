/**
 * Pay stack 3 — resolveCyclePayoutMode / resolveMaturityWindowDays.
 *
 * Pure resolvers only: campaign override -> site setting -> hardcoded
 * default. Mirrors lib/view-freeze.ts's resolveViewFreezeDays shape (see
 * lib/sync/__tests__/view-freeze-stack2.test.ts for the sibling pattern).
 */
import { describe, it, expect } from "vitest";
import {
  resolveCyclePayoutMode,
  resolveMaturityWindowDays,
  DEFAULT_CYCLE_PAYOUT_MODE,
  DEFAULT_MATURITY_WINDOW_DAYS,
} from "@/lib/pay-cycle-maturity";

describe("Pay stack 3 constants", () => {
  it("the hardcoded platform default stays CYCLE_ONLY / 14 — a money-behavior seam must never change silently for an existing brand", () => {
    expect(DEFAULT_CYCLE_PAYOUT_MODE).toBe("CYCLE_ONLY");
    expect(DEFAULT_MATURITY_WINDOW_DAYS).toBe(14);
  });
});

describe("resolveCyclePayoutMode — campaign-over-site inheritance", () => {
  it("a valid campaign override wins over any site value", () => {
    expect(resolveCyclePayoutMode("MATURITY_WINDOW", "CYCLE_ONLY")).toBe(
      "MATURITY_WINDOW",
    );
    expect(resolveCyclePayoutMode("CYCLE_ONLY", "MATURITY_WINDOW")).toBe(
      "CYCLE_ONLY",
    );
  });

  it("campaign null/undefined inherits a valid site value", () => {
    expect(resolveCyclePayoutMode(null, "MATURITY_WINDOW")).toBe(
      "MATURITY_WINDOW",
    );
    expect(resolveCyclePayoutMode(undefined, "MATURITY_WINDOW")).toBe(
      "MATURITY_WINDOW",
    );
  });

  it("an invalid campaign value (unknown string) inherits the site value, same as null", () => {
    expect(resolveCyclePayoutMode("bogus", "MATURITY_WINDOW")).toBe(
      "MATURITY_WINDOW",
    );
  });

  it("campaign null + no valid site value falls back to the CYCLE_ONLY default", () => {
    expect(resolveCyclePayoutMode(null, undefined)).toBe("CYCLE_ONLY");
    expect(resolveCyclePayoutMode(undefined, null)).toBe("CYCLE_ONLY");
    expect(resolveCyclePayoutMode(null, "bogus")).toBe("CYCLE_ONLY");
  });
});

describe("resolveMaturityWindowDays — campaign-over-site inheritance + clamping", () => {
  it("campaign 30 overrides site 14", () => {
    expect(resolveMaturityWindowDays(30, 14)).toBe(30);
  });

  it("campaign null inherits the site value", () => {
    expect(resolveMaturityWindowDays(null, 14)).toBe(14);
  });

  it("campaign null + no site value falls back to the 14-day default", () => {
    expect(resolveMaturityWindowDays(null, undefined)).toBe(14);
    expect(resolveMaturityWindowDays(undefined, null)).toBe(14);
  });

  it("out-of-bounds campaign values (< 1, NaN) are invalid and inherit the site value", () => {
    expect(resolveMaturityWindowDays(0, 14)).toBe(14); // <1 = invalid -> inherit
    expect(resolveMaturityWindowDays(-5, 14)).toBe(14);
    expect(resolveMaturityWindowDays(NaN, 14)).toBe(14);
  });

  it("a campaign value above 365 clamps to the 365 admin bound", () => {
    expect(resolveMaturityWindowDays(9999, 14)).toBe(365);
  });

  it("a fractional campaign value floors to a whole day", () => {
    expect(resolveMaturityWindowDays(14.9, 30)).toBe(14);
  });

  it("a fractional site value (inherited path) also floors to a whole day", () => {
    expect(resolveMaturityWindowDays(null, 14.9)).toBe(14);
  });

  it("an out-of-bounds site value (<1) still falls through to the hardcoded default", () => {
    expect(resolveMaturityWindowDays(null, 0)).toBe(14);
    expect(resolveMaturityWindowDays(undefined, -3)).toBe(14);
  });

  it("a site value above 365 (inherited path) ALSO clamps to the 365 admin bound", () => {
    // Regression: the site fallback branch previously returned Math.floor(siteDays)
    // unclamped, so a stale SiteSettings row > 365 leaked an out-of-range window
    // that the campaign branch already clamped. Both branches must clamp.
    expect(resolveMaturityWindowDays(null, 9999)).toBe(365);
    expect(resolveMaturityWindowDays(undefined, 366)).toBe(365);
    expect(resolveMaturityWindowDays(null, 365)).toBe(365);
  });

  it("a site value of exactly 365 is kept (boundary is inclusive)", () => {
    expect(resolveMaturityWindowDays(null, 364)).toBe(364);
  });
});
