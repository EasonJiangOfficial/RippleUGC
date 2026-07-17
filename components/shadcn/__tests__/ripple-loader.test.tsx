// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"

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

afterEach(() => {
  setReducedMotion(false)
  vi.useRealTimers()
})

// Timeline constants mirrored from the component (owner spec 2026-07-17).
const IMPACT_MS = 500
const RING_STAGGER_MS = 140
const REVEAL_AT_MS = 1500
const REVEAL_DONE_MS = 1950
const REPLAY_HOLD_MS = 600
const REPLAY_FADE_IN_MS = 500

describe("RippleLoader — one-shot water-drop reveal (drop variant)", () => {
  it("renders the full choreography cast: droplet, splash rebound, sheen, five wave fronts", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "drop")
    expect(loader).toHaveAttribute("data-reduced", "false")
    expect(loader).toHaveAttribute("role", "status")

    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-rebound")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-sheen")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(5)
    // The motionless fallback must NOT be present when motion is allowed.
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("wave fronts and sheen are sized to reach past the screen edge (165vmax)", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.style.width).toBe("165vmax")
      expect(ring.style.height).toBe("165vmax")
    }
    const sheen = screen.getByTestId("ripple-sheen")
    expect(sheen.style.width).toBe("165vmax")
    expect(sheen.style.height).toBe("165vmax")
  })

  it("nothing disturbs the water before impact: every ripple element waits for the drop to land", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    // Wave fronts fire AT or AFTER impact, staggered, and run exactly once —
    // this is a one-shot reveal, not a loop. A negative delay here would mean
    // rings visible before the droplet lands (spec violation).
    screen.getAllByTestId("ripple-ring").forEach((ring, i) => {
      expect(ring.style.animationName).toBe("rl-wavefront")
      expect(parseFloat(ring.style.animationDelay)).toBe(IMPACT_MS + i * RING_STAGGER_MS)
      expect(ring.style.animationIterationCount).toBe("1")
    })
    const sheen = screen.getByTestId("ripple-sheen")
    expect(parseFloat(sheen.style.animationDelay)).toBe(IMPACT_MS)
    expect(sheen.style.animationIterationCount).toBe("1")
    // The rebound droplet pops only after the splash begins.
    const rebound = screen.getByTestId("ripple-rebound")
    expect(parseFloat(rebound.style.animationDelay)).toBeGreaterThanOrEqual(IMPACT_MS)
  })

  it("wave fronts are feathered gradient bands (water ridges), not hard outlines", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.style.background).toContain("radial-gradient")
      // No border-based ring — the border approach reads as a drawn circle.
      expect(ring.style.borderWidth || "").toBe("")
    }
  })

  it("reveals the page: overlay opacity drops to 0 only after REVEAL_AT_MS, not before", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const cycleEl = () => screen.getByTestId("ripple-drop-cycle")
    // Mid-ripple: still fully opaque — the white must NOT start fading while
    // the rings are only part-way out.
    act(() => {
      vi.advanceTimersByTime(REVEAL_AT_MS - 100)
    })
    expect(cycleEl().getAttribute("data-phase")).toBe("running")
    expect(cycleEl().style.opacity).toBe("1")

    act(() => {
      vi.advanceTimersByTime(200) // now past REVEAL_AT_MS
    })
    expect(cycleEl().getAttribute("data-phase")).toBe("revealed")
    expect(cycleEl().style.opacity).toBe("0")
  })

  it("replays only after the reveal has FULLY completed plus the hold — never mid-fade (anti-strobe)", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const cycleEl = () => screen.getByTestId("ripple-drop-cycle")

    // During the fade and through the post-reveal hold: still revealed,
    // opacity stays 0 — no replay may re-whiten the screen in this window.
    act(() => {
      vi.advanceTimersByTime(REVEAL_DONE_MS + REPLAY_HOLD_MS - 50)
    })
    expect(cycleEl().getAttribute("data-phase")).toBe("revealed")
    expect(cycleEl().style.opacity).toBe("0")

    // Then the white refills (its own gentle fade-back)…
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(cycleEl().getAttribute("data-phase")).toBe("refilling")
    expect(cycleEl().style.opacity).toBe("1")

    // …and only after the refill completes does the next cycle's droplet fall.
    act(() => {
      vi.advanceTimersByTime(REPLAY_FADE_IN_MS)
    })
    expect(cycleEl().getAttribute("data-phase")).toBe("running")
  })

  it("cleans up every pending timer on unmount", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    const { unmount } = render(<RippleLoader variant="drop" />)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("honours a custom label in both variants", () => {
    setReducedMotion(false)
    const { unmount } = render(<RippleLoader variant="inline" label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
    unmount()

    render(<RippleLoader variant="drop" label="SYNCING" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-label", "SYNCING")
  })
})

describe("RippleLoader — inline variant (steady mini pulse)", () => {
  it("renders two looping rings and a LOADING label, no overlay machinery", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "inline")
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(2)
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop-cycle")).toBeNull()
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("schedules zero timers — the mini loop is pure CSS", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="inline" />)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("RippleLoader — prefers-reduced-motion", () => {
  it("drop variant skips droplet, rebound, sheen, and rings entirely — plain fade only", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    expect(screen.queryByTestId("ripple-rebound")).toBeNull()
    expect(screen.queryByTestId("ripple-sheen")).toBeNull()
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
  })

  it("drop variant schedules NO reveal/replay timers when reduced — no hidden cycling", () => {
    vi.useFakeTimers()
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)
    // The reduced effect resolves via matchMedia synchronously in the mount
    // effect; after that no choreography timers may exist.
    expect(vi.getTimerCount()).toBe(0)
  })

  it("inline variant swaps to a motionless fade fallback with no rings", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" />)

    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
  })
})

describe("RippleLoader — pre-hydration reduced-motion CSS suppression", () => {
  // usePrefersReducedMotion starts false and only resolves post-mount, so SSR /
  // the first client paint renders animated elements even for reduced-motion
  // users. A CSS @media (prefers-reduced-motion: reduce) branch must suppress
  // them from the markup regardless of the JS state — verified with JS FULL
  // motion here.
  it("every animated element (drop, rebound, sheen, rings) carries the .rl-motion suppression class", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.className).toContain("rl-motion")
    }
    expect(screen.getByTestId("ripple-drop").className).toContain("rl-motion")
    expect(screen.getByTestId("ripple-rebound").className).toContain("rl-motion")
    expect(screen.getByTestId("ripple-sheen").className).toContain("rl-motion")
  })

  it("ships the prefers-reduced-motion @media rule that disables .rl-motion animation", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const styleEl = screen.getByTestId("ripple-loader").querySelector("style")
    expect(styleEl).not.toBeNull()
    const css = styleEl?.textContent ?? ""
    expect(css).toContain("prefers-reduced-motion: reduce")
    expect(css).toContain(".rl-motion")
    expect(css).toContain("animation: none !important")
  })

  it("also suppresses the inline variant's animated elements", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="inline" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.className).toContain("rl-motion")
    }
    expect(screen.getByTestId("ripple-drop").className).toContain("rl-motion")
    const css =
      screen.getByTestId("ripple-loader").querySelector("style")?.textContent ?? ""
    expect(css).toContain("prefers-reduced-motion: reduce")
  })
})
