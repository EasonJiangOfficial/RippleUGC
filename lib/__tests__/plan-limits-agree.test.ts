/**
 * Drift guard: lib/plan.ts (backend enforcement) and lib/plan-features.ts
 * (canonical, marketed) MUST expose the same numeric limits for every billable
 * tier. They historically drifted (the enforced and marketed Max limits diverged),
 * which silently over-delivered vs. the pricing page. plan.ts now re-exports
 * from plan-features.ts; this test pins that they never diverge again, and that
 * the numbers match exactly what the pricing surfaces market to users.
 */
import { describe, expect, it } from "vitest";

import { PLAN_LIMITS as BACKEND } from "@/lib/plan";
import { LEGACY_LITE_LIMITS, PLAN_LIMITS as MARKETED } from "@/lib/plan-features";

describe("PLAN_LIMITS — backend and marketed modules agree", () => {
  it("FREE limits match", () => {
    expect(BACKEND.FREE).toEqual(MARKETED.free);
  });

  it("LITE limits match", () => {
    // LITE (Ripple V2 entry tier) was briefly `LITE: MARKETED.free` — an ALIAS,
    // which meant editing FREE silently moved LITE too. It now has its own
    // canonical row; this pins that plan.ts re-exports it rather than
    // redefining or re-aliasing it. Values are provisional (see
    // LITE_LIMITS_ARE_PROVISIONAL) — this test guards the WIRING, not the
    // product decision, so it must not hard-code the numbers.
    expect(BACKEND.LITE).toEqual(MARKETED.lite);
    expect(BACKEND.LITE).not.toBe(MARKETED.free);
  });

  it("PRO limits match", () => {
    expect(BACKEND.PRO).toEqual(MARKETED.pro);
  });

  it("MAX limits match", () => {
    expect(BACKEND.MAX).toEqual(MARKETED.max);
  });

  it("backend FREE/PRO/MAX are the SAME object reference as marketed (re-export, not copy)", () => {
    // Same identity proves plan.ts re-exports rather than redefining — the
    // strongest possible drift guard.
    expect(BACKEND.FREE).toBe(MARKETED.free);
    expect(BACKEND.LITE).toBe(MARKETED.lite);
    expect(BACKEND.PRO).toBe(MARKETED.pro);
    expect(BACKEND.MAX).toBe(MARKETED.max);
  });

  it("matches the values MARKETED on the pricing surfaces (owner 2026-10-23: Lite 1/5/1, Pro 3/20/3, Max 10/40/5)", () => {
    // These literals are duplicated intentionally: if a future edit changes a
    // marketed limit, this assertion forces the pricing cards / decide page /
    // competitor table to be updated in lockstep (they're reviewed together).
    //
    // ⬅️ 2026-10-21 — THE PRE-V2 LIMITS ARE BACK. Owner: "Old plans exactly"
    // (commit 5280b18a0): PRO 3 UGC deals, 10 posts a day, 3 view refreshes;
    // MAX 10, 40, 5. This REPLACES the 2026-08-08/09-02 V2 numbers (PRO 5/60,
    // MAX unlimited/100), which the owner withdrew with boosted posting.
    //
    // LITE is OFF SALE and deliberately UNCHANGED: an existing LITE subscriber
    // keeps 3 deals, 40 posts and 1 refresh a day until they switch. Its
    // refresh cap is enforced straight from this constant (there is no
    // `maxLiteRefreshes` SiteSettings column), so it stays pinned exactly.
    // 2026-10-23 ruling: the new Lite is 1 deal / 5 a day and Pro posts 20 a day;
    // the old Lite row lives on as LEGACY_LITE_LIMITS for its existing subscribers.
    expect(MARKETED.pro).toEqual({ campaigns: 3, postsPerDay: 20, refreshesPerDay: 3 });
    expect(MARKETED.max).toEqual({ campaigns: 10, postsPerDay: 40, refreshesPerDay: 5 });
    expect(MARKETED.lite).toEqual({ campaigns: 1, postsPerDay: 5, refreshesPerDay: 1 });
    expect(LEGACY_LITE_LIMITS).toEqual({ campaigns: 3, postsPerDay: 40, refreshesPerDay: 1 });
    // FREE is no longer marketed, but is still enforced (lapsed trials).
    expect(MARKETED.free.postsPerDay).toBe(3);
    expect(MARKETED.free.campaigns).toBe(1);
  });

  it("ADMIN is unlimited on the backend", () => {
    expect(BACKEND.ADMIN.campaigns).toBe(Infinity);
    expect(BACKEND.ADMIN.postsPerDay).toBe(Infinity);
    expect(BACKEND.ADMIN.refreshesPerDay).toBe(Infinity);
    // ⬅️ `expect(BACKEND.ADMIN.warmupsPerDay).toBe(Infinity)` stood here and was
    // REPLACED, not dropped: the field left `PlanLimit` on 2026-08-08 with the
    // in-app warmup product (tombstone on `PlanLimit`, lib/plan-features.ts).
    // "ADMIN is unlimited" is asserted over EVERY field that exists rather than
    // a hand-listed three, so a future field added to `PlanLimit` and forgotten
    // in `ADMIN_LIMIT` fails here too — which the hand-listed form could not do.
    expect(BACKEND.ADMIN).not.toHaveProperty("warmupsPerDay");
    const adminValues = Object.values(BACKEND.ADMIN);
    expect(adminValues.length).toBeGreaterThanOrEqual(3);
    for (const value of adminValues) expect(value).toBe(Infinity);
  });
});
