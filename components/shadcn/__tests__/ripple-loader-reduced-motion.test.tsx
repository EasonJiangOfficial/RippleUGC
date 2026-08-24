// @vitest-environment jsdom
/**
 * E2 — a reduced-motion user must still SEE that something is loading.
 *
 * The old inline loader's reduced-motion branch dropped every animated element
 * and fell back to the text caption alone. With `hideLabel` — which every
 * migrated `Spinner` and every `Button isLoading` passes — that caption is
 * suppressed too, so the branch rendered a completely EMPTY span. Once the
 * media query resolved after mount, the page's only loading indicator vanished
 * and left a blank area (reproduced on the portfolio editor, whose
 * PortfolioEditView passes hideLabel). App-wide, not one page.
 *
 * "Reduce motion" means no motion, not no indicator, and not a worse picture.
 * The mark needs no separate fallback markup at all: reduce is a pure @media
 * rule that stops the animation, and every crest then falls back to its INLINE
 * --rp-p / --rp-s / opacity, which is one frozen instant of a real wave train
 * computed by the same amplitude()/radius()/strokeLerp() functions the
 * animation is baked from. That also means it is correct BEFORE hydration,
 * which a JS branch can never be.
 *
 * On the accessibility half of the review's claim, see the assertions at the
 * bottom: `hideLabel` deliberately keeps `aria-hidden`, because this loader is
 * mounted INSIDE controls that already carry their own accessible name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  amplitude,
  ANIMATED_CLASSES,
  BIRTH_FRAC,
  radius,
  RINGS,
  RippleLoader,
  strokeLerp,
} from "@/components/shadcn/ripple-loader"

function setReducedMotion(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => setReducedMotion(true))
afterEach(() => setReducedMotion(false))

describe("inline loader under prefers-reduced-motion", () => {
  it("renders a visible static indicator when the label is hidden", () => {
    render(<RippleLoader hideLabel />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")

    // The whole point: SOMETHING is painted — the full mark, not a stub.
    const still = screen.getByTestId("ripple-still")
    expect(loader).toContainElement(still)
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(RINGS)
  })

  it("is genuinely static: no element carries an inline animation of its own", () => {
    const { container } = render(<RippleLoader hideLabel />)
    // The looping animation comes from the SHARED classes, which the @media
    // rule below kills. Nothing may smuggle one back in inline, because an
    // inline animation-name would beat the class rule's own declaration.
    expect(container.querySelectorAll("[style*='animation-name']")).toHaveLength(0)
    expect(container.querySelectorAll("[style*='animation:']")).toHaveLength(0)
  })

  it("suppresses EVERY animated class it emits, in a media query that ships in the markup", () => {
    const { container } = render(<RippleLoader hideLabel />)
    const css = container.querySelector("style")?.textContent ?? ""
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
    for (const cls of ANIMATED_CLASSES) {
      expect(css).toContain(`.${cls}{animation:none !important`)
    }
    // Every class actually used in the markup must be one of the guarded ones,
    // so a new animated class cannot be added without joining the list.
    const used = new Set<string>()
    for (const el of Array.from(container.querySelectorAll("span[class]"))) {
      for (const c of el.className.split(/\s+/)) if (c.startsWith("rp-")) used.add(c)
    }
    expect(used.size).toBeGreaterThan(0)
    for (const c of used) expect(ANIMATED_CLASSES as readonly string[]).toContain(c)
  })

  it("the frozen frame is a REAL instant of the wave, not a hand-picked stub", () => {
    render(<RippleLoader hideLabel size={48} />)
    const rings = screen.getAllByTestId("ripple-crest")

    // Every ring's three frozen values are exactly what the physics gives at
    // that ring's own phase — computed here independently of the component.
    for (const ring of rings) {
      const p = Number(ring.style.getPropertyValue("--rp-p"))
      expect(p).toBeGreaterThan(0)
      expect(p).toBeLessThan(1)
      expect(Number(ring.style.opacity)).toBeCloseTo(amplitude(p), 2)
      expect(Number(ring.style.getPropertyValue("--rp-s"))).toBeCloseTo(strokeLerp(p), 2)
      // and its radius is inside the box, so nothing is drawn past the rim
      expect(radius(p)).toBeLessThanOrEqual(1)
    }

    // The three rings are one emission interval apart — a real train caught
    // mid-flight, not three copies of the same frame.
    const phases = rings.map((r) => Number(r.style.getPropertyValue("--rp-p")))
      .sort((a, b) => a - b)
    for (let i = 1; i < phases.length; i++) {
      expect(phases[i] - phases[i - 1]).toBeCloseTo(1 / RINGS, 2)
    }

    // …and the youngest crest is genuinely lit, so the slot is never blank.
    const inks = rings.map((r) => Number(r.style.opacity))
    expect(Math.max(...inks)).toBeGreaterThan(0.5)
    for (const ink of inks) {
      expect(ink).toBeGreaterThan(0)
      expect(ink).toBeLessThanOrEqual(1 + 1e-9)
    }
  })

  it("keeps the physics functions the still frame is derived from honest", () => {
    // If these drift, both the animation and this fallback change shape
    // silently — the keyframe is baked from them at module load.
    expect(amplitude(0)).toBe(0)
    expect(amplitude(1)).toBe(0)
    expect(amplitude(BIRTH_FRAC)).toBeGreaterThan(0.6)
    expect(amplitude(0.7)).toBeLessThan(amplitude(0.2))
    expect(radius(0) < radius(1)).toBe(true)
  })

  it("scales the static indicator with `size`, like the animated one", () => {
    render(<RippleLoader hideLabel size={36} />)
    expect(screen.getByTestId("ripple-still")).toHaveStyle({ width: "36px", height: "36px" })
  })

  it("uses currentColor when color='current' so it stays visible on any button", () => {
    const { container } = render(<RippleLoader hideLabel color="current" />)
    const still = container.querySelector<HTMLElement>('[data-testid="ripple-still"]')!
    // jsdom lower-cases the keyword when it reserializes the style attribute.
    expect(still.outerHTML).toMatch(/currentcolor/i)
  })

  it("renders the same static indicator alongside the caption when the label shows", () => {
    render(<RippleLoader label="LOADING" />)
    expect(screen.getByTestId("ripple-still")).not.toBeNull()
    expect(screen.getByText("LOADING")).not.toBeNull()
  })
})

describe("accessibility contract is unchanged by the fix", () => {
  it("keeps hideLabel out of the accessibility tree (it sits inside a named control)", () => {
    // NOT a defect: role=status + aria-label on a descendant of a <Button> is
    // pulled into that button's computed accessible name by the accname
    // "name from content" algorithm, turning "Remove" into "Loading Remove".
    // The surrounding control's own label is the accessible name; this glyph
    // is decorative. See components/shadcn/ripple-loader.tsx.
    render(<RippleLoader hideLabel />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("exposes role=status with the label when it stands alone", () => {
    render(<RippleLoader label="SAVING" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("role", "status")
    expect(loader).toHaveAttribute("aria-label", "SAVING")
  })
})

describe("without reduced motion nothing changes", () => {
  it("still renders the animated mark and no frozen fallback", () => {
    setReducedMotion(false)
    render(<RippleLoader hideLabel />)
    expect(screen.getByTestId("ripple-mark")).not.toBeNull()
    expect(screen.queryByTestId("ripple-still")).toBeNull()
  })
})
