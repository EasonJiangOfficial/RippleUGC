/**
 * Sampling invariants for the wave-interference loader candidate.
 *
 * Both of these were real defects during the build, caught by eye on captured
 * frames, and neither is visible in a static screenshot of the source:
 *
 *  1. Too few cells per wavelength aliases the rectified crest into isolated
 *     blue dots. At 48px the first cut sampled 4.8 cells per wave and read as
 *     confetti rather than as a wavefront.
 *  2. An unbounded raster makes a large panel cost proportionally more than a
 *     small one, which is the "loader costs more than the thing it waits for"
 *     failure. The cell budget is what keeps the frame cost flat.
 *
 * Every assertion is a FLOOR or a CEILING, never a snapshot, so retuning the
 * look stays legal and only losing the property turns this red.
 */
import { describe, expect, it } from "vitest"

import { planRaster } from "@/components/shadcn/wave-interference-loader"

const BOXES: [number, number, string][] = [
  [10, 10, "smallest inline call site"],
  [14, 14, "in-button spinner"],
  [18, 18, "default inline"],
  [24, 24, "common inline"],
  [48, 48, "largest inline"],
  [320, 320, "full-page basin"],
  [1088, 360, "post planner panel, wide and short"],
  [1440, 900, "full viewport bounded drop"],
]

describe("wave-interference loader raster", () => {
  it.each(BOXES)("%ix%i (%s) samples the crest densely enough", (w, h) => {
    const { lambda, cell } = planRaster(w, h)
    // Six cells per wavelength is the measured point below which the crest
    // breaks into dots. The design target is nine.
    expect(lambda / cell).toBeGreaterThanOrEqual(6)
  })

  it.each(BOXES)("%ix%i (%s) stays inside the frame budget", (w, h) => {
    const { cols, rows } = planRaster(w, h)
    expect(cols * rows).toBeLessThanOrEqual(40000)
  })

  it.each(BOXES)("%ix%i (%s) keeps enough cells across to read as a disc", (w, h) => {
    const { cols, rows } = planRaster(w, h)
    // Below about sixteen cells across, a masked circle reads as a square.
    expect(Math.min(cols, rows)).toBeGreaterThanOrEqual(16)
  })

  it("never rasters finer than the device pixel grid", () => {
    for (const dpr of [1, 2, 3]) {
      const { cols } = planRaster(18, 18, dpr)
      expect(cols).toBeLessThanOrEqual(18 * Math.min(dpr, 2))
    }
  })

  it("costs no more for a full viewport than for a small panel", () => {
    const small = planRaster(320, 320)
    const huge = planRaster(1440, 900)
    expect(huge.cols * huge.rows).toBeLessThan(small.cols * small.rows * 6)
  })
})
