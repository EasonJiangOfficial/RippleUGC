// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  crest,
  CRESTS,
  FLOOR,
  signal,
  TechnoScanLoader,
  travel,
} from "@/components/shadcn/techno-scan-loader"

/**
 * The wave packet is baked into a CSS keyframe at module load, so if signal()
 * drifts the animation silently changes shape with nothing else to catch it.
 * These four assertions pin the properties the design actually depends on.
 */
describe("techno-scan wave packet", () => {
  it("peaks at full brightness where the crest arrives", () => {
    expect(signal(0.16)).toBeCloseTo(1, 3)
  })

  it("has a real trough: half a carrier period after the crest it is at rest", () => {
    // WAVE_MS/2 = 150ms after the crest, at LOOP_MS 1400 -> 0.107 of a cycle.
    expect(signal(0.16 + 150 / 1400)).toBeCloseTo(FLOOR, 3)
  })

  it("carries a trailing crest at roughly half amplitude, not a second full ring", () => {
    const echo = signal(0.16 + 300 / 1400)
    expect(echo).toBeGreaterThan(0.55)
    expect(echo).toBeLessThan(0.75)
  })

  it("loops seamlessly", () => {
    expect(signal(0)).toBeCloseTo(signal(1), 6)
  })

  it("never goes fully dark, so the mark is never a blank slot", () => {
    for (let u = 0; u < 1; u += 0.005) expect(signal(u)).toBeGreaterThanOrEqual(FLOOR - 1e-9)
  })
})

describe("TechnoScanLoader API", () => {
  it("defaults to an inline LOADING status", () => {
    render(<TechnoScanLoader />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "LOADING")
  })

  it("hideLabel makes it decorative so it cannot poison a button's accessible name", () => {
    render(<TechnoScanLoader hideLabel />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("size changes the real layout box and the lattice resolution", () => {
    const { rerender } = render(<TechnoScanLoader size={18} hideLabel />)
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(3)
    rerender(<TechnoScanLoader size={96} hideLabel />)
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(9)
    expect(screen.getByTestId("ripple-scan")).toHaveStyle({ width: "96px", height: "96px" })
  })

  it("ships the reduced-motion guard in the markup, not only in JS", () => {
    const { container } = render(<TechnoScanLoader />)
    expect(container.querySelector("style")?.textContent).toContain(
      "@media (prefers-reduced-motion: reduce)"
    )
  })
})

/**
 * Gauntlet round 2 pinned the travelling front. The failure these guard against
 * is silent: if the radius stops moving the mark still renders, still animates
 * opacity, and still looks broadly right in a static screenshot — it just goes
 * back to being a brightness chase over fixed geometry, which is the exact
 * defect three critics independently named.
 */
describe("techno-scan travelling front", () => {
  it("is a packet, not a band: outside its travel window the front does not exist", () => {
    expect(crest(-0.01)).toBe(0)
    expect(crest(0)).toBe(0)
    expect(crest(1)).toBe(0)
    expect(crest(1.5)).toBe(0)
    expect(crest(0.5)).toBeGreaterThan(0.3)
  })

  it("loses amplitude as it spreads, so the front dies outward", () => {
    expect(crest(0.75)).toBeLessThan(crest(0.35))
  })

  it("never leaves a dead beat: some front is always visibly in flight", () => {
    // This is what CRESTS is tuned for. At 2 fronts the worst phase falls to
    // 0.119 and the mark visibly stalls at the handover.
    let dimmest = 1
    for (let u = 0; u < 1; u += 0.002) {
      let brightest = 0
      for (let k = 0; k < CRESTS; k++) brightest = Math.max(brightest, crest(travel(u + k / CRESTS)))
      dimmest = Math.min(dimmest, brightest)
    }
    expect(dimmest).toBeGreaterThan(0.5)
  })

  it("ships a radius keyframe, so the wave travels instead of only brightening", () => {
    const { container } = render(<TechnoScanLoader />)
    const css = container.querySelector("style")?.textContent ?? ""
    expect(css).toContain("@keyframes ts-crest-r")
    // born at the emitter (a per-element custom property) and dying at the rim
    expect(css).toContain("scale(var(--ts-r0))")
    expect(css).toContain("scale(1)")
  })

  it("renders one element per front, each with its own birth radius", () => {
    render(<TechnoScanLoader size={18} hideLabel />)
    const fronts = screen.getAllByTestId("ripple-front")
    expect(fronts).toHaveLength(CRESTS)
    for (const f of fronts) expect(f.style.getPropertyValue("--ts-r0")).not.toBe("")
  })
})
