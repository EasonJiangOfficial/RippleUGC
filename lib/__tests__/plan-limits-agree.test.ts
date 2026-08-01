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
import { PLAN_LIMITS as MARKETED } from "@/lib/plan-features";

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

  it("matches the values MARKETED on the pricing surfaces (Lite 3/1, Pro 10/3, Max 40/10)", () => {
    // These literals are duplicated intentionally: if a future edit changes a
    // marketed limit, this assertion forces the pricing cards / decide page /
    // competitor table to be updated in lockstep (they're reviewed together).
    //
    // LITE is now a SOLD tier ($49/mo, owner 2026-07-31) and its row is what the
    // landing "Lite" card prints, so its caps are marketed numbers like any
    // other — they are pinned here for the first time. They remain the
    // PROVISIONAL fail-closed floor (LITE_LIMITS_ARE_PROVISIONAL); pinning them
    // is not endorsement, it is making a change to them impossible to land
    // without also touching the pricing surfaces.
    expect(MARKETED.lite.postsPerDay).toBe(3);
    expect(MARKETED.lite.campaigns).toBe(1);
    expect(MARKETED.lite.refreshesPerDay).toBe(0);
    expect(MARKETED.pro.postsPerDay).toBe(10);
    expect(MARKETED.pro.campaigns).toBe(3);
    expect(MARKETED.max.postsPerDay).toBe(40);
    expect(MARKETED.max.campaigns).toBe(10);
    // FREE is no longer marketed, but is still enforced (lapsed trials).
    expect(MARKETED.free.postsPerDay).toBe(3);
    expect(MARKETED.free.campaigns).toBe(1);
  });

  it("ADMIN is unlimited on the backend", () => {
    expect(BACKEND.ADMIN.campaigns).toBe(Infinity);
    expect(BACKEND.ADMIN.postsPerDay).toBe(Infinity);
    expect(BACKEND.ADMIN.refreshesPerDay).toBe(Infinity);
    expect(BACKEND.ADMIN.warmupsPerDay).toBe(Infinity);
  });
});
