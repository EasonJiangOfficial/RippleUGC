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
 * The techno-scan mark needs no separate fallback markup at all: reduce is a
 * pure @media rule that stops the animation, and every element then falls back
 * to its INLINE opacity/transform, which is one frozen instant of a real wave
 * packet computed by the same signal()/crest() functions the animation uses.
 * That also means it is correct BEFORE hydration, which a JS branch can never
 * be.
 *
 * On the accessibility half of the review's claim, see the assertions at the
 * bottom: `hideLabel` deliberately keeps `aria-hidden`, because this loader is
 * mounted INSIDE controls that already carry their own accessible name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  ANIMATED_CLASSES,
  crest,
  CRESTS,
  FLOOR,
  ringCount,
  RippleLoader,
  signal,
  travel,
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
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(ringCount(18))
    expect(screen.getAllByTestId("ripple-front")).toHaveLength(CRESTS)
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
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
      for (const c of el.className.split(/\s+/)) if (c.startsWith("ts-")) used.add(c)
    }
    expect(used.size).toBeGreaterThan(0)
    for (const c of used) expect(ANIMATED_CLASSES as readonly string[]).toContain(c)
  })

  it("the frozen frame is a REAL instant of the packet, not a hand-picked stub", () => {
    render(<RippleLoader hideLabel size={48} />)
    const ringInk = screen.getAllByTestId("ripple-crest").map((r) => Number(r.style.opacity))
    // Every ring sits on the physical curve: at or above the resting floor,
    // never above full ink, and at least one is genuinely lit.
    for (const ink of ringInk) {
      expect(ink).toBeGreaterThanOrEqual(FLOOR - 1e-9)
      expect(ink).toBeLessThanOrEqual(1 + 1e-9)
    }
    expect(Math.max(...ringInk)).toBeGreaterThan(FLOOR)
    // …and at least one front is caught mid-travel, so the still shows a wave
    // in flight rather than an empty lattice.
    const fronts = screen.getAllByTestId("ripple-front")
    const scales = fronts.map((f) => parseFloat(f.style.transform.replace(/[^0-9.]/g, "")))
    expect(Math.min(...scales)).toBeGreaterThan(0)
    expect(Math.max(...scales)).toBeLessThanOrEqual(1)
    expect(fronts.some((f) => Number(f.style.opacity) > 0.1)).toBe(true)
  })

  it("keeps the physics functions the still frame is derived from honest", () => {
    // The still frame is signal()/crest() evaluated at one phase. If those
    // drift, both the animation and this fallback change shape silently.
    expect(signal(0.16)).toBeCloseTo(1, 3)
    expect(crest(travel(0.16))).toBe(0)
    expect(crest(0.5)).toBeGreaterThan(0.3)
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
    expect(screen.getByTestId("ripple-scan")).not.toBeNull()
    expect(screen.queryByTestId("ripple-still")).toBeNull()
  })
})
