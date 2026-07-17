/**
 * Imperative full-screen ripple overlay — v4 (owner storyboard, 2026-07-17):
 *
 *   1. the screen starts completely white
 *   2. a small dot appears at the center and MERGES into the background
 *   3. as it merges, a vector particle field of water lights up blue and the
 *      waves extend across the screen to the edges — a real damped 2D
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
 * rebounds), superposing into a multi-ripple wave train. Rendered as a
 * particle lattice: each grid node is a dot displaced by the local surface
 * gradient and tinted by amplitude — calm water stays invisible against the
 * white veil; wave energy lights up blue. The sim core is exported as pure
 * functions and unit-tested directly (propagation speed, damping,
 * superposition) — jsdom has no canvas 2d context, so in tests the overlay
 * keeps the plain veil and the exact same lifecycle/timers.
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
export const WAVE_DAMPING = 0.985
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
  const reach = Math.ceil(radius * 3)
  const r2 = radius * radius
  for (let y = Math.max(1, cy - reach); y <= Math.min(rows - 2, cy + reach); y++) {
    for (let x = Math.max(1, cx - reach); x <= Math.min(cols - 2, cx + reach); x++) {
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

/* ── rendering constants ────────────────────────────────────────────────── */
const RAMP_STEPS = 24
const GAIN = 30 // |height| → visual intensity
const DISPLACE = 12 // px of particle displacement per unit surface gradient
const TARGET_PARTICLES = 16000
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
  return { ramp, dotRgb: deep }
}

/* ── simulation + render loop ───────────────────────────────────────────── */

function initSim(s: OverlayState): void {
  const w = window.innerWidth || 1280
  const h = window.innerHeight || 800
  // Adaptive lattice spacing: dense enough to read as a particle field,
  // capped so the per-frame particle count stays bounded on large screens.
  const cell = Math.max(9, Math.ceil(Math.sqrt((w * h) / TARGET_PARTICLES)))
  const cols = Math.floor(w / cell) + 2
  const rows = Math.floor(h / cell) + 2
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75)
  const canvas = s.canvas!
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  s.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
  s.field = createWaveField(cols, rows)
  s.cellPx = cell
  s.width = w
  s.height = h
  const colors = buildRamp(s.ctx!)
  s.ramp = colors.ramp
  s.dotRgb = colors.dotRgb
}

// Per-frame flat buckets [x, y, size, ...] keyed by ramp index — avoids a
// fillStyle string assignment per particle (the dominant 2D-canvas cost).
const buckets: number[][] = Array.from({ length: RAMP_STEPS }, () => [])

function renderFrame(s: OverlayState, t: number): void {
  const ctx = s.ctx!
  const field = s.field!
  const { cols, rows, cur } = field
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

  for (const bucket of buckets) bucket.length = 0
  for (let y = 1; y < rows - 1; y++) {
    const row = y * cols
    for (let x = 1; x < cols - 1; x++) {
      const i = row + x
      const u = cur[i]
      const a = (u < 0 ? -u : u) * GAIN
      if (a < 0.05) continue
      const intensity = a > 1 ? 1 : a
      const dx = (cur[i + 1] - cur[i - 1]) * DISPLACE
      const dy = (cur[i + cols] - cur[i - cols]) * DISPLACE
      const size = 1.4 + 1.8 * intensity
      buckets[Math.min(RAMP_STEPS - 1, (intensity * RAMP_STEPS) | 0)].push(
        x * cell + dx - size / 2,
        y * cell + dy - size / 2,
        size
      )
    }
  }
  for (let s2 = 0; s2 < RAMP_STEPS; s2++) {
    const bucket = buckets[s2]
    if (bucket.length === 0) continue
    ctx.fillStyle = s.ramp[s2]
    for (let k = 0; k < bucket.length; k += 3) {
      ctx.fillRect(bucket[k], bucket[k + 1], bucket[k + 2], bucket[k + 2])
    }
  }
}

function frame(): void {
  if (!domAlive() || !state) return
  const s = state
  const { ctx, field } = s
  if (!ctx || !field) return
  const t = performance.now() - s.startPerf

  const cx = field.cols >> 1
  const cy = field.rows >> 1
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
