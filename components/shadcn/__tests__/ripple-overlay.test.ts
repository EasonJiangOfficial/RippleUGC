// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  __resetRippleOverlayForTests,
  acquireRippleOverlay,
  addImpulse,
  ballisticHeight,
  buildEdgeDamp,
  buildRadialGain,
  computeSimGeometry,
  createWaveField,
  dropletFallY,
  fieldEnergy,
  RO4_DROP_AMPLITUDES,
  RO4_DROP_TIMES_MS,
  RO4_IDLE_AT_MS,
  RO5_IMPACT_MS,
  RO_REDUCED_FADE_MS,
  RO_RELEASE_GRACE_MS,
  RO_REVEAL_MS,
  RO_REVEAL_READY_MS,
  sampleWaveField,
  shadeWaterField,
  stepWaveField,
  WAVE_SUBSTEPS,
  type WaterColors,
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
    // Σu² alone is phase-blind to half the energy (it sloshes between height
    // and velocity with a ~146-step slowest-mode period on this box) — use
    // the full discrete energy, height² + velocity², which decays smoothly.
    const totalEnergy = () => {
      let e = 0
      for (let i = 0; i < f.cur.length; i++) {
        const v = f.cur[i] - f.prev[i]
        e += f.cur[i] * f.cur[i] + v * v
      }
      return e
    }
    for (let i = 0; i < 20; i++) stepWaveField(f)
    const early = totalEnergy()
    expect(early).toBeGreaterThan(0)
    // Every oscillatory mode of this scheme decays at amplitude √WAVE_DAMPING
    // per step (|roots| of x² − 2dx + d = 0 is √d), so energy goes as d^n:
    // 0.998^350 ≈ 0.50. Assert with margin — undamped (d = 1) stays at ~1.0.
    for (let i = 0; i < 350; i++) stepWaveField(f)
    expect(totalEnergy()).toBeLessThan(early * 0.65)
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

describe("wave sampling — bilinear surface reads (exported surface probe)", () => {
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

const SHADE_COLORS: WaterColors = {
  base: [246, 245, 241],
  tint: [190, 210, 250],
  deep: [35, 35, 240],
}

describe("lit-water shader — pure surface shading (v5)", () => {
  it("CALM WATER IS INVISIBLE: a flat field shades to exactly the base color, opaque", () => {
    const f = createWaveField(12, 10)
    const gain = buildRadialGain(12, 10, 4, 24, 20)
    const out = new Uint8ClampedArray(12 * 10 * 4)
    shadeWaterField(f, gain, out, SHADE_COLORS)
    for (let i = 0; i < 12 * 10; i++) {
      expect(out[i * 4]).toBe(246)
      expect(out[i * 4 + 1]).toBe(245)
      expect(out[i * 4 + 2]).toBe(241)
      expect(out[i * 4 + 3]).toBe(255)
    }
  })

  it("a crest is LIT from the top-left: the light-facing slope renders brighter than the shadow slope", () => {
    const f = createWaveField(21, 21)
    // radius 5: the sample ring (d = 3..4.2) sits inside the Ricker's central
    // lobe (ends ~1.2·radius), where the mound slopes the same way a gaussian
    // did — the rim beyond it slopes the other way by design.
    addImpulse(f, 10, 10, 1, 5)
    const gain = new Float32Array(21 * 21).fill(1)
    const out = new Uint8ClampedArray(21 * 21 * 4)
    shadeWaterField(f, gain, out, SHADE_COLORS)
    const sum = (x: number, y: number) => {
      const o = (y * 21 + x) * 4
      return out[o] + out[o + 1] + out[o + 2]
    }
    // Same distance from the peak, opposite sides. Axis-isolated so a sign
    // flip on EITHER light component fails (a diagonal-only check let a
    // single-axis flip through — caught by mutation smoke, 2026-07-17):
    // the left flank faces the light horizontally, the top flank vertically.
    expect(sum(7, 10)).toBeGreaterThan(sum(13, 10))
    expect(sum(10, 7)).toBeGreaterThan(sum(10, 13))
    expect(sum(7, 7)).toBeGreaterThan(sum(13, 13))
  })

  it("moving water carries the blue tint (some pixel goes bluer than the base)", () => {
    const f = createWaveField(21, 21)
    addImpulse(f, 10, 10, 1.6, 3)
    const gain = new Float32Array(21 * 21).fill(1.5)
    const out = new Uint8ClampedArray(21 * 21 * 4)
    shadeWaterField(f, gain, out, SHADE_COLORS)
    let foundBluer = false
    for (let i = 0; i < 21 * 21; i++) {
      expect(out[i * 4 + 3]).toBe(255)
      if (out[i * 4 + 2] > out[i * 4] + 4) foundBluer = true
    }
    expect(foundBluer).toBe(true)
  })
})

describe("sponge boundary — open sea, not a reflecting basin (v5)", () => {
  it("damping mask: 1.0 in the interior, strongest absorption at the border, all within (0.8, 1]", () => {
    const damp = buildEdgeDamp(60, 40)
    expect(damp[20 * 60 + 30]).toBe(1) // deep interior
    const corner = damp[1 * 60 + 1]
    const edgeMid = damp[1 * 60 + 30]
    const inner = damp[6 * 60 + 30]
    expect(corner).toBeLessThan(1)
    expect(edgeMid).toBeLessThan(inner)
    for (let i = 0; i < damp.length; i++) {
      expect(damp[i]).toBeGreaterThan(0.8)
      expect(damp[i]).toBeLessThanOrEqual(1)
    }
  })

  it("stepping WITH the sponge drains energy faster than without, and edges stay pinned", () => {
    const plain = createWaveField(41, 41)
    const sponged = createWaveField(41, 41)
    addImpulse(plain, 20, 20, 1, 2)
    addImpulse(sponged, 20, 20, 1, 2)
    const damp = buildEdgeDamp(41, 41)
    for (let i = 0; i < 100; i++) {
      stepWaveField(plain)
      stepWaveField(sponged, damp)
    }
    expect(fieldEnergy(sponged)).toBeLessThan(fieldEnergy(plain))
    for (let x = 0; x < 41; x++) {
      expect(sponged.cur[x]).toBe(0)
      expect(sponged.cur[40 * 41 + x]).toBe(0)
    }
  })
})

describe("droplet kinematics — real free fall + ballistic hops (v5)", () => {
  it("free fall: starts fallDist above the surface, lands exactly at impact time, and ACCELERATES", () => {
    expect(dropletFallY(0, 500, 300)).toBe(200)
    expect(dropletFallY(RO5_IMPACT_MS, 500, 300)).toBe(500)
    const half = dropletFallY(RO5_IMPACT_MS / 2, 500, 300)
    // First half of the fall covers only a quarter of the distance (½at²).
    expect(half - 200).toBeCloseTo(75, 5)
    expect(500 - half).toBeCloseTo(225, 5)
    // Monotonic descent, clamped outside the window.
    expect(dropletFallY(-50, 500, 300)).toBe(200)
    expect(dropletFallY(RO5_IMPACT_MS + 50, 500, 300)).toBe(500)
  })

  it("ballistic hop: zero at launch and landing, peak ≈ apex at midpoint, symmetric", () => {
    expect(ballisticHeight(0, 50, 200)).toBe(0)
    expect(ballisticHeight(200, 50, 200)).toBe(0)
    expect(ballisticHeight(100, 50, 200)).toBeCloseTo(50, 6)
    expect(ballisticHeight(60, 50, 200)).toBeCloseTo(ballisticHeight(140, 50, 200), 6)
  })

  it("radial gain grows with distance from the drop point and is capped", () => {
    const gain = buildRadialGain(100, 100, 4, 200, 200)
    const at = (x: number, y: number) => gain[y * 100 + x]
    expect(at(50, 50)).toBeLessThan(at(90, 50))
    expect(at(90, 50)).toBeLessThanOrEqual(2.2)
    for (let i = 0; i < gain.length; i++) expect(gain[i]).toBeGreaterThan(0)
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

describe("edge-reflection regression (the v5.1 bounce bug)", () => {
  /* The owner-visible defect: outgoing rings reflected off the sponge's steep
   * damping front and criss-crossed back across the screen. The lit-water
   * shader renders SLOPE, so the proxy measured here is max |gradient|*gain
   * over the outer quarter of the visible window — the closest scalar to
   * "would a ring be visible near the edge". Production impulse train and
   * cadence, production geometry (at half viewport scale for speed). */
  it("outgoing rings exit the frame and never visibly rebound", () => {
    const W = 720
    const H = 450
    const g = computeSimGeometry(W, H)
    const field = createWaveField(g.cols, g.rows)
    const gain = buildRadialGain(
      g.cols, g.rows, g.cell,
      g.padCols * g.cell + W / 2,
      g.padRows * g.cell + H / 2
    )
    const damp = buildEdgeDamp(g.cols, g.rows, g.band)
    const cx = g.padCols + W / 2 / g.cell
    const cy = g.padRows + H / 2 / g.cell

    const edgeBandSlopePeak = (): number => {
      const bandX = Math.max(2, Math.round(g.visCols * 0.25))
      const bandY = Math.max(2, Math.round(g.visRows * 0.25))
      let peak = 0
      for (let y = g.padRows + 1; y < g.padRows + g.visRows - 1; y++) {
        for (let x = g.padCols + 1; x < g.padCols + g.visCols - 1; x++) {
          const ix = x - g.padCols
          const iy = y - g.padRows
          const inEdgeBand =
            ix < bandX || iy < bandY ||
            ix >= g.visCols - bandX || iy >= g.visRows - bandY
          if (!inEdgeBand) continue
          const i = y * g.cols + x
          const gx = field.cur[i + 1] - field.cur[i - 1]
          const gy = field.cur[i + g.cols] - field.cur[i - g.cols]
          const v = Math.hypot(gx, gy) * gain[i]
          if (v > peak) peak = v
        }
      }
      return peak
    }

    const FRAME = 1000 / 60
    let t = 0
    let drops = 0
    let outgoing = 0
    let rebound = 0
    for (let frame = 0; frame < 200; frame++) {
      t += FRAME
      while (drops < RO4_DROP_TIMES_MS.length && t >= RO4_DROP_TIMES_MS[drops]) {
        addImpulse(field, cx, cy, -RO4_DROP_AMPLITUDES[drops], drops === 0 ? 7 : 4.6)
        drops++
      }
      for (let i = 0; i < WAVE_SUBSTEPS; i++) stepWaveField(field, damp)
      const p = edgeBandSlopePeak()
      if (t <= 1400) outgoing = Math.max(outgoing, p)
      if (t >= 1800) rebound = Math.max(rebound, p)
    }

    // Sanity: the rings genuinely reached the edge band on the way out…
    expect(outgoing).toBeGreaterThan(0.005)
    // …and after they exit, nothing visibly comes back. v5.1's steep sponge
    // measured ~0.6 here; the impedance-matched sponge stays far below.
    // eslint-disable-next-line no-console
    console.log("[edge-reflection] outgoing=" + outgoing.toFixed(5) + " rebound=" + rebound.toFixed(5) + " ratio=" + (rebound / outgoing).toFixed(3))
    expect(rebound).toBeLessThan(outgoing * 0.3)
  })

  it("computeSimGeometry: sponge fits inside the off-screen padding on both axes", () => {
    for (const [w, h] of [[1440, 900], [390, 844], [3440, 1440], [1280, 800]]) {
      const g = computeSimGeometry(w, h)
      expect(g.band).toBeLessThanOrEqual(Math.min(g.padCols, g.padRows))
      expect(g.band).toBeGreaterThanOrEqual(8)
      expect(g.cols).toBe(g.visCols + 2 * g.padCols)
      expect(g.rows).toBe(g.visRows + 2 * g.padRows)
      // padding really is off-screen viewport fraction, not a token strip
      expect(g.padCols * g.cell).toBeGreaterThanOrEqual(w * 0.3)
      expect(g.padRows * g.cell).toBeGreaterThanOrEqual(h * 0.3)
    }
  })
})

/* The regression this pins is a MOUNT RACE, not a palette choice: ThemeProvider
 * (lib/theme-context.tsx) adds `dark` to <html> in an effect that lands AFTER
 * the overlay mounts, so the single read in buildWaterColors() sampled the
 * LIGHT --background and painted a white sheet of water over every dark page.
 * Same defect and same fix as components/auth/RippleField.tsx (44e42f684).
 * jsdom has no 2d context, so the sim path needs the smallest fake that gets
 * initSim() through — the assertion is only about WHEN the palette is read. */
describe("ripple-overlay — reads the theme after the class lands", () => {
  function fakeCtx() {
    return {
      fillStyle: "#2563eb",
      setTransform() {},
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
    } as unknown as CanvasRenderingContext2D
  }

  it("re-reads the palette when the theme class lands on <html>", async () => {
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(() => fakeCtx())
    const realComputed = window.getComputedStyle.bind(window)
    const computed = vi.fn(realComputed)
    window.getComputedStyle = computed as unknown as typeof window.getComputedStyle

    try {
      const release = acquireRippleOverlay()
      const veil = overlay()!.querySelector<HTMLElement>('[data-testid="rlo-veil"]')!
      const readsAtMount = computed.mock.calls.filter((c) => c[0] === veil).length
      expect(readsAtMount).toBeGreaterThan(0)

      // ThemeProvider lands the class one tick too late for the mount read.
      document.documentElement.classList.add("dark")
      await Promise.resolve()
      await Promise.resolve()

      const readsAfterTheme = computed.mock.calls.filter((c) => c[0] === veil).length
      expect(readsAfterTheme).toBeGreaterThan(readsAtMount)
      release()
    } finally {
      document.documentElement.classList.remove("dark")
      window.getComputedStyle = realComputed as typeof window.getComputedStyle
      getContext.mockRestore()
    }
  })
})
