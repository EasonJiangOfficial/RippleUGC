/**
 * COVER CROP — the sent cover must be the crop the creator saw.
 *
 * The feature exists because a creator could not adjust the still Instagram
 * shows: *"it pre cuts it when it inserts it into preview for Instagram"* /
 * *"for preview for insta I usually like to zoom up a little"*. The fix is
 * only a fix if the framing they set in the picker is the framing we publish,
 * so the load-bearing unit here is the AGREEMENT test: the CSS the preview is
 * drawn with and the pixel rectangle ffmpeg/sharp cuts are two projections of
 * one function, and this file pins that they cannot drift apart.
 */
import { describe, it, expect } from "vitest";
import {
  coverCropRect,
  coverStageStyle,
  panCoverCrop,
  parseCoverCrop,
  isNoCrop,
  coverCropTag,
  NO_CROP,
  COVER_ASPECT,
  MAX_COVER_ZOOM,
} from "@/lib/posts/cover-crop";

const PORTRAIT = { w: 1080, h: 1920 }; // a normal UGC clip: already 9:16
const LANDSCAPE = { w: 1920, h: 1080 };
const SQUARE = { w: 1000, h: 1000 };

describe("no crop means exactly the pre-feature framing", () => {
  it("treats z = 1 as no crop whatever x and y say", () => {
    expect(isNoCrop(null)).toBe(true);
    expect(isNoCrop(NO_CROP)).toBe(true);
    // At z = 1 one axis has zero slack and the other is the platform's own
    // centred fit, so a position cannot change the picture.
    expect(isNoCrop({ z: 1, x: 0, y: 1 })).toBe(true);
    expect(isNoCrop({ z: 1.2, x: 0.5, y: 0.5 })).toBe(false);
  });

  it("crops a 9:16 source to the WHOLE frame at z = 1 — an existing cover is untouched", () => {
    const rect = coverCropRect(PORTRAIT.w, PORTRAIT.h, NO_CROP);
    expect(rect).toEqual({ left: 0, top: 0, width: 1080, height: 1920 });
  });

  it("takes the platform's own centred fit from a landscape source at z = 1", () => {
    const rect = coverCropRect(LANDSCAPE.w, LANDSCAPE.h, NO_CROP);
    // 9:16 out of 1920x1080 is 607x1080, centred.
    expect(rect.height).toBe(1080);
    expect(rect.width).toBe(606);
    expect(rect.left).toBe(656);
    expect(rect.top).toBe(0);
  });
});

describe("zoom crops in, and never past the edge of the source", () => {
  it("halves the window at 2x", () => {
    const rect = coverCropRect(PORTRAIT.w, PORTRAIT.h, { z: 2, x: 0.5, y: 0.5 });
    expect(rect.width).toBe(540);
    expect(rect.height).toBe(960);
    expect(rect.left).toBe(270);
    expect(rect.top).toBe(480);
  });

  it("stays inside the source at every extreme of x, y and z", () => {
    for (const src of [PORTRAIT, LANDSCAPE, SQUARE]) {
      for (const z of [1, 1.37, 2, MAX_COVER_ZOOM]) {
        for (const x of [0, 0.5, 1]) {
          for (const y of [0, 0.5, 1]) {
            const r = coverCropRect(src.w, src.h, { z, x, y });
            expect(r.left).toBeGreaterThanOrEqual(0);
            expect(r.top).toBeGreaterThanOrEqual(0);
            expect(r.left + r.width).toBeLessThanOrEqual(src.w);
            expect(r.top + r.height).toBeLessThanOrEqual(src.h);
            // ffmpeg's croppers and scalers want even sides.
            expect(r.width % 2).toBe(0);
            expect(r.height % 2).toBe(0);
          }
        }
      }
    }
  });
});

describe("THE GUARANTEE: the preview and the render frame the same pixels", () => {
  /**
   * The picker draws a 9:16 box and puts the source in a stage sized
   * `widthPct` / `heightPct` at `leftPct` / `topPct`. The renderer cuts
   * `coverCropRect` out of the source. Those describe the same window, so the
   * window's share of the source must match either way — that is the whole
   * "what you saw is what we send" claim, checked rather than asserted in prose.
   */
  it("agrees on the window for every shape, zoom and position", () => {
    for (const src of [PORTRAIT, LANDSCAPE, SQUARE, { w: 1440, h: 1080 }]) {
      const aspect = src.w / src.h;
      for (const z of [1, 1.5, 2.75, MAX_COVER_ZOOM]) {
        for (const x of [0, 0.25, 0.5, 1]) {
          for (const y of [0, 0.4, 1]) {
            const crop = { z, x, y };
            const rect = coverCropRect(src.w, src.h, crop);
            const stage = coverStageStyle(aspect, crop);

            // The box is 100 units wide; the stage is `widthPct` units wide and
            // holds the whole source. So the box covers 100/widthPct of it.
            expect(rect.width / src.w).toBeCloseTo(100 / stage.widthPct, 2);
            expect(rect.height / src.h).toBeCloseTo(100 / stage.heightPct, 2);
            // And it starts where the stage was pushed off to the left/top.
            expect(rect.left / src.w).toBeCloseTo(
              -stage.leftPct / stage.widthPct,
              2,
            );
            expect(rect.top / src.h).toBeCloseTo(
              -stage.topPct / stage.heightPct,
              2,
            );
          }
        }
      }
    }
  });

  it("a 9:16 source at z = 1 fills the window exactly, with nothing to pan", () => {
    const stage = coverStageStyle(COVER_ASPECT, NO_CROP);
    expect(stage).toEqual({
      widthPct: 100,
      heightPct: 100,
      leftPct: -0,
      topPct: -0,
    });
  });
});

describe("dragging moves the window, and stops at the edges", () => {
  it("does nothing on an axis with no room to move", () => {
    // A 9:16 clip at z = 1 fills the 9:16 window: there is nothing to pan.
    const after = panCoverCrop(NO_CROP, COVER_ASPECT, 0.5, 0.5);
    expect(after).toEqual(NO_CROP);
  });

  it("pulling the picture right moves the window left", () => {
    const start = { z: 2, x: 0.5, y: 0.5 };
    const after = panCoverCrop(start, COVER_ASPECT, 0.1, 0);
    expect(after.x).toBeLessThan(0.5);
  });

  it("clamps at the edges instead of running off the picture", () => {
    const start = { z: 2, x: 0.5, y: 0.5 };
    expect(panCoverCrop(start, COVER_ASPECT, 10, 10)).toMatchObject({ x: 0, y: 0 });
    expect(panCoverCrop(start, COVER_ASPECT, -10, -10)).toMatchObject({ x: 1, y: 1 });
  });
});

describe("an untrusted crop is clamped, never trusted and never fatal", () => {
  it("reads null out of anything that is not three numbers", () => {
    for (const bad of [null, undefined, 4, "x", {}, { z: 2 }, { z: "2", x: 0, y: 0 }]) {
      expect(parseCoverCrop(bad)).toBeNull();
    }
    expect(parseCoverCrop({ z: NaN, x: 0.5, y: 0.5 })).toBeNull();
  });

  it("clamps rather than rejects, so a rounding overshoot still saves", () => {
    expect(parseCoverCrop({ z: 99, x: -3, y: 4 })).toEqual({
      z: MAX_COVER_ZOOM,
      x: 0,
      y: 1,
    });
    expect(parseCoverCrop({ z: 0.2, x: 0.3, y: 0.7 })).toEqual({
      z: 1,
      x: 0.3,
      y: 0.7,
    });
  });
});

describe("the rendered cover's key is derived from the crop", () => {
  it("gives two different framings two different keys — a stale render can't win", () => {
    const a = coverCropTag(1000, { z: 2, x: 0.5, y: 0.5 });
    const b = coverCropTag(1000, { z: 2, x: 0.4, y: 0.5 });
    expect(a).not.toBe(b);
  });

  it("gives the same framing the same key, so a retry is free", () => {
    expect(coverCropTag(1000, { z: 2, x: 0.5, y: 0.5 })).toBe(
      coverCropTag(1000, { z: 2, x: 0.5, y: 0.5 }),
    );
  });
});
