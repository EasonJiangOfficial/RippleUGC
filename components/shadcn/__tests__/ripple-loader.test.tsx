// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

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

describe("RippleLoader — full-motion (steady-state emanation)", () => {
  it("drop variant renders four rings, the droplet core, and the ambient glow", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "drop")
    expect(loader).toHaveAttribute("data-reduced", "false")
    expect(loader).toHaveAttribute("role", "status")

    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(4)
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-glow")).toBeInTheDocument()
    // The motionless fallback must NOT be present when motion is allowed.
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("rings are sized to cover the viewport from center (165vmax)", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.style.width).toBe("165vmax")
      expect(ring.style.height).toBe("165vmax")
    }
  })

  it("rings run infinitely with evenly staggered NEGATIVE delays (steady state from first paint)", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const rings = screen.getAllByTestId("ripple-ring")
    rings.forEach((ring, i) => {
      expect(ring.style.animationName).toBe("rl-ring")
      expect(ring.style.animationIterationCount).toBe("infinite")
      // 0ms, -600ms, -1200ms, -1800ms: the surface is already mid-ripple at
      // mount and a new ring is emitted every 600ms with no bunching. A
      // positive delay here would regress to "blank screen, then rings".
      expect(parseFloat(ring.style.animationDelay) + i * 600).toBe(0)
      if (i > 0) {
        expect(ring.style.animationDelay.startsWith("-")).toBe(true)
      }
    })
  })

  it("has NO one-shot fade/replay machinery — no timers, no revealed state", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    const { unmount, container } = render(<RippleLoader variant="drop" />)

    // The v1 strobe bug lived in setTimeout-driven fade/replay cycles. The
    // steady-state design must schedule ZERO timers while mounted.
    expect(vi.getTimerCount()).toBe(0)
    // …and the old cycle markup must not resurface.
    expect(container.querySelector("[data-revealed]")).toBeNull()
    expect(screen.queryByTestId("ripple-drop-cycle")).toBeNull()
    expect(screen.getByTestId("ripple-steady")).toBeInTheDocument()

    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("inline variant renders three continuously staggered rings and a LOADING label", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "inline")

    const rings = screen.getAllByTestId("ripple-ring")
    expect(rings).toHaveLength(3)
    rings.forEach((ring, i) => {
      expect(ring.style.animationName).toBe("rl-ring-inline")
      expect(ring.style.animationIterationCount).toBe("infinite")
      expect(parseFloat(ring.style.animationDelay) + i * 600).toBe(0)
      if (i > 0) {
        expect(ring.style.animationDelay.startsWith("-")).toBe(true)
      }
    })
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("honours a custom label in both variants", () => {
    setReducedMotion(false)
    const { unmount } = render(<RippleLoader variant="inline" label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
    unmount()

    render(<RippleLoader variant="drop" label="SYNCING" />)
    expect(screen.getByText("SYNCING")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-label", "SYNCING")
  })
})

describe("RippleLoader — prefers-reduced-motion", () => {
  it("drop variant skips rings, droplet, and glow entirely and renders only a plain fade", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    // Fallback present, animated markup gone — skipped, not just static.
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    expect(screen.queryByTestId("ripple-glow")).toBeNull()
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
  })

  it("inline variant swaps to a motionless fade fallback with no rings", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
  })
})

describe("RippleLoader — pre-hydration reduced-motion CSS suppression (G4)", () => {
  // usePrefersReducedMotion starts false and only resolves post-mount, so SSR /
  // the first client paint renders animated rings even for reduced-motion users.
  // A CSS @media (prefers-reduced-motion: reduce) branch must suppress them from
  // the markup regardless of the JS state — verified here with JS FULL motion.
  it("every animated element (rings, droplet, glow, label) carries the .rl-motion suppression class", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" label="BOOTING" />)

    const rings = screen.getAllByTestId("ripple-ring")
    expect(rings).toHaveLength(4)
    for (const ring of rings) {
      expect(ring.className).toContain("rl-motion")
    }
    expect(screen.getByTestId("ripple-drop").className).toContain("rl-motion")
    expect(screen.getByTestId("ripple-glow").className).toContain("rl-motion")
    expect(screen.getByText("BOOTING").className).toContain("rl-motion")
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

  it("also suppresses the inline variant's animated elements (.rl-motion + @media rule)", () => {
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
