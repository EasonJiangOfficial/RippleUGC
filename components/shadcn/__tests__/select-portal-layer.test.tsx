// @vitest-environment jsdom
/**
 * REGRESSION GUARD, 2026-08-10 — the planner's "UGC Deal" dropdown that opened
 * but could not be seen.
 *
 * `SelectContent` is portalled onto `document.body` by
 * `SelectPrimitive.Portal`, which makes it a `position: fixed` sibling of every
 * other portalled overlay in this app. shadcn ships it at `z-50`. This app's
 * overlays sit far above that (`SlideoutPanel` panels at `z-[101]`/`z-[111]`,
 * `Modal` roots at `z-50`/`z-[120]`), so at the stock `z-50` a Select opened
 * inside a slide-out PAINTED BEHIND the panel — genuinely open and clickable,
 * completely invisible.
 *
 * ⚠️ READ THIS BEFORE TRUSTING THIS FILE. This is a jsdom test and jsdom has no
 * layout, no stacking contexts and no paint, so it CANNOT observe the actual
 * defect. It asserts only the class contract that produced it: that the
 * portalled menu's z-index is numerically above every overlay layer this app
 * defines. It is strictly weaker than the bug deserves and it is deliberately
 * the second line of defence. The real proof is
 * `e2e/visual/ugc-deal-dropdown-audit.mjs`, which drives Chromium and reads the
 * painted pixel back — that one fails on the broken code, this one only fails
 * if someone edits the class back.
 *
 * The bounds are IMPORTED, not hardcoded, so raising a slide-out or modal layer
 * without raising the menu above it fails here instead of shipping.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/shadcn/select";
import {
  SLIDEOUT_LAYER_BASE,
  SLIDEOUT_LAYER_ELEVATED,
} from "@/components/ui/SlideoutPanel";
import { MODAL_LAYER_BASE, MODAL_LAYER_ELEVATED } from "@/components/ui/Modal";

/** "z-[120]" -> 120, "z-50" -> 50. Throws rather than silently returning 0. */
function zOf(className: string): number {
  const match = className.match(/(?:^|\s)z-(?:\[(\d+)\]|(\d+))(?=\s|$)/);
  if (!match) throw new Error(`no z-index utility found in "${className}"`);
  return Number(match[1] ?? match[2]);
}

function openSelect() {
  render(
    <Select open value="a" onValueChange={() => {}}>
      <SelectTrigger>
        <SelectValue placeholder="Select a UGC deal" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="a">Glow Serum</SelectItem>
      </SelectContent>
    </Select>,
  );
  // Radix puts role="listbox" on Select.Content itself (the viewport below it
  // is role="presentation"), and shadcn puts the z-index utility on Content.
  const content = document.querySelector('[role="listbox"]');
  if (!(content instanceof HTMLElement)) {
    throw new Error("SelectContent did not render — the guard cannot vouch");
  }
  return content;
}

describe("shadcn Select — portalled menu stacking layer", () => {
  it("renders the menu (fail-closed: an empty render is not a pass)", () => {
    openSelect();
    expect(screen.getByRole("option", { name: "Glow Serum" })).toBeTruthy();
  });

  it("sits above every overlay layer the app defines", () => {
    const menuZ = zOf(openSelect().className);

    const overlays = {
      "SLIDEOUT_LAYER_BASE.backdrop": SLIDEOUT_LAYER_BASE.backdrop,
      "SLIDEOUT_LAYER_BASE.panel": SLIDEOUT_LAYER_BASE.panel,
      "SLIDEOUT_LAYER_ELEVATED.backdrop": SLIDEOUT_LAYER_ELEVATED.backdrop,
      "SLIDEOUT_LAYER_ELEVATED.panel": SLIDEOUT_LAYER_ELEVATED.panel,
      "MODAL_LAYER_BASE.root": MODAL_LAYER_BASE.root,
      "MODAL_LAYER_ELEVATED.root": MODAL_LAYER_ELEVATED.root,
    };

    for (const [name, cls] of Object.entries(overlays)) {
      expect(
        menuZ,
        `portalled Select menu (z-index ${menuZ}) must paint above ${name} (${cls}) — ` +
          `at or below it the dropdown opens behind the panel and the user sees nothing`,
      ).toBeGreaterThan(zOf(cls));
    }
  });

  it("stays below the toast container so toasts are never buried", () => {
    // components/ui/ToastWrapper.tsx renders at z-[9999].
    expect(zOf(openSelect().className)).toBeLessThan(9999);
  });
});
