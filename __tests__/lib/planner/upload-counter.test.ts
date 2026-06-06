/**
 * Tests for the pure "Videos today" counter helper used in the Post Planner
 * header (app/posts/create/page.tsx). No React, no network — exercises
 * deriveCounterView + isUnlimitedLimit as plain functions. Production and
 * these tests call the SAME helper; nothing is duplicated.
 *
 * The bug this guards: an ADMIN (unlimited) plan has `limit = Infinity`, which
 * JSON-serializes to `null` over the wire. The old inline render did
 * `(today / limit) * 100` (→ a permanently-full bar) and `today >= limit`
 * (mis-flagged), producing a broken "8/" label + a maxed red bar. The helper
 * must render unlimited plans with no proportional bar and never flag red,
 * while preserving exact finite-plan behavior (FREE/PRO/MAX).
 */
import { describe, it, expect } from "vitest";
import {
  deriveCounterView,
  isUnlimitedLimit,
} from "@/lib/planner/upload-counter";

describe("isUnlimitedLimit", () => {
  it("treats null (JSON-serialized Infinity) as unlimited", () => {
    expect(isUnlimitedLimit(null)).toBe(true);
  });

  it("treats Infinity (in-process PLAN_LIMITS.ADMIN value) as unlimited", () => {
    expect(isUnlimitedLimit(Infinity)).toBe(true);
  });

  it("treats undefined as unlimited", () => {
    expect(isUnlimitedLimit(undefined)).toBe(true);
  });

  it("treats finite numbers as capped", () => {
    expect(isUnlimitedLimit(3)).toBe(false);
    expect(isUnlimitedLimit(0)).toBe(false);
  });
});

describe("deriveCounterView — unlimited (ADMIN) plan", () => {
  it("renders no bar and never flags red when limit is null", () => {
    const view = deriveCounterView({ today: 8, limit: null });
    expect(view.unlimited).toBe(true);
    expect(view.atOrOverLimit).toBe(false);
    expect(view.barWidthPct).toBeNull();
    expect(view.barColor).toBeNull();
    expect(view.label).toBe("8 · Unlimited");
  });

  it("renders no bar and never flags red when limit is Infinity", () => {
    const view = deriveCounterView({ today: 8, limit: Infinity });
    expect(view.unlimited).toBe(true);
    expect(view.atOrOverLimit).toBe(false);
    // The old code did (8 / Infinity) * 100 = 0 (empty) OR (8 / null) * 100 =
    // Infinity (full). Neither is rendered now — barWidthPct is null.
    expect(view.barWidthPct).toBeNull();
    expect(view.label).toBe("8 · Unlimited");
  });

  it("shows a zero count gracefully on an unlimited plan", () => {
    const view = deriveCounterView({ today: 0, limit: null });
    expect(view.label).toBe("0 · Unlimited");
    expect(view.atOrOverLimit).toBe(false);
  });
});

describe("deriveCounterView — finite (FREE/PRO/MAX) plans", () => {
  it("renders a proportional blue bar well under the cap (FREE 1/3)", () => {
    const view = deriveCounterView({ today: 1, limit: 3 });
    expect(view.unlimited).toBe(false);
    expect(view.atOrOverLimit).toBe(false);
    expect(view.barColor).toBe("blue");
    expect(view.barWidthPct).toBeCloseTo((1 / 3) * 100);
    expect(view.label).toBe("1/3");
  });

  it("turns amber at >= 80% of the cap (PRO 8/10)", () => {
    const view = deriveCounterView({ today: 8, limit: 10 });
    expect(view.barColor).toBe("amber");
    expect(view.atOrOverLimit).toBe(false);
    expect(view.barWidthPct).toBeCloseTo(80);
    expect(view.label).toBe("8/10");
  });

  it("turns red and flags atOrOverLimit exactly at the cap (FREE 3/3)", () => {
    const view = deriveCounterView({ today: 3, limit: 3 });
    expect(view.barColor).toBe("red");
    expect(view.atOrOverLimit).toBe(true);
    expect(view.barWidthPct).toBe(100);
    expect(view.label).toBe("3/3");
  });

  it("clamps the bar to 100% when over the cap (MAX 30/25)", () => {
    const view = deriveCounterView({ today: 30, limit: 25 });
    expect(view.barColor).toBe("red");
    expect(view.atOrOverLimit).toBe(true);
    expect(view.barWidthPct).toBe(100);
    expect(view.label).toBe("30/25");
  });
});
