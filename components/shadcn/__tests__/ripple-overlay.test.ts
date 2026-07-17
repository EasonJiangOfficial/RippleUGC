// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  __resetRippleOverlayForTests,
  acquireRippleOverlay,
  addImpulse,
  createWaveField,
  fieldEnergy,
  RO4_DROP_AMPLITUDES,
  RO4_DROP_TIMES_MS,
  RO4_IDLE_AT_MS,
  RO_REDUCED_FADE_MS,
  RO_RELEASE_GRACE_MS,
  RO_REVEAL_MS,
  RO_REVEAL_READY_MS,
  sampleWaveField,
  stepWaveField,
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

/* jsdom has no canvas 2d context, so the overlay runs its veil-only fallback
 * here: identical lifecycle, timers, phases and reveal — no sim loop. The
 * wave physics itself is unit-tested below on the exported pure functions. */

beforeEach(() => {
  vi.useFakeTimers()
  setReducedMotion(false)
})

afterEach(() => {
  __resetRippleOverlayForTests()
  setReducedMotion(false)
  vi.useRealTimers()
})

describe("ripple-overlay v4 — lifecycle", () => {
  it("acquire mounts exactly ONE body overlay; concurrent acquires share it", () => {
    const r1 = acquireRippleOverlay()
    const r2 = acquireRippleOverlay()
    const nodes = document.querySelectorAll('[data-testid="ripple-overlay"]')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].getAttribute("data-phase")).toBe("running")
    r1()
    r2()
  })

  it("mounts the white veil plus the wave-field canvas (storyboard: white first, water on top)", () => {
    const release = acquireRippleOverlay()
    const node = overlay()!
    expect(node.querySelector('[data-testid="rlo-veil"]')).not.toBeNull()
    expect(node.querySelector('[data-testid="rlo-canvas"]')).not.toBeNull()
    release()
  })

  it("an early release NEVER yanks the overlay — the reveal waits until the wavefront can reach the edges", () => {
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

    // At the checkpoint the fade launches — "everything fades in".
    vi.advanceTimersByTime(1)
    expect(overlay()!.dataset.phase).toBe("revealing")
    expect(overlay()!.style.opacity).toBe("0")

    // Only after the fade completes does the overlay remove itself.
    vi.advanceTimersByTime(RO_REVEAL_MS - 1)
    expect(overlay()).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(overlay()).toBeNull()
  })

  it("a late release (slow load) reveals after only the grace window", () => {
    const release = acquireRippleOverlay()
    vi.advanceTimersByTime(5000) // well past REVEAL_READY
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
    // The SAME node — a removed-and-recreated surface would replay the dot,
    // which is exactly the strobe this design forbids.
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
    expect(overlay()).toBe(surface)
    expect(overlay()!.dataset.phase).toBe("running")
    expect(overlay()!.style.opacity).not.toBe("0")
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

  it("an acquire while the fade is in flight gets a FRESH surface after it completes", () => {
    const r1 = acquireRippleOverlay()
    vi.advanceTimersByTime(RO_REVEAL_READY_MS)
    r1()
    vi.advanceTimersByTime(RO_RELEASE_GRACE_MS)
    expect(overlay()!.dataset.phase).toBe("revealing")

    const r2 = acquireRippleOverlay() // new load begins mid-fade
    vi.advanceTimersByTime(RO_REVEAL_MS)
    // Old overlay finished and was replaced by a brand-new running one.
    expect(overlay()).not.toBeNull()
    expect(overlay()!.dataset.phase).toBe("running")
    expect(overlay()!.style.opacity).not.toBe("0")
    r2()
  })

  it("flags idle water exactly at the ambient-droplet checkpoint", () => {
    const release = acquireRippleOverlay()
    vi.advanceTimersByTime(RO4_IDLE_AT_MS - 1)
    expect(overlay()!.dataset.rloIdle).toBe("false")
    vi.advanceTimersByTime(1)
    expect(overlay()!.dataset.rloIdle).toBe("true")
    release()
  })
})

describe("ripple-overlay v4 — storyboard contract", () => {
  it("fires MULTIPLE ripples: a strictly increasing drop schedule with strictly decaying amplitudes", () => {
    expect(RO4_DROP_TIMES_MS.length).toBeGreaterThanOrEqual(3)
    expect(RO4_DROP_AMPLITUDES.length).toBe(RO4_DROP_TIMES_MS.length)
    for (let i = 1; i < RO4_DROP_TIMES_MS.length; i++) {
      expect(RO4_DROP_TIMES_MS[i]).toBeGreaterThan(RO4_DROP_TIMES_MS[i - 1])
      expect(RO4_DROP_AMPLITUDES[i]).toBeLessThan(RO4_DROP_AMPLITUDES[i - 1])
    }
  })

  it("stays fast: earliest-reveal checkpoint + fade fit the owner's speed budget", () => {
    // Owner 2026-07-17: "this animation should not take that long" — v3's
    // minimum was 1250 + 820 = 2070ms. v4 must keep the typical path ≤1.3s.
    expect(RO_REVEAL_READY_MS + RO_REVEAL_MS).toBeLessThanOrEqual(1300)
  })
})

describe("wave physics — pure simulation core", () => {
  it("a droplet impulse propagates OUTWARD at finite speed (no teleporting rings)", () => {
    const f = createWaveField(61, 61)
    addImpulse(f, 30, 30, 1, 1.5)
    const probe = () => Math.abs(f.cur[30 * 61 + 42]) // r = 12 cells from center

    for (let i = 0; i < 5; i++) stepWaveField(f)
    expect(probe()).toBeLessThan(1e-8) // front cannot have arrived yet

    for (let i = 0; i < 35; i++) stepWaveField(f)
    expect(probe()).toBeGreaterThan(1e-3) // front has swept past the probe
  })

  it("viscous damping: total wave energy decays over time instead of ringing forever", () => {
    const f = createWaveField(41, 41)
    addImpulse(f, 20, 20, 1, 1.5)
    for (let i = 0; i < 20; i++) stepWaveField(f)
    const early = fieldEnergy(f)
    expect(early).toBeGreaterThan(0)
    for (let i = 0; i < 180; i++) stepWaveField(f)
    expect(fieldEnergy(f)).toBeLessThan(early * 0.5)
  })

  it("ripples SUPERPOSE linearly — two drops interfere like real water, not like stacked sprites", () => {
    const a = createWaveField(41, 41)
    const b = createWaveField(41, 41)
    const both = createWaveField(41, 41)
    addImpulse(a, 12, 20, 0.8, 1.5)
    addImpulse(b, 28, 20, 0.6, 1.5)
    addImpulse(both, 12, 20, 0.8, 1.5)
    addImpulse(both, 28, 20, 0.6, 1.5)
    for (let i = 0; i < 30; i++) {
      stepWaveField(a)
      stepWaveField(b)
      stepWaveField(both)
    }
    let maxDiff = 0
    for (let i = 0; i < both.cur.length; i++) {
      const diff = Math.abs(both.cur[i] - (a.cur[i] + b.cur[i]))
      if (diff > maxDiff) maxDiff = diff
    }
    expect(maxDiff).toBeLessThan(1e-4)
  })

  it("fixed edges stay pinned (the sim never writes outside its boundary)", () => {
    const f = createWaveField(31, 31)
    addImpulse(f, 15, 15, 1, 1.5)
    for (let i = 0; i < 120; i++) stepWaveField(f)
    for (let x = 0; x < 31; x++) {
      expect(f.cur[x]).toBe(0) // top row
      expect(f.cur[30 * 31 + x]).toBe(0) // bottom row
    }
    for (let y = 0; y < 31; y++) {
      expect(f.cur[y * 31]).toBe(0) // left column
      expect(f.cur[y * 31 + 30]).toBe(0) // right column
    }
  })

  it("a FRACTIONAL impulse center writes only integer cells and lands symmetric around it", () => {
    const f = createWaveField(21, 21)
    addImpulse(f, 10.5, 10, 1, 1.5)
    // Every non-zero write hit a real array slot (a float index would have
    // created a stray object property instead of raising the surface).
    let energy = 0
    for (let i = 0; i < f.cur.length; i++) energy += f.cur[i] * f.cur[i]
    expect(energy).toBeGreaterThan(0)
    expect(Object.keys(f.cur).every((k) => Number.isInteger(Number(k)))).toBe(true)
    // Symmetric around x = 10.5: cells 10 and 11 got identical bumps.
    expect(f.cur[10 * 21 + 10]).toBeCloseTo(f.cur[10 * 21 + 11], 6)
    expect(f.cur[10 * 21 + 9]).toBeCloseTo(f.cur[10 * 21 + 12], 6)
  })
})

describe("wave sampling — bilinear surface reads (the ring renderer's probe)", () => {
  it("reproduces grid values exactly at integer coordinates", () => {
    const f = createWaveField(9, 9)
    f.cur[4 * 9 + 5] = 0.75
    expect(sampleWaveField(f, 5, 4)).toBeCloseTo(0.75, 6)
    expect(sampleWaveField(f, 6, 4)).toBeCloseTo(0, 6)
  })

  it("interpolates linearly between neighbours (midpoint = average, quarter = lerp)", () => {
    const f = createWaveField(9, 9)
    f.cur[4 * 9 + 4] = 1
    f.cur[4 * 9 + 5] = 3
    expect(sampleWaveField(f, 4.5, 4)).toBeCloseTo(2, 6)
    expect(sampleWaveField(f, 4.25, 4)).toBeCloseTo(1.5, 6)
    // 2D: center of a cell whose four corners are 0,0,0,4 reads the mean.
    const g = createWaveField(9, 9)
    g.cur[3 * 9 + 3] = 4
    expect(sampleWaveField(g, 2.5, 2.5)).toBeCloseTo(1, 6)
  })

  it("reads OUTSIDE the field (screen corners past the lattice) as calm water, never NaN", () => {
    const f = createWaveField(9, 9)
    f.cur.fill(2)
    expect(sampleWaveField(f, -0.5, 4)).toBe(0)
    expect(sampleWaveField(f, 4, -3)).toBe(0)
    expect(sampleWaveField(f, 8.5, 4)).toBe(0) // x0 = cols-1 has no right neighbour
    expect(sampleWaveField(f, 4, 9.01)).toBe(0)
    expect(Number.isNaN(sampleWaveField(f, 1e9, 1e9))).toBe(false)
  })
})

describe("ripple-overlay v4 — reduced motion", () => {
  it("renders a plain veil with no canvas, and releases via a quick fade", () => {
    setReducedMotion(true)
    const release = acquireRippleOverlay()
    const node = overlay()!
    expect(node.dataset.phase).toBe("reduced")
    expect(node.querySelector('[data-testid="rlo-canvas"]')).toBeNull()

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
