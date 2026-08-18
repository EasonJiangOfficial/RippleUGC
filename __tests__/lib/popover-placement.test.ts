import { describe, expect, it } from "vitest";
import { computePopoverPlacement } from "@/lib/popover-placement";

const VIEWPORT = { width: 1440, height: 900 };

/** True when the panel rect (top-left + size) overlaps the trigger rect at all. */
function overlaps(
  panelTop: number,
  panelHeight: number,
  triggerTop: number,
  triggerBottom: number,
): boolean {
  const panelBottom = panelTop + panelHeight;
  return panelTop < triggerBottom && panelBottom > triggerTop;
}

describe("computePopoverPlacement", () => {
  it("places the panel below the trigger when there is room below (normal case)", () => {
    const trigger = { top: 200, bottom: 220, left: 100 };
    const panel = { width: 240, height: 280 };
    const { top } = computePopoverPlacement(trigger, panel, VIEWPORT);

    expect(top).toBeGreaterThan(trigger.bottom);
    expect(overlaps(top, panel.height, trigger.top, trigger.bottom)).toBe(false);
  });

  it("flips above when there is no room below but room above", () => {
    // Trigger near the bottom of a 900px-tall viewport, tall panel.
    const trigger = { top: 850, bottom: 870, left: 100 };
    const panel = { width: 240, height: 400 };
    const { top } = computePopoverPlacement(trigger, panel, VIEWPORT);

    expect(top + panel.height).toBeLessThanOrEqual(trigger.top);
    expect(overlaps(top, panel.height, trigger.top, trigger.bottom)).toBe(false);
  });

  it("never overlaps the trigger when it sits near the TOP of the viewport and NEITHER side has room (the old clamp bug)", () => {
    // This is the pathological case: the old StatusPicker clamped
    // `Math.max(GUTTER, triggerRect.top - HEIGHT - 4)` to 8px from the top,
    // which sat the panel on top of a trigger further down the page.
    // Here the panel is taller than the whole (short) viewport, so neither
    // side genuinely fits — the panel must still land below and must still
    // not overlap the trigger, even though it will run off the bottom edge.
    const shortViewport = { width: 1440, height: 200 };
    const trigger = { top: 20, bottom: 40, left: 100 };
    const panel = { width: 240, height: 500 };
    const { top } = computePopoverPlacement(trigger, panel, shortViewport);

    expect(overlaps(top, panel.height, trigger.top, trigger.bottom)).toBe(false);
    expect(top).toBeGreaterThanOrEqual(trigger.bottom);
  });

  it("prefers below when both sides technically fit but below has room", () => {
    const trigger = { top: 400, bottom: 420, left: 100 };
    const panel = { width: 240, height: 100 };
    const { top } = computePopoverPlacement(trigger, panel, VIEWPORT);

    expect(top).toBeGreaterThan(trigger.bottom);
  });

  it("keeps the panel clamped inside the viewport width (horizontal clamping preserved)", () => {
    const trigger = { top: 100, bottom: 120, left: 1300 };
    const panel = { width: 380, height: 200 };
    const { left } = computePopoverPlacement(trigger, panel, VIEWPORT);

    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + panel.width).toBeLessThanOrEqual(VIEWPORT.width);
  });

  it("never overlaps the trigger across a grid of trigger positions and panel sizes", () => {
    for (let triggerTop = 0; triggerTop <= 900; triggerTop += 50) {
      for (const panelHeight of [50, 150, 280, 420, 700]) {
        const trigger = { top: triggerTop, bottom: triggerTop + 20, left: 100 };
        const panel = { width: 240, height: panelHeight };
        const { top } = computePopoverPlacement(trigger, panel, VIEWPORT);
        expect(
          overlaps(top, panel.height, trigger.top, trigger.bottom),
          `trigger.top=${triggerTop} panel.height=${panelHeight} -> panel.top=${top}`,
        ).toBe(false);
      }
    }
  });
});
