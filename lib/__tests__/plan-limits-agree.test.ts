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
    expect(BACKEND.PRO).toBe(MARKETED.pro);
    expect(BACKEND.MAX).toBe(MARKETED.max);
  });

  it("matches the values MARKETED on the pricing surfaces (Free 3/1, Pro 10/3, Max 30/10)", () => {
    // These literals are duplicated intentionally: if a future edit changes a
    // marketed limit, this assertion forces the pricing cards / decide page /
    // competitor table to be updated in lockstep (they're reviewed together).
    expect(MARKETED.free.postsPerDay).toBe(3);
    expect(MARKETED.free.campaigns).toBe(1);
    expect(MARKETED.pro.postsPerDay).toBe(10);
    expect(MARKETED.pro.campaigns).toBe(3);
    expect(MARKETED.max.postsPerDay).toBe(30);
    expect(MARKETED.max.campaigns).toBe(10);
  });

  it("ADMIN is unlimited on the backend", () => {
    expect(BACKEND.ADMIN.campaigns).toBe(Infinity);
    expect(BACKEND.ADMIN.postsPerDay).toBe(Infinity);
    expect(BACKEND.ADMIN.refreshesPerDay).toBe(Infinity);
    expect(BACKEND.ADMIN.warmupsPerDay).toBe(Infinity);
  });
});
