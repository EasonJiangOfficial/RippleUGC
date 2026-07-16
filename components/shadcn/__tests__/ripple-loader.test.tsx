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

  it("drop variant completes and fades the overlay within the 1.2s budget (fake timers)", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    const cycleEl = () => screen.getByTestId("ripple-drop-cycle")
    // Not yet revealed/faded immediately after mount.
    expect(cycleEl()).toHaveAttribute("data-revealed", "false")

    // Just under the total budget: still mid-animation, not revealed yet.
    act(() => {
      vi.advanceTimersByTime(1100)
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "false")

    // At the 1.2s budget ceiling the overlay must have started/finished
    // fading (fully revealed) — this is the "TOTAL ≤ 1.2s from mount to
    // fully revealed" contract.
    act(() => {
      vi.advanceTimersByTime(150) // total elapsed: 1250ms
    })
    expect(cycleEl()).toHaveAttribute("data-revealed", "true")
  })

  it("replays the drop/ring cycle if still mounted past one full pass (long real waits never go blank)", () => {
    vi.useFakeTimers()
    setReducedMotion(false)
    render(<RippleLoader variant="drop" />)

    // Past the first cycle + pause: the loop must have restarted, i.e. the
    // rings are present and unrevealed again rather than staying blank.
    act(() => {
      vi.advanceTimersByTime(1150 + 200 + 50)
    })
    expect(screen.getByTestId("ripple-drop-cycle")).toHaveAttribute("data-revealed", "false")
    expect(screen.getAllByTestId("ripple-ring")).toHaveLength(4)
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
