import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function src(rel: string): string {
  return readFileSync(resolve(rel), "utf8");
}

/**
 * Every creator surface that can hand footage off must render the ONE shared
 * control, so eligibility can only ever come from the server
 * (resolveSendClipsAccess: Pro/Max OR an assigned editor). A surface that
 * rolls its own plan check is the defect this file exists to stop.
 */
const SURFACES: ReadonlyArray<readonly [string, string]> = [
  // ⚠️ The planner TABLE ROW is deliberately NOT on this list any more.
  // Owner, 2026-08-19: *"remove this from post planner rows"*. A cell has no
  // room for the drop zone, the editor picker or the refusal sentence that
  // make the control usable, so the row links into the slide-out instead.
  // `clips-handoff-panel-mounted.guard.test.ts` pins that absence.
  // Single, plan flow: the New video composer's clips step (PLAN path only).
  ["New video composer upload step", "components/posts/composer/NewVideoComposer.tsx"],
  // Single: the post planner slideout (existing post AND blank-draft create form).
  ["post slideout", "components/posts/PlannerSlideout.tsx"],
  // Single: the post detail / edit page.
  ["post detail page", "app/posts/[id]/page.tsx"],
];

describe("upload clips to editor — every surface uses the shared control", () => {
  for (const [name, file] of SURFACES) {
    it(`${name} use SendClipsToEditorButton`, () => {
      expect(src(file)).toContain("SendClipsToEditorButton");
    });
  }
});

describe("no surface re-derives the gate from a plan", () => {
  it("the shared control reads access, never a plan tier", () => {
    const button = src("components/posts/SendClipsToEditorButton.tsx");
    expect(button).toContain("useSendClipsAccess");
    for (const tier of ['"PRO"', '"MAX"', '"FREE"', '"ULTRA"', "isProTierPlan"]) {
      expect(button).not.toContain(tier);
    }
  });

  it("the access hook works without a provider, so a new surface cannot go silently blank", () => {
    // The post detail page renders the control outside SendClipsAccessProvider.
    // Without this fallback the hook stays on `loading` and the control returns
    // null for EVERYONE there — Pro and Max included.
    const access = src("components/posts/SendClipsAccess.tsx");
    expect(access).toContain("useFetchedSendClipsAccess");
    expect(access).toContain("shared === null");
  });
});
