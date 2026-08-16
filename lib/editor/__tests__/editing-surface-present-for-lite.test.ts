/**
 * ⛳ THE EDITING SURFACE IS PRESENT FOR EVERY TIER — AND STILL FORBIDDEN TO LITE.
 *
 * Owner, 2026-08-15, verbatim: *"make sure lite auto-editing in any of the flows
 * is greyed out and shows that they need to upgrade and allows them to skip
 * it"*. That REVERSES the 2026-08-08 instruction ("not include the auto editing
 * part for lite plan user") which `EDITING_SURFACE_HIDDEN_PLANS = ["LITE"]`
 * implemented by deleting the UI.
 *
 * ═══ THE INVERTED GUARD ════════════════════════════════════════════════════
 * The list is now EMPTY, and this file is what stops it quietly growing a
 * member again — because the failure mode is silent: a LITE creator would just
 * stop seeing a control, and nothing would fail.
 *
 * ═══ AND THE HALF THAT MUST NOT MOVE ═══════════════════════════════════════
 * PRESENTATION CHANGED; THE ENTITLEMENT DID NOT. `isEditRequestEligiblePlan` is
 * still PRO/MAX/ADMIN and `POST /api/editing/requests` still answers a LITE
 * creator 403. A test suite that proved the greyed-out toggle but let the
 * eligibility list drift would have documented a paywall while removing it.
 */
import { describe, expect, it } from "vitest";

import {
  EDITING_SURFACE_HIDDEN_PLANS,
  isEditingSurfaceHiddenForPlan,
} from "@/lib/editor/editing-surface";
import { isEditRequestEligiblePlan } from "@/lib/editor/requests";

describe("no tier's editing UI is hidden any more", () => {
  it("EDITING_SURFACE_HIDDEN_PLANS is EMPTY", () => {
    expect([...EDITING_SURFACE_HIDDEN_PLANS]).toEqual([]);
  });

  it("⛳ LITE is NOT hidden — the whole point of the 2026-08-15 reversal", () => {
    expect(isEditingSurfaceHiddenForPlan("LITE")).toBe(false);
  });

  it("and neither is anything else, known or unknown", () => {
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN", "ULTRA", "WAT"]) {
      expect(isEditingSurfaceHiddenForPlan(plan)).toBe(false);
    }
    // Unchanged fail-safe: a missing plan SHOWS the surface. The surface refuses
    // politely and the server refuses authoritatively; a wrong `true` would
    // silently delete a paying creator's feature.
    expect(isEditingSurfaceHiddenForPlan(null)).toBe(false);
    expect(isEditingSurfaceHiddenForPlan(undefined)).toBe(false);
    expect(isEditingSurfaceHiddenForPlan("")).toBe(false);
  });

  it("the module is KEPT, not gutted — a future tier is one string, not a new guard", () => {
    expect(typeof isEditingSurfaceHiddenForPlan).toBe("function");
    expect(Array.isArray(EDITING_SURFACE_HIDDEN_PLANS)).toBe(true);
  });
});

describe("⛔ the ENTITLEMENT did not move — LITE still may not send", () => {
  it("isEditRequestEligiblePlan stays PRO / MAX / ADMIN", () => {
    expect(isEditRequestEligiblePlan("LITE")).toBe(false);
    expect(isEditRequestEligiblePlan("FREE")).toBe(false);
    for (const plan of ["PRO", "MAX", "ADMIN"]) {
      expect(isEditRequestEligiblePlan(plan)).toBe(true);
    }
  });

  it("⚠️ the two predicates now DISAGREE for LITE, and that IS the design", () => {
    // Visible (not hidden) AND refused (not eligible) — "greyed out with an
    // upgrade path", which is exactly what the owner asked for. If these two
    // ever agree again for LITE, one of the two rulings has been lost.
    expect(isEditingSurfaceHiddenForPlan("LITE")).toBe(false);
    expect(isEditRequestEligiblePlan("LITE")).toBe(false);
  });
});
