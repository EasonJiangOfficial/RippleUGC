/**
 * Imperative full-screen ripple overlay — v4 (owner storyboard, 2026-07-17):
 *
 *   1. the screen starts completely white
 *   2. a small dot appears at the center and MERGES into the background
 *   3. as it merges, a vector field of smooth water waves lights up blue and
 *      extends from the center to the screen edges — a real damped 2D
 *      wave-equation simulation (multiple superposed ripples), not stamped
 *      CSS rings
 *   4. everything fades in — the overlay fades out over the settled page
 *
 * Fast by design: the reveal may start at RO_REVEAL_READY_MS (900ms) and the
 * fade is RO_REVEAL_MS (350ms) — typical total ~1.25s, down from v3's ~2.1s
 * minimum. On slow loads, sparse ambient droplets keep the water alive
 * (data-rlo-idle flips for tests) instead of stretching a fixed timeline.
 *
 * WHY module-level + body-mounted (unchanged from v3): route loading.tsx
 * files are Suspense fallbacks that React yanks the instant content resolves;
 * the refcounted overlay OUTLIVES the React unmount, so the water always
 * settles before the page is revealed.
 *
 * PHYSICS: damped wave equation u'' = c²∇²u on a coarse grid (Float32Array
 * double buffer), WAVE_SUBSTEPS per frame. Center impulses fire at
 * RO4_DROP_TIMES_MS with decaying amplitudes (a droplet's successive
 * rebounds), superposing into a multi-ripple wave train. Rendered as smooth
 * engraved vector rings concentric with the wave origin: each ring is one
 * stroked path whose radius swells with the bilinearly-sampled surface
 * height and whose ink deepens with wave amplitude — calm water is a faint
 * engraved field; wave energy lights the rings up blue. The sim core is
 * exported as pure functions and unit-tested directly (propagation speed,
 * damping, superposition, bilinear sampling) — jsdom has no canvas 2d
 * context, so in tests the overlay keeps the plain veil and the exact same
 * lifecycle/timers.
 *
 * Brand color note: the water tints from --color-primary, but a very light
 * brand primary would be invisible on the white veil (the same failure class
 * as the themed-button contrast bug, 2026-07-17) — light primaries are
 * blended toward the default ripple blue before building the ramp.
 *
 * Reduced motion: plain veil; release → RO_REDUCED_FADE_MS opacity fade.
 * SSR: acquiring on the server is a no-op returning a no-op.
 */

/* ── v3 constants — still consumed by the BOUNDED (in-tree, section-level)
 *    mode in ripple-loader.tsx, which keeps the pure-CSS choreography ──── */
export const RO_CALM_MS = 150
export const RO_DROP_FALL_MS = 410
export const RO_IMPACT_MS = RO_CALM_MS + RO_DROP_FALL_MS // 560
export const RO_SPLASH_MS = 240
export const RO_CREST_DELAYS_MS = [0, 210, 460] as const
export const RO_CREST_TRAVEL_MS = [1450, 1900, 2400] as const
export const RO_CREST_PEAK_OPACITY = [0.34, 0.22, 0.13] as const
export const RO_CREST_FINAL_SCALE = [1, 0.9, 0.78] as const
export const RO_WOBBLE_MS = 900
export const RO_IDLE_AT_MS = 3000 // bounded-mode breathing swells only

/* ── v4 managed-overlay timeline ────────────────────────────────────────── */
export const RO4_DOT_IN_MS = 200 // dot fully visible
export const RO4_DOT_MERGED_MS = 620 // dot fully dissolved into the water
export const RO4_DROP_TIMES_MS = [230, 430, 640] as const // impulse schedule
export const RO4_DROP_AMPLITUDES = [1, 0.55, 0.3] as const // decaying rebounds
export const RO4_IDLE_AT_MS = 1500 // ambient droplets begin on slow loads
export const RO4_AMBIENT_EVERY_MS = 700
export const RO_REVEAL_READY_MS = 900 // earliest reveal — wavefront ≈ at edges
export const RO_REVEAL_MS = 350 // "everything fades in"
export const RO_RELEASE_GRACE_MS = 120 // re-acquire window cancelling a reveal
export const RO_REDUCED_FADE_MS = 200

/* ── wave-equation core (pure, unit-tested) ─────────────────────────────── */
export const WAVE_C2 = 0.3 // c² — must stay < 0.5 for numerical stability
export const WAVE_DAMPING = 0.992
export const WAVE_SUBSTEPS = 3 // sim steps per rendered frame

export interface WaveField {
  cols: number
  rows: number
  /** current surface height */
  cur: Float32Array
  /** previous step (velocity is implicit in cur - prev) */
  prev: Float32Array
}

export function createWaveField(cols: number, rows: number): WaveField {
  return {
    cols,
    rows,
    cur: new Float32Array(cols * rows),
    prev: new Float32Array(cols * rows),
  }
}

/** Gaussian droplet bump. prev gets a smaller copy so the bump starts with
 *  outward velocity instead of oscillating in place. */
export function addImpulse(
  field: WaveField,
  cx: number,
  cy: number,
  amp: number,
  radius = 2.4
): void {
  const { cols, rows, cur, prev } = field
  const reach = radius * 3
  const r2 = radius * radius
  // ceil/floor bounds keep the loop on integer indices for fractional centers
  for (let y = Math.max(1, Math.ceil(cy - reach)); y <= Math.min(rows - 2, Math.floor(cy + reach)); y++) {
    for (let x = Math.max(1, Math.ceil(cx - reach)); x <= Math.min(cols - 2, Math.floor(cx + reach)); x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy)
      const bump = amp * Math.exp(-d2 / r2)
      const i = y * cols + x
      cur[i] += bump
      prev[i] += bump * 0.55
    }
  }
}

/** One integration substep: u_next = 2u - u_prev + c²∇²u, then damping.
 *  Edges are held at 0 (fixed boundary) — the reveal starts as the front
 *  arrives, so the slight reflection never dominates. */
export function stepWaveField(field: WaveField): void {
  const { cols, rows, cur, prev } = field
  // prev's array is recycled as the "next" buffer, then the two are swapped.
  const next = prev
  for (let y = 1; y < rows - 1; y++) {
    const row = y * cols
    for (let x = 1; x < cols - 1; x++) {
      const i = row + x
      const lap = cur[i - 1] + cur[i + 1] + cur[i - cols] + cur[i + cols] - 4 * cur[i]
      next[i] = (2 * cur[i] - next[i] + WAVE_C2 * lap) * WAVE_DAMPING
    }
  }
  field.prev = cur
  field.cur = next
}

/** Σu² over the field — test/diagnostic helper. */
export function fieldEnergy(field: WaveField): number {
  let sum = 0
  for (let i = 0; i < field.cur.length; i++) sum += field.cur[i] * field.cur[i]
  return sum
}

/** Bilinear surface-height sample at fractional cell coordinates. Points on
 *  or beyond the outer cell ring read 0 — the boundary is pinned anyway. */
export function sampleWaveField(field: WaveField, fx: number, fy: number): number {
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  if (x0 < 0 || y0 < 0 || x0 >= field.cols - 1 || y0 >= field.rows - 1) return 0
  const tx = fx - x0
  const ty = fy - y0
  const i = y0 * field.cols + x0
  const a = field.cur[i]
  const b = field.cur[i + 1]
  const c = field.cur[i + field.cols]
  const d = field.cur[i + field.cols + 1]
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty
}

/* ── rendering constants ────────────────────────────────────────────────── */
const RAMP_STEPS = 24
const GAIN = 8 // peak |height| → intensity, pre-curve
const GAMMA = 1.7 // >1 suppresses the wake so only real crests light up
const RING_SPACING = 16 // px between engraved rings
const RING_DISPLACE = 12 // px of radial swell per unit surface height
const TARGET_CELLS = 20000 // sim-lattice resolution budget
const DEFAULT_BLUE: [number, number, number] = [37, 99, 235] // #2563eb
const LIGHT_BLUE: [number, number, number] = [219, 234, 254] // #dbeafe

const STYLE_ID = "rl-overlay-style"

const overlayCss = `
@keyframes rlo-fade {
  from { opacity: 1; }
  to   { opacity: 0; }
}
.rlo-veil {
  position: absolute;
  inset: 0;
  background: var(--background, #fff);
}
.rlo-veil.rlo-open-reduced {
  animation: rlo-fade ${RO_REDUCED_FADE_MS}ms ease-out both;
}
@media (prefers-reduced-motion: reduce) {
  .rlo-canvas { display: none !important; }
}
`

interface OverlayState {
  node: HTMLDivElement
  canvas: HTMLCanvasElement | null
  ctx: CanvasRenderingContext2D | null
  field: WaveField | null
  cellPx: number
  width: number
  height: number
  createdAt: number
  startPerf: number
  rafId: number | null
  idleTimer: ReturnType<typeof setTimeout> | null
  idle: boolean
  dropsFired: number
  lastAmbientAt: number
  ramp: string[]
  baseRing: string
  dotRgb: [number, number, number]
  reduced: boolean
}

let state: OverlayState | null = null
let holderCount = 0
let revealing = false
let revealDelayTimer: ReturnType<typeof setTimeout> | null = null
let finishTimer: ReturnType<typeof setTimeout> | null = null

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

/* Timer/RAF callbacks can outlive a jsdom test environment (RTL cleanup
 * releases the overlay, then the file's environment tears down before the
 * real-time grace elapses). Post-teardown DOM access would surface as an
 * unhandled teardown error in vitest — bail out instead. */
function domAlive(): boolean {
  return typeof document !== "undefined" && !!document.body
}

/* ── color resolution ───────────────────────────────────────────────────── */

function parseColor(ctx: CanvasRenderingContext2D, raw: string): [number, number, number] {
  ctx.fillStyle = "#2563eb"
  try {
    if (raw) ctx.fillStyle = raw
  } catch {
    /* invalid custom property value — keep fallback */
  }
  const s = String(ctx.fillStyle)
  const hex = /^#([0-9a-f]{6})$/i.exec(s)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(s)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  return [...DEFAULT_BLUE]
}

function mix(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

function buildRamp(ctx: CanvasRenderingContext2D): {
  ramp: string[]
  baseRing: string
  dotRgb: [number, number, number]
} {
  const raw =
    getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()
  let deep = parseColor(ctx, raw)
  const luminance = (0.2126 * deep[0] + 0.7152 * deep[1] + 0.0722 * deep[2]) / 255
  // A light brand primary would be invisible water on the white veil — the
  // same failure class as the themed-button contrast bug. Pull it blue-ward.
  if (luminance > 0.7) deep = mix(deep, DEFAULT_BLUE, 0.65)
  const ramp: string[] = []
  for (let s = 0; s < RAMP_STEPS; s++) {
    const t = s / (RAMP_STEPS - 1)
    const [r, g, b] = mix(LIGHT_BLUE, deep, t)
    const alpha = (0.1 + 0.9 * t).toFixed(3)
    ramp.push(`rgba(${r}, ${g}, ${b}, ${alpha})`)
  }
  const [br, bg, bb] = mix(LIGHT_BLUE, deep, 0.3)
  return { ramp, baseRing: `rgba(${br}, ${bg}, ${bb}, 0.06)`, dotRgb: deep }
}

/* ── simulation + render loop ───────────────────────────────────────────── */

function initSim(s: OverlayState): void {
  const w = window.innerWidth || 1280
  const h = window.innerHeight || 800
  const cell = Math.max(7, Math.ceil(Math.sqrt((w * h) / TARGET_CELLS)))
  const cols = Math.floor(w / cell) + 2
  const rows = Math.floor(h / cell) + 2
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75)
  const canvas = s.canvas!
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  // A canvas is a replaced element: without explicit CSS size it renders at
  // its dpr-scaled intrinsic size, pushing the drawing off-center.
  canvas.style.width = `${w}px`
  canvas.style.height = `${h}px`
  s.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
  s.field = createWaveField(cols, rows)
  s.cellPx = cell
  s.width = w
  s.height = h
  const colors = buildRamp(s.ctx!)
  s.ramp = colors.ramp
  s.baseRing = colors.baseRing
  s.dotRgb = colors.dotRgb
}

function renderFrame(s: OverlayState, t: number): void {
  const ctx = s.ctx!
  const field = s.field!
  const cell = s.cellPx
  ctx.clearRect(0, 0, s.width, s.height)

  // The center dot: appears, then dissolves outward — "merges with the
  // background" — exactly as its impulses raise the water around it.
  if (t < RO4_DOT_MERGED_MS) {
    const fadeIn = Math.min(1, t / RO4_DOT_IN_MS)
    const merge =
      t <= RO4_DOT_IN_MS ? 0 : (t - RO4_DOT_IN_MS) / (RO4_DOT_MERGED_MS - RO4_DOT_IN_MS)
    const alpha = fadeIn * (1 - merge)
    if (alpha > 0.01) {
      const [r, g, b] = s.dotRgb
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`
      ctx.beginPath()
      ctx.arc(s.width / 2, s.height / 2, 4 + merge * 10, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // Engraved concentric rings centered on screen, each drawn as one smooth
  // vector path whose radius swells with the local surface height. Waves
  // launched from the center cross every angle of a ring simultaneously, so
  // a single stroke style per ring is exact: rings light up ink-blue and
  // bulge outward as each wavefront passes through them.
  const cx = s.width / 2
  const cy = s.height / 2
  const maxR = Math.hypot(cx, cy) + RING_SPACING
  for (let r = RING_SPACING; r <= maxR; r += RING_SPACING) {
    // ~9px of arc per sample keeps the path visually smooth at every radius.
    const n = Math.max(48, Math.min(220, (r * 0.7) | 0))
    let peak = 0
    ctx.beginPath()
    for (let k = 0; k <= n; k++) {
      const a = ((k % n) / n) * Math.PI * 2
      const cos = Math.cos(a)
      const sin = Math.sin(a)
      const u = sampleWaveField(field, (cx + cos * r) / cell, (cy + sin * r) / cell)
      const au = u < 0 ? -u : u
      if (au > peak) peak = au
      const rr = r + u * RING_DISPLACE
      if (k === 0) ctx.moveTo(cx + cos * rr, cy + sin * rr)
      else ctx.lineTo(cx + cos * rr, cy + sin * rr)
    }
    // Gamma-curved peak response with √r spreading compensation: a 2D front
    // thins as 1/√r, so without the boost it dies visually before reaching
    // the edges; with it, crests stay inked to the corners while the wake
    // still fades back into the paper.
    const intensity = Math.min(1, Math.pow(peak * GAIN * Math.sqrt(r / 140), GAMMA))
    if (intensity > 0.04) {
      ctx.strokeStyle = s.ramp[Math.min(RAMP_STEPS - 1, (intensity * RAMP_STEPS) | 0)]
      ctx.lineWidth = 1 + 1.8 * intensity
    } else {
      ctx.strokeStyle = s.baseRing
      ctx.lineWidth = 1
    }
    ctx.stroke()
  }
}

function frame(): void {
  if (!domAlive() || !state) return
  const s = state
  const { ctx, field } = s
  if (!ctx || !field) return
  const t = performance.now() - s.startPerf

  // Exact screen center in cell coordinates — the renderer's rings share
  // this origin, so the wavefronts and rings stay concentric.
  const cx = s.width / 2 / s.cellPx
  const cy = s.height / 2 / s.cellPx
  while (s.dropsFired < RO4_DROP_TIMES_MS.length && t >= RO4_DROP_TIMES_MS[s.dropsFired]) {
    addImpulse(field, cx, cy, RO4_DROP_AMPLITUDES[s.dropsFired] * 1.4)
    s.dropsFired++
  }
  // Slow loads: sparse ambient droplets — rain on calm water, never a replay.
  if (s.idle && t - s.lastAmbientAt >= RO4_AMBIENT_EVERY_MS) {
    s.lastAmbientAt = t
    const rx = 2 + Math.floor(Math.random() * (field.cols - 4))
    const ry = 2 + Math.floor(Math.random() * (field.rows - 4))
    addImpulse(field, rx, ry, 0.25, 1.8)
  }

  for (let i = 0; i < WAVE_SUBSTEPS; i++) stepWaveField(field)
  renderFrame(s, t)
  s.rafId = requestAnimationFrame(frame)
}

/* ── overlay lifecycle ──────────────────────────────────────────────────── */

function createOverlay(): void {
  const reduced = prefersReducedMotion()
  const node = document.createElement("div")
  node.dataset.testid = "ripple-overlay"
  node.dataset.phase = reduced ? "reduced" : "running"
  node.dataset.rloIdle = "false"
  node.setAttribute("aria-hidden", "true")
  Object.assign(node.style, {
    position: "fixed",
    inset: "0",
    zIndex: "60",
    pointerEvents: "none",
    contain: "strict",
  } as Partial<CSSStyleDeclaration>)

  if (!document.getElementById(STYLE_ID)) {
    const styleEl = document.createElement("style")
    styleEl.id = STYLE_ID
    styleEl.textContent = overlayCss
    document.head.appendChild(styleEl)
  }

  const veil = document.createElement("div")
  veil.className = "rlo-veil"
  veil.dataset.testid = "rlo-veil"
  veil.setAttribute("aria-hidden", "true")
  node.appendChild(veil)

  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  if (!reduced) {
    canvas = document.createElement("canvas")
    canvas.className = "rlo-canvas"
    canvas.dataset.testid = "rlo-canvas"
    canvas.setAttribute("aria-hidden", "true")
    Object.assign(canvas.style, { position: "absolute", inset: "0" })
    node.appendChild(canvas)
    ctx = canvas.getContext("2d") // null in jsdom → veil-only fallback
  }

  document.body.appendChild(node)

  const s: OverlayState = {
    node,
    canvas,
    ctx,
    field: null,
    cellPx: 9,
    width: 0,
    height: 0,
    createdAt: Date.now(),
    startPerf: typeof performance !== "undefined" ? performance.now() : 0,
    rafId: null,
    idleTimer: null,
    idle: false,
    dropsFired: 0,
    lastAmbientAt: 0,
    ramp: [],
    baseRing: "rgba(219, 234, 254, 0.12)",
    dotRgb: [...DEFAULT_BLUE],
    reduced,
  }
  state = s

  if (!reduced) {
    s.idleTimer = setTimeout(() => {
      if (!domAlive() || state !== s) return
      s.idle = true
      s.node.dataset.rloIdle = "true"
    }, RO4_IDLE_AT_MS)
  }

  if (ctx) {
    initSim(s)
    s.rafId = requestAnimationFrame(frame)
  }
}

function clearPendingReveal(): void {
  if (revealDelayTimer) clearTimeout(revealDelayTimer)
  revealDelayTimer = null
}

function teardownState(): void {
  if (!state) return
  if (state.rafId !== null) cancelAnimationFrame(state.rafId)
  if (state.idleTimer) clearTimeout(state.idleTimer)
  state.node.remove()
  state = null
}

function startReveal(): void {
  if (!domAlive() || !state || revealing) return
  revealing = true
  const s = state
  if (s.idleTimer) {
    clearTimeout(s.idleTimer)
    s.idleTimer = null
  }
  s.node.dataset.phase = "revealing"

  let duration = RO_REVEAL_MS
  if (s.reduced) {
    s.node.querySelector(".rlo-veil")?.classList.add("rlo-open-reduced")
    duration = RO_REDUCED_FADE_MS
  } else {
    // "everything fades in" — the page emerges under the fading water; the
    // sim keeps running through the fade so the wave train never freezes.
    s.node.style.transition = `opacity ${RO_REVEAL_MS}ms ease-out`
    s.node.style.opacity = "0"
  }

  finishTimer = setTimeout(() => {
    finishTimer = null
    teardownState()
    revealing = false
    // A holder re-acquired while the fade was in flight: fresh surface.
    if (holderCount > 0 && domAlive()) createOverlay()
  }, duration)
}

/* One cancellable timer covers both rules: never reveal inside the
 * re-acquire grace window, and never before the wavefront has had time to
 * reach the edges. Any acquire before it fires cancels it. */
function scheduleReveal(): void {
  clearPendingReveal()
  if (!state) return
  const elapsed = Date.now() - state.createdAt
  const wait = state.reduced
    ? RO_RELEASE_GRACE_MS
    : Math.max(RO_RELEASE_GRACE_MS, RO_REVEAL_READY_MS - elapsed)
  revealDelayTimer = setTimeout(() => {
    revealDelayTimer = null
    if (holderCount === 0) startReveal()
  }, wait)
}

/**
 * Acquire the full-screen ripple overlay. Returns a release function —
 * idempotent, call it when the caller's content is ready (unmount). The
 * overlay itself outlives every holder: it removes itself only after the
 * reveal completes.
 */
export function acquireRippleOverlay(): () => void {
  if (typeof document === "undefined") return () => {}
  holderCount++
  clearPendingReveal()
  if (!state && !revealing) createOverlay()
  let released = false
  return () => {
    if (released) return
    released = true
    holderCount = Math.max(0, holderCount - 1)
    if (holderCount === 0) scheduleReveal()
  }
}

/** Test-only: hard-reset module state and remove any mounted overlay. */
export function __resetRippleOverlayForTests(): void {
  clearPendingReveal()
  if (finishTimer) clearTimeout(finishTimer)
  finishTimer = null
  teardownState()
  document.getElementById(STYLE_ID)?.remove()
  holderCount = 0
  revealing = false
}
