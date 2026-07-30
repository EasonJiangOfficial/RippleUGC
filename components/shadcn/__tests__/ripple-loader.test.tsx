// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"
import {
  __resetRippleOverlayForTests,
  RO_CREST_TRAVEL_MS,
  RO_IDLE_AT_MS,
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
  it('className="absolute" opts into bounded mode: full cast in-tree, NO body overlay', () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="drop" className="absolute" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-managed", "false")
    expect(bodyOverlay()).toBeNull()

    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-rebound")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-wobble")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(3)
    expect(screen.getAllByTestId("ripple-breath")).toHaveLength(2)
    expect(screen.queryByTestId("ripple-fade")).toBeNull()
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
  })

  it("crest train disperses: increasing travel/delay, decreasing amplitude, one-shot only", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    const crests = screen.getAllByTestId("ripple-crest")
    const durations = crests.map((c) => parseFloat(c.style.animationDuration))
    const delays = crests.map((c) => parseFloat(c.style.animationDelay))
    const peaks = crests.map((c) => parseFloat(c.style.getPropertyValue("--rl-peak")))
    expect(durations).toEqual([...RO_CREST_TRAVEL_MS])
    for (let i = 1; i < 3; i++) {
      expect(delays[i]).toBeGreaterThan(delays[i - 1])
      expect(peaks[i]).toBeLessThan(peaks[i - 1])
    }
    for (const crest of crests) {
      expect(crest.style.animationIterationCount).toBe("1")
      expect(crest.style.background).toContain("radial-gradient")
      expect(crest.style.borderWidth || "").toBe("")
    }
  })

  it("breathing swells start only at the idle checkpoint and loop; the droplet never loops", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    for (const breath of screen.getAllByTestId("ripple-breath")) {
      expect(parseFloat(breath.style.animationDelay)).toBeGreaterThanOrEqual(RO_IDLE_AT_MS)
      expect(breath.style.animationIterationCount).toBe("infinite")
    }
    expect(screen.getByTestId("ripple-drop").style.animationIterationCount).toBe("1, 1")
  })

  it("bounded + reduced motion: plain fade, no cast", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="drop" className="absolute" />)
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    expect(screen.queryAllByTestId("ripple-crest")).toHaveLength(0)
    expect(bodyOverlay()).toBeNull()
  })
})

describe("RippleLoader — inline variant (same drop-then-ripple choreography, scaled + looping)", () => {
  it("renders a falling droplet + a two-crest wave train and a LOADING label, no overlay machinery", () => {
    vi.useFakeTimers()
    render(<RippleLoader variant="inline" />)

    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "inline")
    // Same element vocabulary as the bounded drop (Decision 1: inline must
    // read as the SAME animation, not a distinct concentric-ring pulse).
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
    expect(screen.getByTestId("ripple-splash")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(2)
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(bodyOverlay()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("every inline element loops on the SAME shared cycle duration, infinitely", () => {
    render(<RippleLoader variant="inline" />)
    const drop = screen.getByTestId("ripple-drop")
    const splash = screen.getByTestId("ripple-splash")
    const crests = screen.getAllByTestId("ripple-crest")
    const elements = [drop, splash, ...crests]
    const durations = elements.map((el) => el.style.animationDuration)
    expect(new Set(durations).size).toBe(1) // one shared cycle length
    for (const el of elements) {
      expect(el.style.animationIterationCount).toBe("infinite")
    }
  })

  it("inline + reduced motion swaps to a motionless fade fallback with no droplet/crests", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    expect(screen.queryByTestId("ripple-splash")).toBeNull()
    expect(screen.queryAllByTestId("ripple-crest")).toHaveLength(0)
    expect(screen.queryAllByTestId("ripple-ring")).toHaveLength(0)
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
    // the icon vocabulary still renders — only the caption/labelling is gone
    expect(screen.getByTestId("ripple-drop")).toBeInTheDocument()
  })

  it("without hideLabel, the loader keeps role=status + aria-label for standalone use", () => {
    render(<RippleLoader variant="inline" label="SAVING" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("role", "status")
    expect(loader).toHaveAttribute("aria-label", "SAVING")
    expect(loader).not.toHaveAttribute("aria-hidden")
  })

  it("hideLabel + reduced motion also omits the caption from the fade fallback", () => {
    setReducedMotion(true)
    render(<RippleLoader variant="inline" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).toBeNull()
    expect(screen.getByTestId("ripple-fade")).toBeInTheDocument()
  })

  it('color="current" uses currentColor instead of the brand primary (Button contrast)', () => {
    render(<RippleLoader variant="inline" color="current" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader.className).toContain("text-current")
    expect(loader.className).not.toContain("text-[color:var(--color-primary)]")
    expect(screen.getByTestId("ripple-drop").className).toContain("bg-current")
    expect(screen.getByTestId("ripple-splash").style.background).toContain("currentColor")
    for (const crest of screen.getAllByTestId("ripple-crest")) {
      expect(crest.style.background).toContain("currentColor")
    }
  })

  it('color defaults to "primary" (every existing standalone call site is unaffected)', () => {
    render(<RippleLoader variant="inline" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader.className).toContain("text-[color:var(--color-primary)]")
    expect(screen.getByTestId("ripple-drop").className).toContain("bg-[var(--color-primary)]")
  })

  it("size scales the icon box uniformly via transform, leaving the default untouched", () => {
    render(<RippleLoader variant="inline" />)
    const dropSpan = screen.getByTestId("ripple-drop").parentElement as HTMLElement
    expect(dropSpan.style.transform).toBe("")

    const { unmount } = render(<RippleLoader variant="inline" size={48} />)
    unmount()
  })

  it("size=48 applies scale(48/18) to the icon box", () => {
    render(<RippleLoader variant="inline" size={48} />)
    const dropSpan = screen.getByTestId("ripple-drop").parentElement as HTMLElement
    expect(dropSpan.style.transform).toBe(`scale(${48 / 18})`)
  })

  it("size=12 (below the 18px base) scales down the same way", () => {
    render(<RippleLoader variant="inline" size={12} />)
    const dropSpan = screen.getByTestId("ripple-drop").parentElement as HTMLElement
    expect(dropSpan.style.transform).toBe(`scale(${12 / 18})`)
  })
})

describe("RippleLoader — labels and pre-hydration motion suppression", () => {
  it("honours a custom label in both variants", () => {
    const { unmount } = render(<RippleLoader variant="inline" label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
    unmount()

    render(<RippleLoader variant="drop" label="SYNCING" className="absolute" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-label", "SYNCING")
  })

  it("every bounded animated element carries the .rl-motion suppression class", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    for (const id of ["ripple-drop", "ripple-rebound", "ripple-wobble"]) {
      expect(screen.getByTestId(id).className).toContain("rl-motion")
    }
    for (const crest of screen.getAllByTestId("ripple-crest")) {
      expect(crest.className).toContain("rl-motion")
    }
  })

  it("ships the prefers-reduced-motion @media rule that disables .rl-motion animation", () => {
    render(<RippleLoader variant="drop" className="absolute" />)
    const css =
      screen.getByTestId("ripple-loader").querySelector("style")?.textContent ?? ""
    expect(css).toContain("prefers-reduced-motion: reduce")
    expect(css).toContain(".rl-motion")
    expect(css).toContain("animation: none !important")
  })
})
