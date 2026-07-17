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

describe("RippleLoader — full-motion", () => {
  it("drop variant renders four expanding rings and the falling droplet", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "drop")
    expect(loader).toHaveAttribute("data-reduced", "false")
    expect(loader).toHaveAttribute("role", "status")

    // 4 concentric impact rings (RING_COUNT) — the animated path, NOT the fade.
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(4)
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    // The motionless fallback must NOT be present when motion is allowed.
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("rings are sized/positioned to reach the viewport edges (100vmax, centered)", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    for (const ring of screen.getAllByTestId("ripple-ring")) {
      expect(ring.style.width).toBe("100vmax")
      expect(ring.style.height).toBe("100vmax")
    }
  })

  it("fade STARTS at 900ms (FADE_DELAY_MS) — not at 1150ms — and completes by 1150ms", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const cycleEl = () => screen.getByTestId("ripple-drop-cycle")
    // Immediately after mount: opaque overlay, fade not started.
    expect(cycleEl()).toHaveAttribute("data-revealed", "false")
    expect(cycleEl().style.opacity).toBe("1")
    // The overlay's own fade lasts FADE_DURATION_MS (250ms), so a fade that
    // STARTS at 900 COMPLETES at 1150 — comfortably under the 1.2s budget.
    expect(cycleEl().style.transitionDuration).toBe("250ms")

    // Just before 900ms: still not fading.
    act(() => {
      vi.advanceTimersByTime(899)
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "false")
    expect(cycleEl().style.opacity).toBe("1")

    // At 900ms the fade BEGINS (revealed → true, opacity target 0). The old
    // bug started the fade at 1150ms; this pins it to FADE_DELAY_MS.
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "true")
    expect(cycleEl().style.opacity).toBe("0")
  })

  it("replay begins ONLY after the fade completes + pause (1350ms), never mid-fade", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const cycleEl = () => screen.getByTestId("ripple-drop-cycle")

    // Between fade-complete (1150ms) and replay (1350ms): the overlay stays
    // faded out (opacity 0, revealed). No mid-fade strobe back to opacity 1.
    act(() => {
      vi.advanceTimersByTime(1250)
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "true")
    expect(cycleEl().style.opacity).toBe("0")

    // At 1350ms (TOTAL_CYCLE_MS 1150 + CYCLE_PAUSE_MS 200) the cycle replays:
    // a fresh opaque pass with the four rings, not a blank screen.
    act(() => {
      vi.advanceTimersByTime(100) // total elapsed: 1350ms
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "false")
    expect(cycleEl().style.opacity).toBe("1")
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(4)
  })

  it("clears all pending timers on unmount (no leaked reveal/replay timers)", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    const { unmount } = render(<RippleLoader variant="drop" />)

    // Reveal + replay timers are scheduled while mounted.
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    unmount()
    // The effect cleanup must clear both — zero pending timers after unmount.
    expect(vi.getTimerCount()).toBe(0)
  })

  it("inline variant renders two pulsing rings and a LOADING label", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "inline")
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(2)
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
  })

  it("honours a custom label", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="inline" label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
  })
})

describe("RippleLoader — prefers-reduced-motion", () => {
  it("drop variant skips the rings entirely and renders only a plain fade", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    // Fallback present, animated droplet gone.
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    // Rings must be skipped entirely under reduced motion, not just static.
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
  it("animated rings/drop carry the .rl-motion suppression class even when JS reports full motion", () => {
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    // JS branch still renders the animated markup (full motion)…
    const rings = screen.getAllByTestId("ripple-ring")
    expect(rings).toHaveLength(4)
    // …but every ring + the droplet must carry the CSS-suppression marker so the
    // @media branch can hide them for reduced-motion users before hydration.
    for (const ring of rings) {
      expect(ring.className).toContain("rl-motion")
    }
    expect(screen.getByTestId("ripple-drop").className).toContain("rl-motion")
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
