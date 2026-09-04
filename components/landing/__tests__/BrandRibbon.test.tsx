// @vitest-environment jsdom
/**
 * BRAND RIBBON — the parts a browser cannot prove for us.
 *
 * jsdom has no SVG geometry at all (`getTotalLength` / `getPointAtLength` are
 * simply absent), so the placement of a logo on the curve is judged from a
 * screenshot, not from here. What IS worth a test is everything that decides
 * whether the section is CORRECT rather than pretty, and each of these has a
 * specific way of failing silently in production:
 *
 *   • a logo `src` that 404s — the band renders perfectly with a hole in it
 *   • the wrap seam — a gap that appears once per traverse and is easy to miss
 *   • the render surviving a DOM with no SVG geometry — which is exactly what
 *     the server pass and every other jsdom suite give it
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import BrandRibbon from "../BrandRibbon";
import {
  BRANDS,
  CONTENT_TRAVEL,
  FALLBACK_BRANDS,
  ITEMS_PER_RUN,
  COMPACT_FRAME,
  CONTENT_START,
  DESKTOP_FRAME,
  RIBBON_PATH_D,
  itemDistance,
  tiltAngle,
  tiltOpacity,
  repeatsForLength,
  ribbonItems,
  spacingForLength,
} from "../brand-ribbon-path";
import {
  COMPACT_HELIX,
  DESKTOP_HELIX,
  drawRunAtlas,
  helixOffset,
  helixScale,
  sortedSegmentIndices,
} from "../brand-ribbon-helix";

describe("BrandRibbon — the brand marks", () => {
  it("every logo resolves to a real file under public/", () => {
    const missing = BRANDS.filter(
      (b) => !existsSync(join(process.cwd(), "public", decodeURIComponent(b.src))),
    ).map((b) => b.src);
    expect(missing).toEqual([]);
  });

  it("uses the webp of every mark, never the heavier png", () => {
    expect(BRANDS.filter((b) => !b.src.endsWith(".webp"))).toEqual([]);
  });

  /**
   * `public/slider/jobright-logo .webp` has a SPACE before the extension. A
   * raw space in an SVG `href` is dropped by the parser and the image never
   * loads — with no console error, because nothing was ever requested.
   */
  it("percent-encodes the space in the jobright filename", () => {
    const jobright = BRANDS.find((b) => b.label === "Jobright");
    expect(jobright?.src).toBe("/slider/jobright-logo%20.webp");
    expect(BRANDS.some((b) => b.src.includes(" "))).toBe(false);
  });

  /**
   * Owner: *"add more logos to make the ribbon not repeat logos, use the open
   * ugc deal logos"*. A visible stretch of the near band holds five or six
   * slots, so the roster has to be several times that before a repeat can land
   * in one frame.
   */
  it("carries enough brands that a frame cannot show one twice", () => {
    expect(BRANDS.length).toBeGreaterThanOrEqual(15);
    expect(new Set(BRANDS.map((b) => b.src)).size).toBe(BRANDS.length);
    expect(new Set(BRANDS.map((b) => b.label)).size).toBe(BRANDS.length);
  });

  /**
   * The open-deal logos are square app icons on their own solid grounds; the
   * original seven are wordmarks on transparency. Drawing an icon the way a
   * wordmark is drawn paints a hard rectangle of navy across the white band.
   */
  it("marks the app-icon logos so they are drawn as tiles", () => {
    const tiles = BRANDS.filter((b) => b.tile);
    const marks = BRANDS.filter((b) => !b.tile);
    expect(tiles.length).toBeGreaterThanOrEqual(10);
    expect(marks.length).toBeGreaterThanOrEqual(7);
    expect(tiles.every((b) => b.src.startsWith("/slider/deal-"))).toBe(true);
  });

  it("gives every mark an accessible name", () => {
    expect(BRANDS.every((b) => b.label.trim().length > 0)).toBe(true);
  });
});

describe("BrandRibbon — the item train", () => {
  it("starts each run with the label, then the brands in order", () => {
    const run = ribbonItems(1);
    expect(run).toHaveLength(ITEMS_PER_RUN);
    expect(run[0]?.kind).toBe("label");
    expect(run.slice(1).map((i) => (i.kind === "brand" ? i.brand.label : null))).toEqual(
      FALLBACK_BRANDS.map((b) => b.label),
    );
  });

  /**
   * The widest item is the label; if the gap is smaller than it, the label is
   * drawn straight through the logo behind it. Measured in a browser: 374 path
   * units at the desktop size, 547 at the phone size.
   */
  it("leaves the FALLBACK a gap wider than its widest label can be", () => {
    const length = 4874; // the real path, measured with getTotalLength
    const items = ribbonItems(repeatsForLength(length));
    expect(spacingForLength(length, items.length)).toBeGreaterThan(547);
  });

  it("repeats so the band is never short of its own length", () => {
    expect(ribbonItems(3)).toHaveLength(ITEMS_PER_RUN * 3);
    expect(repeatsForLength(0)).toBeGreaterThanOrEqual(1);
    expect(repeatsForLength(20000)).toBeGreaterThan(repeatsForLength(4000));
  });

  /**
   * THE SEAM. Spacing is derived from the path length so the train divides it
   * exactly; if it ever stopped doing that, the gap between the last item and
   * the first would differ from every other gap, and that odd gap would travel
   * round the band once per traverse.
   */
  it("spaces items so the wrap seam is the same gap as every other", () => {
    const length = 4321;
    const items = ribbonItems(repeatsForLength(length));
    const spacing = spacingForLength(length, items.length);
    const at = (i: number) => itemDistance(i, 0, length, spacing);

    const gaps = items.map((_, i) => {
      const next = at((i + 1) % items.length);
      const here = at(i);
      const raw = next - here;
      return raw < 0 ? raw + length : raw;
    });
    for (const g of gaps) expect(g).toBeCloseTo(spacing, 6);
  });

  it("wraps a negative progress back into the band instead of off its end", () => {
    const length = 4321;
    const items = ribbonItems(repeatsForLength(length));
    const spacing = spacingForLength(length, items.length);
    // macOS rubber-band scrolling drives scrollYProgress below zero at the top.
    const d = itemDistance(0, -0.4, length, spacing);
    expect(d).toBeGreaterThanOrEqual(0);
    expect(d).toBeLessThan(length);
  });

  it("moves the content forward along the path as the visitor scrolls", () => {
    const length = 9999;
    const spacing = spacingForLength(length, 24);
    const start = itemDistance(0, 0, length, spacing);
    const end = itemDistance(0, 1, length, spacing);
    expect(end - start).toBeCloseTo(CONTENT_TRAVEL, 6);
  });
});

describe("BrandRibbon — the choreography contract", () => {
  /**
   * The owner's ask was a strip that "moves untill it's off screen and onto
   * the next section". Two things carry that and neither is visible in a unit
   * test's output, so they are asserted as numbers: the ribbon travels far
   * enough to leave, and the path's tail exits BELOW the 900-unit viewBox
   * rather than out of the right-hand side.
   */
  it("travels far enough to clear the frame, leftward, in both frames", () => {
    for (const f of [DESKTOP_FRAME, COMPACT_FRAME]) {
      expect(f.travel.to).toBeLessThan(f.travel.from);
      // More than one viewBox window's worth, so nothing that was on screen
      // at scroll 0 is still on screen at scroll 1.
      expect(f.travel.from - f.travel.to).toBeGreaterThan(1440);
    }
  });

  /**
   * The compact frame exists because `slice` scales by the HEIGHT term, so a
   * phone sees a sixteenth of the band unless the box is stretched. If the two
   * boxes ever became the same height this whole mechanism would be inert and
   * nothing else would fail.
   */
  it("gives a phone a taller viewBox, and scales the band back up to match", () => {
    expect(COMPACT_FRAME.viewBox.height).toBeGreaterThan(
      DESKTOP_FRAME.viewBox.height,
    );
    const ratio = COMPACT_FRAME.viewBox.height / DESKTOP_FRAME.viewBox.height;
    expect(COMPACT_FRAME.stroke).toBeGreaterThan(DESKTOP_FRAME.stroke);
    // Band, logos and label all grow with the box, so they land at a similar
    // pixel size rather than shrinking to nothing.
    expect(COMPACT_FRAME.logo.width / DESKTOP_FRAME.logo.width).toBeGreaterThan(
      ratio * 0.8,
    );
    expect(COMPACT_FRAME.label / DESKTOP_FRAME.label).toBeGreaterThan(ratio * 0.8);
  });

  /**
   * Items are CENTRED on their point, so an item at distance 0 hangs half its
   * width off the front cap of the band and onto the blue — which is where the
   * label, the widest item of all, would sit.
   */
  it("starts the item train clear of the band's front cap", () => {
    expect(CONTENT_START).toBeGreaterThan(250);
  });

  it("lays content flat enough to read, and drops it where the band turns end-on", () => {
    expect(tiltAngle(80)).toBeLessThan(50);
    expect(tiltAngle(-80)).toBeGreaterThan(-50);
    expect(tiltAngle(20)).toBe(20);
    expect(tiltOpacity(0)).toBe(1);
    expect(tiltOpacity(30)).toBe(1);
    expect(tiltOpacity(90)).toBe(0);
    expect(tiltOpacity(-90)).toBe(0);
  });

  it("ends the path below the viewBox so the tail dives into the next section", () => {
    const finalY = Number(RIBBON_PATH_D.trim().split(/\s+/).at(-1));
    expect(finalY).toBeGreaterThan(900);
  });

  it("starts the path left of the viewBox so the band is already crossing the edge", () => {
    const firstX = Number(RIBBON_PATH_D.trim().split(/\s+/)[1]);
    expect(firstX).toBeLessThan(0);
  });
});

describe("BrandRibbon — the render", () => {
  it("renders without SVG geometry and still names every brand", () => {
    render(<BrandRibbon />);
    for (const b of BRANDS) {
      expect(screen.getAllByText(b.label).length).toBeGreaterThan(0);
    }
    // Once per run on the band, plus once in the off-screen list.
    expect(screen.getAllByText("used by creators at:").length).toBeGreaterThan(1);
  });

  /**
   * The section above ends by flooding the viewport with the same blue, so a
   * drift between the two values shows as a full-width seam. Both must read
   * the one token, and the literal fallback must stay Klein.
   */
  it("paints the pinned FRAME the shared landing blue, falling back to Klein", () => {
    const { container } = render(<BrandRibbon />);
    const frame = container.querySelector("section > div");
    const style = frame?.getAttribute("style") ?? "";
    expect(style).toContain("--landing-blue");
    expect(style.toLowerCase()).toContain("#002fa7");
  });

  /**
   * ⛔ THE BLUE IS ON THE FRAME AND THE SECTION IS TRANSPARENT, AND SWAPPING
   * THEM BACK IS A REGRESSION. The section carries a negative top margin so it
   * overlaps the tail of the one above it; a background on the section would
   * therefore slide up over that section and wipe it out from the bottom. The
   * frame is what pins, so the frame is what may be opaque.
   */
  it("keeps the section itself transparent, and overlaps the section above", () => {
    const { container } = render(<BrandRibbon />);
    const style = container.querySelector("section")?.getAttribute("style") ?? "";
    expect(style).not.toContain("background");
    expect(style).toContain("margin-top");
    expect(style).toContain("100svh");
    expect(style).toContain("--nav-height");
  });

  /**
   * The frame's visibility is owned by the pin watcher, which paints nothing
   * until the frame has stopped moving.
   *
   * ⚠️ THE VALUE CANNOT BE ASSERTED HERE. jsdom gives every element a zero rect,
   * so `top <= nav-height` is true the moment the effect runs and the watcher
   * correctly reports "pinned" — there is no unpinned state to observe without
   * a layout engine. What this pins down is that the property is inline and
   * therefore under the watcher's control, not left to a stylesheet that would
   * make the approach visible again.
   */
  it("puts the frame's visibility under the pin watcher", () => {
    const { container } = render(<BrandRibbon />);
    const style = container.querySelector("section > div")?.getAttribute("style") ?? "";
    expect(style).toMatch(/opacity:\s*[01]/);
  });

  it("pins the band under the nav for the length of the track", () => {
    const { container } = render(<BrandRibbon />);
    const pinned = container.querySelector("section > div");
    expect(pinned?.className).toContain("sticky");
    expect(pinned?.className).toContain("top-[var(--nav-height)]");
  });

  it("feathers the band and leaves the content sharp", () => {
    const { container } = render(<BrandRibbon />);
    expect(container.querySelector("feGaussianBlur")).toBeTruthy();
    const band = container.querySelector("path[stroke='#FFFFFF']");
    expect(band?.parentElement?.getAttribute("filter")).toBe(
      "url(#brand-ribbon-feather)",
    );
    // The items live in a sibling group with no filter of their own.
    const image = container.querySelector("image");
    expect(image?.closest("g[filter]")).toBeNull();
  });
});

describe("BrandRibbon — the helix", () => {
  const frames = [
    ["desktop", DESKTOP_HELIX, 1440, 900] as const,
    ["compact", COMPACT_HELIX, 375, 812] as const,
  ];

  it.each(frames)("%s: the camera sits outside the cylinder", (_n, cfg) => {
    // p.z reaches +radius on the near pass; a camera at or inside that divides
    // by zero in the projection and the band explodes across the screen.
    expect(cfg.cameraDistance).toBeGreaterThan(cfg.radius * 1.2);
  });

  /**
   * ⛔ THE TWIST MUST NEVER TURN THE COPY OVER. A roll past π/2 starts showing
   * the strip's back, and past π every logo below that point renders upside
   * down — which is exactly what an accumulating roll did before this became a
   * sine. The amplitude is the whole guarantee.
   */
  it.each(frames)("%s: the roll never turns the band past its edge", (_n, cfg) => {
    expect(cfg.rollAmplitude).toBeGreaterThan(0);
    expect(cfg.rollAmplitude).toBeLessThan(Math.PI / 2);
  });

  it.each(frames)("%s: the loop spans the viewport width", (_n, cfg, vw) => {
    // Screen half-width of the loop is radius x scale, at z = 0 where w = 1.
    expect(cfg.radius * helixScale(vw, cfg)).toBeCloseTo(vw / 2, 6);
  });

  /**
   * The owner's two complaints about the descent, as numbers: *"it should come
   * from the top of the screen as the next section starts"* and, on the first
   * build, that the band was "cut off".
   */
  it.each(frames)("%s: enters from above and is gone by the end", (_n, cfg, vw, vh) => {
    const scale = helixScale(vw, cfg);
    const at = (p: number) => helixOffset(p, cfg, vh, scale);
    const span = cfg.turns * cfg.pitch;
    // World half-height of the frame, measured on the FAR side where one screen
    // pixel covers the most world.
    const farHalf =
      ((vh / 2) * ((cfg.cameraDistance + cfg.radius) / cfg.cameraDistance)) / scale;

    /**
     * ⛔ AT PROGRESS 0 THE BAND IS OFF THE TOP EDGE, NOT PEEKING IN. The
     * section pins ~840px BEFORE `scrollYProgress` leaves 0, and for that whole
     * window the sticky child is still rising with the page — so anything drawn
     * inside the frame at progress 0 enters at the BOTTOM and travels UP at
     * page speed. That is the owner's *"it looks like the banner starts from
     * the bottom but is going up"*, and this assertion is what stops it coming
     * back: the tail must be at or above the frame's top edge.
     */
    expect(at(0) - span).toBeCloseTo(farHalf, 6);
    // Progress 1: the head is at or below the bottom edge, so no band is left.
    expect(at(1)).toBeCloseTo(-farHalf, 6);
    // And it only ever goes down.
    expect(at(1)).toBeLessThan(at(0.5));
    expect(at(0.5)).toBeLessThan(at(0));
  });

  it.each(frames)("%s: the band outruns the frame at both ends", (_n, cfg, vw, vh) => {
    // The band must be longer than the travel it makes, or there is a stretch
    // of the track with no band in frame at all.
    const scale = helixScale(vw, cfg);
    expect(cfg.turns * cfg.pitch).toBeGreaterThan(vh / scale);
  });

  /** Back to front: alpha blending is only correct in this order. */
  it("draws the far half of the helix before the near half", () => {
    const segments = 64;
    const tOf = (i: number) => (i / segments) * Math.PI * 4;
    const idx = sortedSegmentIndices(segments, tOf);
    expect(idx).toHaveLength(segments * 6);
    const depthOf = (n: number) => Math.cos(tOf(idx[n * 6] / 2));
    for (let n = 1; n < segments; n++) {
      expect(depthOf(n)).toBeGreaterThanOrEqual(depthOf(n - 1) - 1e-9);
    }
  });

  /** jsdom has no 2D context; the atlas must decline, not throw. */
  it("returns no atlas rather than throwing where canvas has no 2D context", () => {
    expect(() =>
      drawRunAtlas([], BRANDS, "used by creators at:", DESKTOP_HELIX),
    ).not.toThrow();
  });
});
