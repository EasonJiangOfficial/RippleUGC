import { describe, expect, it } from "vitest";
import { DROP_ANIMATION, TOUCH_ACTIVATION, dropAnimationFor, liftClass } from "@/lib/planner/drag-motion";

describe("drag-motion (one feel for Board and Calendar)", () => {
  it("settles in about 200ms, ease-out; reduced motion turns the settle off", () => {
    expect(DROP_ANIMATION.duration).toBe(200);
    expect(dropAnimationFor(false)).toBe(DROP_ANIMATION);
    expect(dropAnimationFor(true)).toBeNull();
  });
  it("lifts with a shadow, scale and tilt; reduced motion keeps only the shadow", () => {
    expect(liftClass(false)).toMatch(/shadow-lg.*scale-.*rotate-/);
    expect(liftClass(true)).toContain("shadow-lg");
    expect(liftClass(true)).not.toMatch(/scale-|rotate-/);
  });
  it("a touch drag needs a 220ms press-and-hold, so a swipe still scrolls", () => {
    expect(TOUCH_ACTIVATION.delay).toBe(220);
  });
});
