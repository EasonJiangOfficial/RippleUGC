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
  it("drop variant swaps the animation for a motionless fade fallback", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    // Fallback present, animated droplet gone.
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    // Rings still drawn (static), just not animated.
    expect(screen.getAllByTestId("ripple-ring").length).toBeGreaterThan(0)
  })

  it("inline variant swaps to a motionless fade fallback", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.getByText("LOADING")).toBeInTheDocument()
  })
})
