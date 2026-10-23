/**
 * EVERY LITE EDITING REFUSAL IS ACTIONABLE — the 403 carries the upsell.
 *
 * Owner, 2026-09-04: *"Editing is also not included in the Lite plan. Editing
 * is only included in the Pro and Max plans. If that's not reflected in the
 * gating, the interface, and the pricing cards and stuff, make sure it's
 * changed."*
 *
 * The GATING was already right — `isEditRequestEligiblePlan` (PRO/MAX/ADMIN)
 * refused LITE on every door into editing. What was missing was the WAY OUT:
 * `planRefusalAction` (lib/plan/refusal-action.ts) renders the "Choose a
 * plan" button only when the body says `upgradeRequired: true` (or carries a
 * `nextHref`), and none of the four editing refusals did. So a LITE creator
 * got the sentence and no button — the dead end the boost route closed for
 * boosting on 2026-08-31 and these four had not.
 *
 * Two of the four are asserted BEHAVIOURALLY in
 * app/api/editing/requests/__tests__/creator-routes.test.ts (a LITE creator's
 * real 403 body yields `PLAN_UPGRADE_ACTION`). The other two — the pool
 * hand-off inside PATCH /api/posts/[id] and the batch planner — sit in route
 * files whose harnesses would need a full LITE-with-editor-marked-items
 * fixture, so they are pinned here at the source: every PLAN_NOT_ELIGIBLE
 * refusal in these files must name `upgradeRequired`. A source guard is
 * weaker than a request, and is said so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLAN_UPGRADE_ACTION, planRefusalAction } from "@/lib/plan/refusal-action";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("the four LITE editing refusals carry the upsell flag", () => {
  it("POST /api/editing/requests — both refusal paths (readiness, and createEditRequest)", () => {
    const src = read("app/api/editing/requests/route.ts");
    expect(src).toContain('blocker === "PLAN_NOT_ELIGIBLE" ? { upgradeRequired: true }');
    expect(src).toContain('result.reason === "PLAN_NOT_ELIGIBLE" ? { upgradeRequired: true }');
  });

  it("POST /api/editing/requests/upload-url — the presign door", () => {
    const src = read("app/api/editing/requests/upload-url/route.ts");
    const at = src.indexOf('reason: "PLAN_NOT_ELIGIBLE"');
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 400)).toContain("upgradeRequired: true");
  });

  it("PATCH /api/posts/[id] HAND_OFF — no destination, and the pool arm", () => {
    const src = read("app/api/posts/[id]/route.ts");
    // Both 403s that say SEND_CLIPS_NO_DESTINATION_REASON, and no bare one left.
    const bodies = [...src.matchAll(/error: SEND_CLIPS_NO_DESTINATION_REASON[\s\S]{0,200}?\{ status: 403 \}/g)];
    expect(bodies).toHaveLength(2);
    for (const [body] of bodies) {
      expect(body).toContain('reason: "PLAN_NOT_ELIGIBLE"');
      expect(body).toContain("upgradeRequired: true");
    }
    expect(src).not.toMatch(/\{ error: SEND_CLIPS_NO_DESTINATION_REASON \}/);
  });

  it("POST /api/posts/batch-plan — the editor-marked refusal", () => {
    const src = read("app/api/posts/batch-plan/route.ts");
    const at = src.indexOf("Un-mark these and plan them without an editor.");
    expect(at).toBeGreaterThan(-1);
    // `evaluateBatchEditAssign` already computes whether a plan change fixes
    // it; the route forwards that verdict rather than inventing a second one.
    expect(src.slice(at, at + 500)).toContain("upgradeRequired: offer.upgradeRequired");
  });

  it("the wire shape those bodies produce yields the upgrade button", () => {
    // What the client does with it — one place, shared by boosting already.
    expect(
      planRefusalAction({ error: "x", reason: "PLAN_NOT_ELIGIBLE", upgradeRequired: true }),
    ).toEqual(PLAN_UPGRADE_ACTION);
    // …and the OLD body, the one that shipped, produced nothing to click.
    expect(planRefusalAction({ error: "x", reason: "PLAN_NOT_ELIGIBLE" })).toBeNull();
  });
});
