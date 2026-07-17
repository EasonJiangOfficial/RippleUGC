// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  __resetRippleOverlayForTests,
  acquireRippleOverlay,
  RO_IDLE_AT_MS,
  RO_REDUCED_FADE_MS,
  RO_RELEASE_GRACE_MS,
  RO_REVEAL_MS,
  RO_REVEAL_READY_MS,
} from "@/components/shadcn/ripple-overlay"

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

const overlay = () => document.querySelector<HTMLElement>('[data-testid="ripple-overlay"]')

beforeEach(() => {
  vi.useFakeTimers()
  setReducedMotion(false)
})

afterEach(() => {
  __resetRippleOverlayForTests()
  setReducedMotion(false)
  vi.useRealTimers()
})

describe("ripple-overlay — lifecycle", () => {
  it("acquire mounts exactly ONE body overlay; concurrent acquires share it", () => {
    const r1 = acquireRippleOverlay()
    const r2 = acquireRippleOverlay()
    const nodes = document.querySelectorAll('[data-testid="ripple-overlay"]')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].getAttribute("data-phase")).toBe("running")
    r1()
    r2()
  })

  it("an early release NEVER yanks the overlay — the reveal waits for the choreography checkpoint", () => {
    const release = acquireRippleOverlay()
    vi.advanceTimersByTime(300)
    release() // content ready long before the water has settled

    // Grace passes, but we are still before REVEAL_READY — no reveal yet.
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS)
    expect(overlay()).not.toBeNull()
    expect(overlay()!.dataset.phase).toBe("running")

    // One tick before the checkpoint: still running.
    vi.advanceTimersByTime(RO_REVEAL_READY_MS - 300 - RO_RELEASE_GRACE_MS - 1)
    expect(overlay()!.dataset.phase).toBe("running")

    // At the checkpoint the reveal crest launches and the veil starts opening.
    vi.advanceTimersByTime(1)
    expect(overlay()!.dataset.phase).toBe("revealing")
    expect(overlay()!.querySelector('[data-testid="rlo-reveal-crest"]')).not.toBeNull()
    const veil = overlay()!.querySelector('[data-testid="rlo-veil"]')!
    expect(veil.className).toMatch(/rlo-open(-fallback)?/)

    // And only after the wipe completes does the overlay remove itself.
    vi.advanceTimersByTime(RO_REVEAL_MS - 1)
    expect(overlay()).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(overlay()).toBeNull()
  })

  it("a late release (slow load) reveals after only the grace window", () => {
    const release = acquireRippleOverlay()
    vi.advanceTimersByTime(5000) // well past REVEAL_READY; idle water by now
    expect(overlay()!.dataset.rloIdle).toBe("true")

    release()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS - 1)
    expect(overlay()!.dataset.phase).toBe("running")
    vi.advanceTimersByTime(1)
    expect(overlay()!.dataset.phase).toBe("revealing")
    vi.advanceTimersByTime(RO_REVEAL_MS)
    expect(overlay()).toBeNull()
  })

  it("a re-acquire inside the grace window cancels the pending reveal — chained gates share one continuous surface", () => {
    const r1 = acquireRippleOverlay()
    const surface = overlay()
    vi.advanceTimersByTime(2000)
    r1()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS / 2)
    const r2 = acquireRippleOverlay() // next gate mounts before the water settles
    vi.advanceTimersByTime(10_000)
    // The SAME node — a removed-and-recreated surface would replay the
    // droplet, which is exactly the strobe this design forbids.
    expect(overlay()).toBe(surface)
    expect(overlay()!.dataset.phase).toBe("running")
    r2()
  })

  it("refcounting: releasing one of two holders must not reveal (same surface, no hidden restart)", () => {
    const r1 = acquireRippleOverlay()
    const r2 = acquireRippleOverlay()
    const surface = overlay()
    r1()
    vi.advanceTimersByTime(10_000)
    // Identity matters: a broken refcount reveals early and re-creates a
    // fresh overlay for the surviving holder — presence alone can't see it.
    expect(overlay()).toBe(surface)
    expect(overlay()!.dataset.phase).toBe("running")
    expect(overlay()!.querySelector('[data-testid="rlo-reveal-crest"]')).toBeNull()
    r2()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS + RO_REVEAL_MS + 1)
    expect(overlay()).toBeNull()
  })

  it("double-releasing the same handle is a no-op (must not steal the other holder's reference)", () => {
    const r1 = acquireRippleOverlay()
    const r2 = acquireRippleOverlay()
    const surface = overlay()
    r1()
    r1() // buggy double-release would drop the count to 0
    vi.advanceTimersByTime(10_000)
    expect(overlay()).toBe(surface)
    expect(overlay()!.dataset.phase).toBe("running")
    r2()
  })

  it("an acquire while the wipe is in flight gets a FRESH surface after it completes", () => {
    const r1 = acquireRippleOverlay()
    vi.advanceTimersByTime(RO_REVEAL_READY_MS)
    r1()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS)
    expect(overlay()!.dataset.phase).toBe("revealing")

    const r2 = acquireRippleOverlay() // new load begins mid-wipe
    vi.advanceTimersByTime(RO_REVEAL_MS)
    // Old overlay finished and was replaced by a brand-new running one.
    expect(overlay()).not.toBeNull()
    expect(overlay()!.dataset.phase).toBe("running")
    expect(overlay()!.querySelector('[data-testid="rlo-reveal-crest"]')).toBeNull()
    r2()
  })

  it("flags idle water exactly at the idle checkpoint", () => {
    const release = acquireRippleOverlay()
    vi.advanceTimersByTime(RO_IDLE_AT_MS - 1)
    expect(overlay()!.dataset.rloIdle).toBe("false")
    vi.advanceTimersByTime(1)
    expect(overlay()!.dataset.rloIdle).toBe("true")
    release()
  })
})

describe("ripple-overlay — choreography contract", () => {
  it("renders the physical cast: droplet, rebound, THREE dispersing crests, wobble, breathing swells", () => {
    const release = acquireRippleOverlay()
    const node = overlay()!
    expect(node.querySelector('[data-testid="rlo-drop"]')).not.toBeNull()
    expect(node.querySelector('[data-testid="rlo-rebound"]')).not.toBeNull()
    expect(node.querySelector('[data-testid="rlo-wobble"]')).not.toBeNull()
    expect(node.querySelectorAll('[data-testid="rlo-crest"]')).toHaveLength(3)
    expect(node.querySelectorAll('[data-testid="rlo-breath"]')).toHaveLength(2)
    release()
  })

  it("crests disperse: strictly increasing travel time and launch delay, strictly decreasing amplitude", () => {
    const release = acquireRippleOverlay()
    const crests = Array.from(
      overlay()!.querySelectorAll<HTMLElement>('[data-testid="rlo-crest"]')
    )
    const durations = crests.map((c) => parseFloat(c.style.animationDuration))
    const delays = crests.map((c) => parseFloat(c.style.animationDelay))
    const peaks = crests.map((c) => parseFloat(c.style.getPropertyValue("--rlo-peak")))
    for (let i = 1; i < 3; i++) {
      expect(durations[i]).toBeGreaterThan(durations[i - 1])
      expect(delays[i]).toBeGreaterThan(delays[i - 1])
      expect(peaks[i]).toBeLessThan(peaks[i - 1])
    }
    // One-shot wavefronts — a looping crest train is the old stamped look.
    for (const crest of crests) {
      expect(crest.style.animationIterationCount ?? "").not.toBe("infinite")
    }
    release()
  })

  it("crests are slim asymmetric ridges (feathered gradient), never border donuts", () => {
    const release = acquireRippleOverlay()
    for (const crest of Array.from(
      overlay()!.querySelectorAll<HTMLElement>('[data-testid="rlo-crest"]')
    )) {
      expect(crest.style.background).toContain("radial-gradient")
      expect((crest.style.background.match(/color-mix/g) ?? []).length).toBeGreaterThanOrEqual(3)
      expect(crest.style.borderWidth || "").toBe("")
    }
    release()
  })
})

describe("ripple-overlay — reduced motion", () => {
  it("renders a plain veil with no choreography, and releases via a quick fade", () => {
    setReducedMotion(true)
    const release = acquireRippleOverlay()
    const node = overlay()!
    expect(node.dataset.phase).toBe("reduced")
    expect(node.querySelector('[data-testid="rlo-drop"]')).toBeNull()
    expect(node.querySelectorAll('[data-testid="rlo-crest"]')).toHaveLength(0)

    release()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS)
    expect(node.dataset.phase).toBe("revealing")
    expect(node.querySelector('[data-testid="rlo-veil"]')!.className).toContain(
      "rlo-open-reduced"
    )
    vi.advanceTimersByTime(RO_REDUCED_FADE_MS)
    expect(overlay()).toBeNull()
  })
})
