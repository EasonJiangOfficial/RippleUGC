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

  it("matches the values MARKETED on the pricing surfaces (deals: Lite 3, Pro 5, Max unlimited)", () => {
    // These literals are duplicated intentionally: if a future edit changes a
    // marketed limit, this assertion forces the pricing cards / decide page /
    // competitor table to be updated in lockstep (they're reviewed together).
    //
    // ⬅️ 2026-08-08 PRICING LADDER. `postsPerDay` is now the owner's number on
    // every sold tier — *"for lite keep it at 40 posts a day on api posting for
    // pro do 60 and for max do 100"* — and `LITE_LIMITS_ARE_PROVISIONAL` is
    // `false` accordingly. `campaigns` went UNLIMITED on all three: a NORMAL
    // campaign is API posting only and costs Ripple $0, so there was nothing to
    // ration; the cost that DOES exist moved to BOOSTED campaigns, which is a
    // separate axis (lib/plan/boosted-campaigns.ts) and is NOT in PLAN_LIMITS.
    //
    // ⬅️ 2026-09-02 — `campaigns` IS CAPPED AGAIN ON LITE AND PRO, and the
    // paragraph above no longer describes them. Owner: *"limit the pro UGC
    // deals to Just Five total, boosted or normal. Also for the light plan,
    // limited to three"*. It is a PACKAGING decision, not a cost one — the $0
    // argument above still holds and was overruled. MAX is untouched.
    //
    // ⛔ ONE COUNTER. The boosted numbers slice these totals; they never extend
    // them (lib/__tests__/deal-cap-lite-pro.test.ts asserts ceiling <= total).
    //
    // Pinning them is not endorsement, it is making a change to them impossible
    // to land without also touching the pricing surfaces.
    expect(MARKETED.lite.postsPerDay).toBe(40);
    expect(MARKETED.lite.campaigns).toBe(3);
    // ⬅️ WAS 0 (2026-08-15). LITE is a paid tier and daily view refresh is a
    // plain software feature, so the owner's "give LITE everything except
    // boosted" ruling made a hard 0 the last place LITE was denied one. Pinned
    // to the exact number because BOTH refresh entry points now enforce it from
    // this very constant (there is no `maxLiteRefreshes` SiteSettings column),
    // so a change here silently changes what the server allows.
    expect(MARKETED.lite.refreshesPerDay).toBe(1);
    expect(MARKETED.pro.postsPerDay).toBe(60);
    expect(MARKETED.pro.campaigns).toBe(5);
    expect(MARKETED.max.postsPerDay).toBe(100);
    expect(MARKETED.max.campaigns).toBe(Infinity);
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
