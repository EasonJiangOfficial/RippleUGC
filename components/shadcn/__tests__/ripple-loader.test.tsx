// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  ANIMATED_CLASSES,
  CRESTS,
  FLOOR,
  LOOP_MS,
  PANEL_PX,
  ringCount,
  RippleLoader,
} from "@/components/shadcn/ripple-loader"
import {
  __resetRippleOverlayForTests,
  RO_RELEASE_GRACE_MS,
  RO_REVEAL_MS,
  RO_REVEAL_READY_MS,
} from "@/components/shadcn/ripple-overlay"

/**
 * Override window.matchMedia so `(prefers-reduced-motion: reduce)` reports the
 * given value. The setup file installs a matches:false stub; these tests swap
 * it per-case and restore afterwards.
 */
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

const bodyOverlay = () =>
  document.querySelector<HTMLElement>('[data-testid="ripple-overlay"]')

beforeEach(() => {
  setReducedMotion(false)
})

afterEach(() => {
  __resetRippleOverlayForTests()
  setReducedMotion(false)
  vi.useRealTimers()
})

describe("RippleLoader — managed full-screen drop (the Suspense-yank fix)", () => {
  it("renders a plain in-tree veil and mounts the body overlay", () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "drop")
    expect(loader).toHaveAttribute("data-managed", "true")
    expect(loader).toHaveAttribute("role", "status")

    expect(bodyOverlay()).not.toBeNull()
    // The animation lives in the OVERLAY (v5: lit-water canvas over the
    // veil), not the yankable React tree.
    expect(loader.querySelector('[data-testid="rlo-canvas"]')).toBeNull()
    expect(bodyOverlay()!.querySelector('[data-testid="rlo-canvas"]')).not.toBeNull()
    expect(bodyOverlay()!.querySelector('[data-testid="rlo-veil"]')).not.toBeNull()
  })

  it("SURVIVES unmount: the overlay outlives the component and completes the reveal on its own", () => {
    vi.useFakeTimers()
    const { unmount } = render(<RippleLoader variant="drop" />)
    vi.advanceTimersByTime(200)

    unmount() // Suspense resolved — the fallback is yanked mid-droplet

    // The water does NOT vanish with the component…
    expect(screen.queryByTestId("ripple-loader")).toBeNull()
    expect(bodyOverlay()).not.toBeNull()
    expect(bodyOverlay()!.dataset.phase).toBe("running")

    // …it plays to the reveal checkpoint, wipes open, then removes itself.
    vi.advanceTimersByTime(RO_REVEAL_READY_MS - 200 + RO_RELEASE_GRACE_MS)
    expect(bodyOverlay()!.dataset.phase).toBe("revealing")
    vi.advanceTimersByTime(RO_REVEAL_MS)
    expect(bodyOverlay()).toBeNull()
  })

  it("two managed loaders in a route transition share ONE overlay and only the last unmount releases it", () => {
    vi.useFakeTimers()
    const first = render(<RippleLoader variant="drop" />)
    const second = render(<RippleLoader variant="drop" />)
    expect(document.querySelectorAll('[data-testid="ripple-overlay"]')).toHaveLength(1)

    const surface = bodyOverlay()
    first.unmount()
    vi.advanceTimersByTime(20_000)
    // Same surface — a refcount bug would wipe + recreate it (visible strobe).
    expect(bodyOverlay()).toBe(surface)
    expect(bodyOverlay()!.dataset.phase).toBe("running")

    second.unmount()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS + RO_REVEAL_MS + 1)
    expect(bodyOverlay()).toBeNull()
  })

  it("managed + reduced motion: overlay renders the reduced veil, no choreography", () => {
    vi.useFakeTimers()
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    expect(bodyOverlay()!.dataset.phase).toBe("reduced")
    expect(bodyOverlay()!.querySelector('[data-testid="rlo-canvas"]')).toBeNull()
  })
})

describe("RippleLoader — bounded drop (in-container previews and section gates)", () => {
  it('className="absolute" opts into bounded mode: the mark renders in-tree, NO body overlay', () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="drop" className="absolute" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-managed", "false")
    expect(bodyOverlay()).toBeNull()

    // The panel mark is the SAME instrument as the inline one, at panel size.
    const mark = screen.getByTestId("ripple-scan")
    expect(mark).toHaveStyle({ width: `${PANEL_PX}px`, height: `${PANEL_PX}px` })
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(ringCount(PANEL_PX))
    expect(screen.getAllByTestId("ripple-front")).toHaveLength(CRESTS)
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-still")).toBeNull()
    expect(screen.getByText("LOADING")).toBeInTheDocument()
  })

  it("bounded mode is PURE CSS — it schedules zero timers", () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="drop" className="absolute" />)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("an explicit bounded prop wins over the className heuristic", () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="drop" bounded />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-managed", "false")
    expect(bodyOverlay()).toBeNull()
    expect(screen.getByTestId("ripple-scan")).toBeInTheDocument()
  })

  it("the lattice spreads geometrically: outer rings are dimmer and wider than inner ones", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    const rings = screen.getAllByTestId("ripple-crest")
    const widths = rings.map((r) => parseFloat(r.style.width))
    for (let i = 1; i < rings.length; i++) {
      // strictly outward…
      expect(widths[i]).toBeGreaterThan(widths[i - 1])
      // …and every ring's ink is a token mix, never a hardcoded colour
      expect(rings[i].style.borderColor).toContain("color-mix")
      expect(rings[i].style.borderColor).toContain("var(--color-primary)")
    }
  })

  it("each front carries its own birth radius and a NEGATIVE delay, so one is always in flight", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    const fronts = screen.getAllByTestId("ripple-front")
    expect(fronts).toHaveLength(CRESTS)
    const delays = fronts.map((f) => parseFloat(f.style.animationDelay))
    for (const f of fronts) {
      expect(parseFloat(f.style.getPropertyValue("--ts-r0"))).toBeGreaterThan(0)
      expect(parseFloat(f.style.getPropertyValue("--ts-r0"))).toBeLessThan(1)
    }
    // Evenly spaced around the loop, each already advanced by its own share.
    expect(delays).toEqual(
      Array.from({ length: CRESTS }, (_, i) => 0 - Math.round((i / CRESTS) * LOOP_MS) || 0)
    )
  })

  it("bounded + reduced motion: the SAME mark, frozen — reduce means no motion, not no indicator", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" className="absolute" />)
    // The picture survives…
    expect(screen.getByTestId("ripple-still")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(ringCount(PANEL_PX))
    expect(screen.getAllByTestId("ripple-front")).toHaveLength(CRESTS)
    expect(screen.queryByTestId("ripple-scan")).toBeNull()
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    expect(bodyOverlay()).toBeNull()
    // …and it is a REAL frozen instant of the packet, not a blank stub.
    const inks = screen
      .getAllByTestId("ripple-crest")
      .map((r) => Number(r.style.opacity))
    expect(Math.max(...inks)).toBeGreaterThan(FLOOR)
  })
})

describe("RippleLoader — inline variant (the same mark, at inline size)", () => {
  it("renders the lattice, the fronts, the emitter node and a LOADING label, no overlay machinery", () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "inline")
    expect(screen.getByTestId("ripple-scan")).toHaveStyle({ width: "18px", height: "18px" })
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(ringCount(18))
    expect(screen.getAllByTestId("ripple-front")).toHaveLength(CRESTS)
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(bodyOverlay()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("inline and the bounded drop are ONE animation: identical element vocabulary and stylesheet", () => {
    const inline = render(<RippleLoader variant="inline" />)
    const inlineCss = inline.container.querySelector("style")!.textContent
    const inlineClasses = Array.from(
      inline.container.querySelectorAll("[data-testid='ripple-crest'],[data-testid='ripple-front']")
    ).map((el) => el.className.split(" ")[0])
    inline.unmount()

    const drop = render(<RippleLoader variant="drop" className="absolute" />)
    const dropCss = drop.container.querySelector("style")!.textContent
    const dropClasses = Array.from(
      drop.container.querySelectorAll("[data-testid='ripple-crest'],[data-testid='ripple-front']")
    ).map((el) => el.className.split(" ")[0])

    expect(inlineCss).toBe(dropCss)
    expect(new Set(inlineClasses)).toEqual(new Set(dropClasses))
  })

  it("every animated element runs off the SAME shared loop, infinitely", () => {
    const { container } = render(<RippleLoader variant="inline" />)
    const css = container.querySelector("style")!.textContent ?? ""
    // One period for the lattice and one for the fronts, and they are equal —
    // the ring that lights has to be the ring the crest is passing.
    expect(css).toContain(`animation-duration:${LOOP_MS}ms;`)
    expect(css).toContain(`animation-duration:${LOOP_MS}ms,${LOOP_MS}ms;`)
    expect(css).toContain("animation-iteration-count:infinite;")
    expect(css).toContain("animation-iteration-count:infinite,infinite;")
    // Linear, not eased: an eased loop pulses like a heartbeat and reads as an
    // alarm rather than as "working".
    expect(css).toContain("animation-timing-function:linear;")
  })

  it("inline + reduced motion freezes the mark instead of emptying the slot", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-still")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-scan")).toBeNull()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(ringCount(18))
  })

  it("hideLabel omits the visible text caption AND becomes aria-hidden (decorative)", () => {
    render(<RippleLoader variant="inline" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).toBeNull()
    const loader = screen.getByTestId("ripple-loader")
    // role="status" + aria-label would leak "SAVING" into the accessible name
    // of whatever control this icon sits inside (e.g. a <Button>'s own
    // visible label) via the accname "name from content" algorithm — this is
    // the exact bug that turned a "Remove" button into "Loading Remove".
    // hideLabel means the SURROUNDING control already has the accessible
    // name, so this icon must be purely decorative instead.
    expect(loader).not.toHaveAttribute("aria-label")
    expect(loader).not.toHaveAttribute("role")
    expect(loader).toHaveAttribute("aria-hidden", "true")
    // the mark still renders — only the caption/labelling is gone
    expect(screen.getByTestId("ripple-scan")).toBeInTheDocument()
  })

  it("without hideLabel, the loader keeps role=status + aria-label for standalone use", () => {
    render(<RippleLoader variant="inline" label="SAVING" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("role", "status")
    expect(loader).toHaveAttribute("aria-label", "SAVING")
    expect(loader).not.toHaveAttribute("aria-hidden")
  })

  it("hideLabel + reduced motion also omits the caption but keeps the mark", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).toBeNull()
    expect(screen.getByTestId("ripple-still")).toBeInTheDocument()
  })

  it('color="current" uses currentColor instead of the brand primary (Button contrast)', () => {
    render(<RippleLoader variant="inline" color="current" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader.className).toContain("text-current")
    expect(loader.className).not.toContain("text-[color:var(--color-primary)]")
    expect(screen.getByTestId("ripple-drop").style.background).toMatch(/currentcolor/i)
    for (const front of screen.getAllByTestId("ripple-front")) {
      expect(front.style.borderColor).toMatch(/currentcolor/i)
    }
    for (const ring of screen.getAllByTestId("ripple-crest")) {
      expect(ring.style.borderColor).toMatch(/currentcolor/i)
    }
  })

  it('color defaults to "primary" (every existing standalone call site is unaffected)', () => {
    render(<RippleLoader variant="inline" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader.className).toContain("text-[color:var(--color-primary)]")
    expect(screen.getByTestId("ripple-drop").style.background).toContain("var(--color-primary)")
  })

  it("size is a REAL layout box, not a transform — 48px reserves 48px", () => {
    render(<RippleLoader variant="inline" size={48} />)
    const mark = screen.getByTestId("ripple-scan")
    expect(mark).toHaveStyle({ width: "48px", height: "48px" })
    expect(mark.style.transform).toBe("")
  })

  it("size re-resolves the lattice instead of shrinking a nine-ring smudge", () => {
    // 12px and 14px are ~100 of the call sites. A scaled-down 96px mark would
    // put nine hairlines inside a 6px radius and read as a dot.
    const small = render(<RippleLoader variant="inline" size={12} hideLabel />)
    expect(small.container.querySelectorAll('[data-testid="ripple-crest"]')).toHaveLength(2)
    small.unmount()

    const big = render(<RippleLoader variant="inline" size={96} hideLabel />)
    expect(big.container.querySelectorAll('[data-testid="ripple-crest"]')).toHaveLength(9)
  })
})

describe("RippleLoader — labels and reduced-motion suppression", () => {
  it("honours a custom label in both variants", () => {
    const { unmount } = render(<RippleLoader variant="inline" label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
    unmount()

    render(<RippleLoader variant="drop" label="SYNCING" className="absolute" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-label", "SYNCING")
    expect(screen.getByText("SYNCING")).toBeInTheDocument()
  })

  it("ships the prefers-reduced-motion rule in the markup, so it holds BEFORE hydration", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    const css =
      screen.getByTestId("ripple-loader").querySelector("style")?.textContent ?? ""
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
    // every animated class this component emits must be named in that block
    for (const cls of ANIMATED_CLASSES) {
      expect(css).toContain(`.${cls}{animation:none !important`)
    }
  })

  it("never ships the banned animate-spin idiom or a rotation keyframe", () => {
    const { container } = render(<RippleLoader variant="inline" />)
    const css = container.querySelector("style")?.textContent ?? ""
    expect(container.querySelector(".animate-spin")).toBeNull()
    expect(css).not.toMatch(/animate-spin/)
    expect(css).not.toMatch(/rotate\(/)
  })
})
