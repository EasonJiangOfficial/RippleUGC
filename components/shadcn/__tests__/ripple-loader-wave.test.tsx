// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  amplitude,
  BIRTH_FRAC,
  EMIT_MS,
  LOOP_MS,
  PEAK,
  R0,
  radius,
  RINGS,
  RippleLoader,
  strokeLerp,
  strokePx,
} from "@/components/shadcn/ripple-loader"

/**
 * The wave is baked into a CSS keyframe at module load, so if amplitude(),
 * radius() or strokeLerp() drift the animation silently changes shape with
 * nothing else to catch it. These assertions pin the properties the design
 * actually depends on — and each one is a PHYSICAL claim, so a change that
 * breaks one is a change that stops the mark reading as water.
 */
describe("RippleLoader — the crest's radius", () => {
  it("starts at the drop's own footprint, not at a mathematical point", () => {
    expect(radius(0)).toBeCloseTo(R0, 6)
    expect(R0).toBeGreaterThan(0.05)
  })

  it("reaches the rim exactly as the crest dies", () => {
    expect(radius(1)).toBeCloseTo(1, 6)
  })

  it("is LINEAR in time — constant wave speed, the reason a ripple is a ripple", () => {
    const v = radius(0.5) - radius(0.25)
    expect(radius(0.75) - radius(0.5)).toBeCloseTo(v, 9)
    expect(radius(0.25) - radius(0)).toBeCloseTo(v, 9)
  })
})

describe("RippleLoader — the crest's amplitude", () => {
  it("is a packet, not a band: outside its life the crest does not exist", () => {
    expect(amplitude(-0.01)).toBe(0)
    expect(amplitude(0)).toBe(0)
    expect(amplitude(1)).toBe(0)
    expect(amplitude(1.5)).toBe(0)
  })

  it("peaks the instant the impact ramp finishes, and never again", () => {
    // A drop lands abruptly: the crest is at full height within BIRTH_FRAC of
    // its life. PEAK is RippleField's own crest alpha (0.92); the damping has
    // already taken a little off it by the time the ramp completes.
    const peak = amplitude(BIRTH_FRAC)
    expect(peak).toBeLessThanOrEqual(PEAK)
    expect(peak).toBeGreaterThan(PEAK * 0.75)
    for (let p = 0; p <= 1; p += 0.005) {
      expect(amplitude(p)).toBeLessThanOrEqual(peak + 1e-9)
    }
  })

  it("decays monotonically once it is born — energy only ever leaves", () => {
    let prev = amplitude(BIRTH_FRAC)
    for (let p = BIRTH_FRAC + 0.01; p < 1; p += 0.01) {
      const a = amplitude(p)
      expect(a).toBeLessThanOrEqual(prev + 1e-9)
      prev = a
    }
  })

  it("falls faster than 1/r alone: spreading AND viscosity, not one of them", () => {
    // Pure geometric spreading would put the half-travel crest at
    // 1/sqrt(radius(0.5)/R0) of its birth height. Real water is quieter than
    // that, because it also loses energy to itself.
    const spreadingOnly = PEAK / Math.sqrt(radius(0.5) / R0)
    expect(amplitude(0.5)).toBeLessThan(spreadingOnly * 0.75)
  })

  it("is a genuinely damped TRAIN: the older crest has lost most of its height", () => {
    // The live crests are one emission interval apart. If the older one is not
    // much quieter than the new one, two rings read as a fixed pair of circles
    // rather than as a wave leaving a disturbance behind.
    const first = amplitude(BIRTH_FRAC)
    const second = amplitude(BIRTH_FRAC + 1 / RINGS)
    expect(second).toBeGreaterThan(0)
    expect(second).toBeLessThan(first * 0.45)
    // …and there is no third: a crest is dead before its second successor
    // lands, which is what keeps at most two circles on screen at once.
    expect(amplitude(BIRTH_FRAC + 2 / RINGS)).toBe(0)
  })

  it("never goes blank: a crest is always on screen, and the beat is the drip", () => {
    let dimmest = 1
    for (let u = 0; u < 1; u += 0.002) {
      let brightest = 0
      for (let k = 0; k < RINGS; k++) {
        const p = (u + k / RINGS) % 1
        brightest = Math.max(brightest, amplitude(p))
      }
      dimmest = Math.min(dimmest, brightest)
    }
    // The dimmest phase is the moment before a drop lands, when the surviving
    // crest is half-way out. It is quiet, not blank — and that rise-and-fall
    // IS the drip, which is the point. What must never happen is an empty box.
    expect(dimmest).toBeGreaterThan(0.2)
  })
})

describe("RippleLoader — the crest's stroke", () => {
  it("thins as the ring grows, by the same spreading factor as the amplitude", () => {
    expect(strokeLerp(0)).toBeCloseTo(0, 6)
    expect(strokeLerp(1)).toBeCloseTo(1, 6)
    for (let p = 0.05; p <= 1; p += 0.05) {
      expect(strokeLerp(p)).toBeGreaterThan(strokeLerp(p - 0.05))
    }
  })

  it("is thick enough at birth to be the drop's footprint at every size", () => {
    for (const px of [12, 14, 16, 18, 24, 32, 48, 64, 96]) {
      const { birth, rim } = strokePx(px)
      // a newborn crest of diameter R0*px is fully inked by its own stroke
      expect(2 * birth).toBeGreaterThanOrEqual(R0 * px)
      // and the mature ring is a hairline that still survives at 12px
      expect(rim).toBeGreaterThanOrEqual(1)
      expect(rim).toBeLessThan(birth)
    }
  })
})

describe("RippleLoader — cadence", () => {
  it("emits exactly RINGS crests per life, so RINGS are alive at once", () => {
    expect(EMIT_MS * RINGS).toBe(LOOP_MS)
    // At most two concurrent circles. Three photographed as a bullseye.
    expect(RINGS).toBe(2)
  })

  it("is unhurried: a drop lands no more often than about once a second", () => {
    expect(EMIT_MS).toBeGreaterThan(600)
  })
})

describe("RippleLoader — public API surface", () => {
  it("defaults to an inline LOADING status", () => {
    render(<RippleLoader />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "LOADING")
  })

  it("hideLabel makes it decorative so it cannot poison a button's accessible name", () => {
    render(<RippleLoader hideLabel />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("size changes the real layout box", () => {
    const { rerender } = render(<RippleLoader size={18} hideLabel />)
    expect(screen.getByTestId("ripple-mark")).toHaveStyle({ width: "18px", height: "18px" })
    rerender(<RippleLoader size={96} hideLabel />)
    expect(screen.getByTestId("ripple-mark")).toHaveStyle({ width: "96px", height: "96px" })
  })

  it("ships the reduced-motion guard in the markup, not only in JS", () => {
    const { container } = render(<RippleLoader />)
    expect(container.querySelector("style")?.textContent).toContain(
      "@media (prefers-reduced-motion: reduce)"
    )
  })
})
