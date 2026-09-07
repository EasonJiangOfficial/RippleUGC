/**
 * A PARKED PHONE COSTS NOTHING PER FRAME.
 *
 * `Phone3D`'s rAF loop ran `readLayout()` — three `getBoundingClientRect`s —
 * plus a `getComputedStyle(...).top` at the TOP of every frame, before the
 * pose's own visibility test, so a visitor still reading the hero paid a forced
 * style/layout pass sixty times a second for a phone that cannot be on screen
 * until the statement section. Measured at 1440x900 with the hero on screen:
 * 110 rects and 66 getComputedStyle calls in 3 s before, 0 and 0 after.
 *
 * The phone's behaviour while it IS on screen must not change at all, so the
 * layout is still re-read every single frame inside the live window.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC = readFileSync(
  path.join(process.cwd(), "components/landing/Phone3D.tsx"),
  "utf8",
);
const frame = (() => {
  const from = SRC.indexOf("const frame = (now: number) => {");
  const to = SRC.indexOf("raf = requestAnimationFrame(frame);", from + 200);
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return SRC.slice(from, to);
})();

describe("Phone3D parks instead of measuring", () => {
  it("bails out of the frame before it reads the layout", () => {
    const gate = frame.indexOf("if (!live) {");
    const read = frame.indexOf("layout = readLayout();");
    expect(gate).toBeGreaterThan(0);
    expect(read).toBeGreaterThan(gate);
  });

  it("decides 'live' from an IntersectionObserver, not from a measurement", () => {
    const io = SRC.slice(SRC.indexOf("const liveIo = new IntersectionObserver("));
    expect(io.slice(0, 900)).toContain("rootMargin");
    // ⚠️ The sticker, not its section: the statement section's top is exactly
    // one viewport down, so watching it left the phone measuring from the hero.
    for (const sel of [
      "[data-phone-sticker]",
      "#word-stack",
      "[data-brand-ribbon]",
    ]) {
      expect(SRC).toContain(`"${sel}"`);
    }
    // Observing must survive sections that mount late.
    expect(SRC).toContain("observeLive()");
    expect(SRC).toContain("liveIo.disconnect()");
  });

  it("still re-measures every frame once the phone can be seen", () => {
    // ⚠️ Do NOT "optimise" this into a cached layout. Owner: *"it going all
    // over the place and not sizing properly and going to different
    // sections"* — a layout read once at mount is stale the moment a section
    // above finishes laying out.
    const after = frame.slice(frame.indexOf("if (!live) {"));
    expect(after).toContain("layout = readLayout();");
    expect(after.indexOf("layout = readLayout();")).toBeLessThan(
      after.indexOf("poseAt("),
    );
  });

  it("reads the sticky pin offset once per layout, not twice per frame", () => {
    expect(SRC).toMatch(/pinTop:\s*stage/);
    // Neither the pose function nor the frame may call getComputedStyle again.
    const pose = SRC.slice(SRC.indexOf("function poseAt("), SRC.indexOf("const TILT_MAX"));
    expect(pose).not.toContain("getComputedStyle");
    expect(frame).not.toContain("getComputedStyle");
  });
});
