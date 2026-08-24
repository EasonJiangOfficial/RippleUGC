/**
 * Imperative full-screen ripple overlay — v5 (owner direction, 2026-07-17):
 * "a realistic physics animation … like literally recording a video of water."
 *
 *   1. the screen is a calm sea (the light veil IS the water surface)
 *   2. a glossy droplet free-falls to the center — real 1/2·g·t² acceleration,
 *      slight stretch as it speeds up
 *   3. impact: a cavity punches into the surface, a small crown of micro-
 *      droplets kicks up, then the cavity collapses into a rebound jet that
 *      pinches off a secondary droplet (Worthington jet) which falls back in
 *   4. ripples race outward fast enough to reach the screen edges before the
 *      reveal, glinting light blue on the moving crests
 *   5. everything fades in — the overlay fades out over the settled page
 *
 * RENDERING (the v5 change): the surface is drawn as physically-lit water.
 * Each sim cell's height gradient gives a surface normal; a fixed top-left
 * light produces diffuse shading plus a specular glint normalized so FLAT
 * water renders EXACTLY the veil color (calm sea is invisible — the screen
 * just looks white until the water moves). Crest slopes tint toward light
 * blue, troughs toward the deep brand blue. The shader writes an ImageData
 * at sim resolution and the canvas upscales it with smoothing — soft, real,
 * and cheap. The vector rings of v4 are gone: no stylization, just light on
 * moving water.
 *
 * PHYSICS (unchanged core, retuned): damped wave equation u'' = c²∇²u on a
 * Float32Array double buffer — ~4px cells, 6 substeps/frame: the wavefront
 * crosses the screen at an unhurried, real-water pace. The domain extends
 * PAD_FRAC past every screen edge and the render center-crops it, so ripples
 * exit the frame and die in off-screen sponge, never at a visible border.
 * Impulses are
 * NEGATIVE (a droplet punches a cavity; the rebound crest emerges from the
 * physics, not from a stamped ring). The sim core + shader + kinematics are
 * exported pure and unit-tested; jsdom has no canvas 2d context, so in tests
 * the overlay keeps the plain veil and the exact same lifecycle/timers.
 *
 * WHY module-level + body-mounted (unchanged from v3): route loading.tsx
 * files are Suspense fallbacks that React yanks the instant content resolves;
 * the refcounted overlay OUTLIVES the React unmount, so the water always
 * settles before the page is revealed.
 *
 * Brand color note: the water tints from --color-primary, but a very light
 * brand primary would be invisible on the light veil — light primaries are
 * blended toward the default ripple blue before shading (same failure class
 * as the themed-button contrast bug, 2026-07-17).
 *
 * Reduced motion: plain veil; release → RO_REDUCED_FADE_MS opacity fade.
 * SSR: acquiring on the server is a no-op returning a no-op.
 */

/* The v3 crest/droplet timing constants used to live here, exported only so
 * the BOUNDED (in-tree) mode of ripple-loader.tsx could replay the same
 * choreography in CSS. That mode now renders the techno-scan mark, which
 * carries its own physics, so all ten were dead and are gone. The MANAGED
 * overlay below — "the realistic ripple page switching on" — is unchanged. */

/* ── v5 managed-overlay timeline ────────────────────────────────────────── */
/** Droplet touches the surface (free-fall ends, cavity impulse fires). */
export const RO5_IMPACT_MS = 360
/** Rebound jet rises out of the collapsing cavity, then falls back. */
export const RO5_JET_START_MS = 430
export const RO5_JET_END_MS = 560
/** Secondary droplet pinches off the jet tip, flies, and lands. */
export const RO5_SECONDARY_LAUNCH_MS = 495
export const RO5_SECONDARY_LAND_MS = 720
/** Impulse schedule: impact cavity, jet fall-back, secondary-droplet landing.
 *  Amplitudes are magnitudes — they are applied as NEGATIVE (cavity) bumps. */
export const RO4_DROP_TIMES_MS = [RO5_IMPACT_MS, RO5_JET_END_MS, RO5_SECONDARY_LAND_MS] as const
export const RO4_DROP_AMPLITUDES = [1.15, 0.42, 0.2] as const // decaying rebounds
export const RO4_IDLE_AT_MS = 1500 // ambient droplets begin on slow loads
export const RO4_AMBIENT_EVERY_MS = 700
export const RO_REVEAL_READY_MS = 900 // earliest reveal — wavefront ≈ at edges
export const RO_REVEAL_MS = 350 // "everything fades in"
export const RO_RELEASE_GRACE_MS = 120 // re-acquire window cancelling a reveal
export const RO_REDUCED_FADE_MS = 200

/* ── wave-equation core (pure, unit-tested) ─────────────────────────────── */
export const WAVE_C2 = 0.3 // c² — must stay < 0.5 for numerical stability
export const WAVE_DAMPING = 0.998
export const WAVE_SUBSTEPS = 6 // sim steps per rendered frame — relaxed pace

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

/** Volume-neutral droplet bump (2D Ricker profile): a central lobe of `amp`
 *  ringed by an opposite-sign rim whose integral exactly cancels it. Water is
 *  incompressible — a cavity pushes a rim up around itself (the crown) — and
 *  the zero net volume matters numerically too: a plain gaussian injects a
 *  net displacement whose ultra-long-wavelength slosh no border sponge can
 *  absorb (it read as faint bands washing across the screen after the rings
 *  left). prev gets a smaller copy so the bump starts with outward velocity.
 *  Negative amp = cavity with a raised rim. */
export function addImpulse(
  field: WaveField,
  cx: number,
  cy: number,
  amp: number,
  radius = 2.4
): void {
  const { cols, rows, cur, prev } = field
  const sigma2 = radius * radius * 0.72 // central lobe ends near d ≈ radius
  const reach = radius * 3.5
  // ceil/floor bounds keep the loop on integer indices for fractional centers
  for (let y = Math.max(1, Math.ceil(cy - reach)); y <= Math.min(rows - 2, Math.floor(cy + reach)); y++) {
    for (let x = Math.max(1, Math.ceil(cx - reach)); x <= Math.min(cols - 2, Math.floor(cx + reach)); x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy)
      const u = d2 / (2 * sigma2)
      const bump = amp * (1 - u) * Math.exp(-u)
      const i = y * cols + x
      cur[i] += bump
      prev[i] += bump * 0.55
    }
  }
}

/** One integration substep: u_next = 2u - u_prev + c²∇²u, then damping.
 *  Edges are held at 0. Pass `edgeDamp` (per-cell factors ≤1, heavier near
 *  the border) to make the boundary ABSORB instead of reflect — open sea,
 *  not a basin: without it the front bounces back and criss-crosses into
 *  standing-wave chatter that reads as scratched glass, not water. */
export function stepWaveField(field: WaveField, edgeDamp?: Float32Array): void {
  const { cols, rows, cur, prev } = field
  // prev's array is recycled as the "next" buffer, then the two are swapped.
  const next = prev
  for (let y = 1; y < rows - 1; y++) {
    const row = y * cols
    for (let x = 1; x < cols - 1; x++) {
      const i = row + x
      const lap = cur[i - 1] + cur[i + 1] + cur[i - cols] + cur[i + cols] - 4 * cur[i]
      next[i] = (2 * cur[i] - next[i] + WAVE_C2 * lap) * WAVE_DAMPING
      if (edgeDamp) next[i] *= edgeDamp[i]
    }
  }
  field.prev = cur
  field.cur = next
}

/** Sponge-boundary damping mask: 1.0 in the interior, ramping CUBICALLY to
 *  ~0.93 per substep at the domain border. The ramp must be GENTLE: a steep
 *  damping gradient is an impedance wall that REFLECTS long-wavelength swells
 *  off the sponge's front face (v5.1 shipped a 0.85-deep quadratic ramp over
 *  a short band — measured 60% of the outgoing peak bouncing back into view).
 *  The cubic profile has zero slope at the sponge front, so the wave eases
 *  into absorption and dies before the pinned edge instead of bouncing.
 *  Pass `bandOverride` to place the whole sponge in the off-screen padding. */
export function buildEdgeDamp(cols: number, rows: number, bandOverride?: number): Float32Array {
  const damp = new Float32Array(cols * rows).fill(1)
  const band = bandOverride ?? Math.max(10, Math.round(Math.min(cols, rows) * 0.12))
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const d = Math.min(x, y, cols - 1 - x, rows - 1 - y)
      if (d < band) {
        const s = 1 - d / band
        damp[y * cols + x] = 1 - 0.07 * s * s * s
      }
    }
  }
  return damp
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

/* ── lit-water shader (pure, unit-tested) ───────────────────────────────── */

/** Fixed light: above and to the top-left, like window light on a basin. */
const LIGHT_RAW: [number, number, number] = [-0.45, -0.6, 0.75]
const LIGHT_LEN = Math.hypot(LIGHT_RAW[0], LIGHT_RAW[1], LIGHT_RAW[2])
const LX = LIGHT_RAW[0] / LIGHT_LEN
const LY = LIGHT_RAW[1] / LIGHT_LEN
const LZ = LIGHT_RAW[2] / LIGHT_LEN
/** Half-vector between the light and the straight-down viewer (Blinn spec). */
const HALF_RAW: [number, number, number] = [LX, LY, LZ + 1]
const HALF_LEN = Math.hypot(HALF_RAW[0], HALF_RAW[1], HALF_RAW[2])
const HX = HALF_RAW[0] / HALF_LEN
const HY = HALF_RAW[1] / HALF_LEN
const HZ = HALF_RAW[2] / HALF_LEN
/** N·L and N·H of perfectly flat water — shading is normalized against these
 *  so a calm surface renders EXACTLY the base color. */
const FLAT_DIFF = LZ
const FLAT_SD = HZ

const SLOPE_GAIN = 2.4 // height-gradient → normal tilt
const DIFF_GAIN = 0.8 // how hard slopes darken/brighten
const SPEC_STRENGTH = 0.9 // glint push toward white (0..1)
const TINT_SLOPE = 3.2 // slope magnitude → light-blue tint
const TINT_DEPTH = 0.6 // trough depth → deep-blue tint

export interface WaterColors {
  /** calm-water color — the veil background, so flat water disappears */
  base: [number, number, number]
  /** light-blue crest tint ("hints of light blue") */
  tint: [number, number, number]
  /** deep brand blue for troughs and the droplet body */
  deep: [number, number, number]
}

/** Per-cell radial gain compensating 1/√r geometric spreading, so crests stay
 *  visible all the way to the corners without the center blowing out. */
export function buildRadialGain(
  cols: number,
  rows: number,
  cellPx: number,
  cxPx: number,
  cyPx: number
): Float32Array {
  const gain = new Float32Array(cols * rows)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const dx = x * cellPx - cxPx
      const dy = y * cellPx - cyPx
      const r = Math.max(60, Math.hypot(dx, dy))
      gain[y * cols + x] = Math.min(2.2, 0.55 * Math.sqrt(r / 140))
    }
  }
  return gain
}

/**
 * Shade the whole field into an RGBA buffer (cols×rows, row-major, 4 bytes
 * per cell). Physically-motivated: normals from the height gradient, Lambert
 * diffuse + Blinn specular from the fixed light, blue tint by slope/depth.
 * Flat water ⇒ exactly `colors.base`, alpha 255.
 */
export function shadeWaterField(
  field: WaveField,
  gain: Float32Array,
  out: Uint8ClampedArray,
  colors: WaterColors
): void {
  const { cols, rows, cur } = field
  const [br, bg, bb] = colors.base
  const [tr, tg, tb] = colors.tint
  const [dr, dg, db] = colors.deep
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x
      const o = i * 4
      if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) {
        out[o] = br
        out[o + 1] = bg
        out[o + 2] = bb
        out[o + 3] = 255
        continue
      }
      const g = gain[i] * SLOPE_GAIN
      const gx = (cur[i + 1] - cur[i - 1]) * g
      const gy = (cur[i + cols] - cur[i - cols]) * g
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1)
      const nx = -gx * inv
      const ny = -gy * inv
      const nz = inv
      const diff = nx * LX + ny * LY + nz * LZ
      const sdRaw = (nx * HX + ny * HY + nz * HZ - FLAT_SD) / (1 - FLAT_SD)
      const spec = sdRaw > 0 ? sdRaw * sdRaw * sdRaw * SPEC_STRENGTH : 0
      const h = cur[i] * gain[i]
      const lum = 1 + (diff - FLAT_DIFF) * DIFF_GAIN
      const slopeMag = Math.sqrt(gx * gx + gy * gy)
      const depth = h < 0 ? Math.min(1, -h * TINT_DEPTH) : 0
      let tAmt = Math.min(1, slopeMag * TINT_SLOPE) * 0.9 + depth * 0.45
      if (tAmt > 1) tAmt = 1
      let r = br + (tr - br) * tAmt
      let gc = bg + (tg - bg) * tAmt
      let b = bb + (tb - bb) * tAmt
      const deepMix = depth * 0.35
      r += (dr - r) * deepMix
      gc += (dg - gc) * deepMix
      b += (db - b) * deepMix
      r *= lum
      gc *= lum
      b *= lum
      out[o] = r + (255 - r) * spec
      out[o + 1] = gc + (255 - gc) * spec
      out[o + 2] = b + (255 - b) * spec
      out[o + 3] = 255
    }
  }
}

/* ── droplet kinematics (pure, unit-tested) ─────────────────────────────── */

/** Free-fall from rest: the droplet's center y at time t (0..RO5_IMPACT_MS),
 *  starting fallDist above surfaceY and arriving exactly at impact. Real
 *  y = y₀ + ½at² shape — it drifts in, then RUSHES the last stretch. */
export function dropletFallY(t: number, surfaceY: number, fallDist: number): number {
  const p = Math.min(1, Math.max(0, t / RO5_IMPACT_MS))
  return surfaceY - fallDist * (1 - p * p)
}

/** Ballistic arc height (px above the surface) for a hop that leaves at 0,
 *  peaks at apex, and lands at 0 over `duration` ms. */
export function ballisticHeight(tSinceLaunch: number, apex: number, duration: number): number {
  const p = tSinceLaunch / duration
  if (p <= 0 || p >= 1) return 0
  return 4 * apex * p * (1 - p)
}

/* ── DOM plumbing ───────────────────────────────────────────────────────── */

const TARGET_CELLS = 200000 // sim-lattice resolution budget (padded domain)
/** The sim extends this fraction of the viewport PAST each screen edge, so
 *  ripples run off-camera and fade out there — the sponge boundary lives
 *  entirely off-screen and no "invisible barrier" is ever visible. */
const PAD_FRAC = 0.35
const DROP_R = 4.5
const CROWN_N = 9
const CROWN_LIFE_MS = 330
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
  simCanvas: HTMLCanvasElement | null
  simCtx: CanvasRenderingContext2D | null
  img: ImageData | null
  field: WaveField | null
  gain: Float32Array | null
  edgeDamp: Float32Array | null
  cellPx: number
  /** sim-grid cells of off-screen padding on each side (x / y) */
  padCols: number
  padRows: number
  /** sim-grid cells covering the visible viewport */
  visCols: number
  visRows: number
  /** droplet impact point in sim-grid coordinates (padded-grid center) */
  simCx: number
  simCy: number
  width: number
  height: number
  fallDist: number
  createdAt: number
  startPerf: number
  rafId: number | null
  idleTimer: ReturnType<typeof setTimeout> | null
  idle: boolean
  dropsFired: number
  lastAmbientAt: number
  colors: WaterColors
  reduced: boolean
  /** re-reads the palette when ThemeProvider lands the `dark` class */
  themeObserver: MutationObserver | null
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

function buildWaterColors(ctx: CanvasRenderingContext2D, veil: HTMLElement | null): WaterColors {
  const raw =
    getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()
  let deep = parseColor(ctx, raw)
  const luminance = (0.2126 * deep[0] + 0.7152 * deep[1] + 0.0722 * deep[2]) / 255
  // A light brand primary would be invisible water on the light veil — the
  // same failure class as the themed-button contrast bug. Pull it blue-ward.
  if (luminance > 0.7) deep = mix(deep, DEFAULT_BLUE, 0.65)
  let base: [number, number, number] = [255, 255, 255]
  if (veil) {
    const bg = getComputedStyle(veil).backgroundColor
    if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") base = parseColor(ctx, bg)
  }
  return { base, tint: mix(LIGHT_BLUE, deep, 0.28), deep }
}

/* ── simulation + render loop ───────────────────────────────────────────── */

export interface SimGeometry {
  cell: number
  cols: number
  rows: number
  padCols: number
  padRows: number
  visCols: number
  visRows: number
  /** sponge depth in cells — the FULL off-screen padding on the tighter axis */
  band: number
}

/** Single source of truth for the padded sim-domain geometry: the viewport
 *  plus PAD_FRAC of off-screen water on every side. Ripples leave the frame,
 *  ease into the full-padding sponge out there, and never show a boundary on
 *  camera ("extend beyond the edge and fade"). Exported so the physics can be
 *  regression-tested against the exact production geometry. */
export function computeSimGeometry(w: number, h: number): SimGeometry {
  const padX = Math.round(w * PAD_FRAC)
  const padY = Math.round(h * PAD_FRAC)
  const simW = w + 2 * padX
  const simH = h + 2 * padY
  const cell = Math.max(3, Math.ceil(Math.sqrt((simW * simH) / TARGET_CELLS)))
  const padCols = Math.ceil(padX / cell)
  const padRows = Math.ceil(padY / cell)
  const visCols = Math.ceil(w / cell) + 1
  const visRows = Math.ceil(h / cell) + 1
  return {
    cell,
    cols: visCols + 2 * padCols,
    rows: visRows + 2 * padRows,
    padCols,
    padRows,
    visCols,
    visRows,
    band: Math.max(8, Math.min(padCols, padRows)),
  }
}

function initSim(s: OverlayState): void {
  const w = window.innerWidth || 1280
  const h = window.innerHeight || 800
  const { cell, cols, rows, padCols, padRows, visCols, visRows, band } = computeSimGeometry(w, h)
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75)
  const canvas = s.canvas!
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  // A canvas is a replaced element: without explicit CSS size it renders at
  // its dpr-scaled intrinsic size, pushing the drawing off-center.
  canvas.style.width = `${w}px`
  canvas.style.height = `${h}px`
  const ctx = s.ctx!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  s.field = createWaveField(cols, rows)
  s.gain = buildRadialGain(cols, rows, cell, padCols * cell + w / 2, padRows * cell + h / 2)
  s.edgeDamp = buildEdgeDamp(cols, rows, band)
  s.cellPx = cell
  s.padCols = padCols
  s.padRows = padRows
  s.visCols = visCols
  s.visRows = visRows
  s.simCx = padCols + w / 2 / cell
  s.simCy = padRows + h / 2 / cell
  s.width = w
  s.height = h
  s.fallDist = Math.min(210, h * 0.25)
  s.colors = buildWaterColors(ctx, s.node.querySelector<HTMLElement>(".rlo-veil"))
  const simCanvas = document.createElement("canvas")
  simCanvas.width = cols
  simCanvas.height = rows
  s.simCanvas = simCanvas
  s.simCtx = simCanvas.getContext("2d")
  s.img = s.simCtx ? s.simCtx.createImageData(cols, rows) : null
}

function rgba(c: [number, number, number], a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a.toFixed(3)})`
}

/** Glossy droplet: offset white highlight over a light→deep blue body. */
function drawDrop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  stretch: number,
  colors: WaterColors,
  alpha: number
): void {
  // The body must read as a BLUE ball with a white glint — a pale center on
  // the white veil renders as an invisible disc with only a rim (v5.0 bug).
  const grad = ctx.createRadialGradient(x - r * 0.32, y - r * 0.38 * stretch, r * 0.08, x, y, r)
  grad.addColorStop(0, rgba([255, 255, 255], 0.95 * alpha))
  grad.addColorStop(0.18, rgba(colors.tint, 0.92 * alpha))
  grad.addColorStop(0.5, rgba(mix(colors.tint, colors.deep, 0.6), 0.92 * alpha))
  grad.addColorStop(1, rgba(colors.deep, 0.95 * alpha))
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.ellipse(x, y, r * 0.9, r * stretch, 0, 0, Math.PI * 2)
  ctx.fill()
}

/** Deterministic per-index pseudo-random in [0,1) — no Math.random so frames
 *  are reproducible (and screenshot-testable). */
function hash01(i: number): number {
  const s = Math.sin(i * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

function renderFrame(s: OverlayState, t: number): void {
  const ctx = s.ctx!
  const field = s.field!

  // 1. The lit water surface — shade at sim resolution, upscale smoothly.
  if (s.img && s.simCtx && s.simCanvas) {
    shadeWaterField(field, s.gain!, s.img.data, s.colors)
    s.simCtx.putImageData(s.img, 0, 0)
    ctx.clearRect(0, 0, s.width, s.height)
    // Center-crop: draw only the visible window of the padded domain, so the
    // off-screen sponge (and any boundary artifact) never appears on camera.
    ctx.drawImage(
      s.simCanvas,
      s.padCols, s.padRows, s.visCols, s.visRows,
      0, 0, s.visCols * s.cellPx, s.visRows * s.cellPx
    )
  }

  const cx = s.width / 2
  const cy = s.height / 2
  const colors = s.colors

  // 2. The falling droplet — real free-fall, stretching as it accelerates,
  //    with a soft focus shadow growing on the surface beneath it.
  if (t < RO5_IMPACT_MS) {
    const p = t / RO5_IMPACT_MS
    const y = dropletFallY(t, cy, s.fallDist)
    ctx.fillStyle = rgba(colors.deep, 0.05 + 0.08 * p * p)
    ctx.beginPath()
    ctx.ellipse(cx, cy, DROP_R * (0.7 + 0.9 * p), DROP_R * (0.35 + 0.45 * p), 0, 0, Math.PI * 2)
    ctx.fill()
    drawDrop(ctx, cx, y, DROP_R * (1 + 0.1 * p), 1 + 0.45 * p * p, colors, 1)
  }

  // 3. Crown splash: micro-droplets kicked up and out by the impact, each on
  //    its own little ballistic arc, fading as they fall back.
  if (t >= RO5_IMPACT_MS && t < RO5_IMPACT_MS + CROWN_LIFE_MS) {
    const ts = t - RO5_IMPACT_MS
    const life = ts / CROWN_LIFE_MS
    for (let i = 0; i < CROWN_N; i++) {
      const h1 = hash01(i + 1)
      const h2 = hash01(i + 101)
      const angle = ((i + h1 * 0.6) / CROWN_N) * Math.PI * 2
      const reach = 7 + (14 + 12 * h2) * life
      const px = cx + Math.cos(angle) * reach
      const py = cy + Math.sin(angle) * reach * 0.5 - ballisticHeight(ts, 15 + 18 * h1, CROWN_LIFE_MS)
      const alpha = 0.85 * (1 - life)
      ctx.fillStyle = rgba(mix(colors.tint, colors.deep, 0.5), alpha)
      ctx.beginPath()
      ctx.arc(px, py, 2 - 1.1 * life, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // 4. Rebound jet: the cavity collapses and throws a tapering column up.
  if (t >= RO5_JET_START_MS && t <= RO5_JET_END_MS) {
    const phase = (t - RO5_JET_START_MS) / (RO5_JET_END_MS - RO5_JET_START_MS)
    const jetH = s.fallDist * 0.22 * Math.sin(Math.PI * phase)
    if (jetH > 1) {
      const grad = ctx.createLinearGradient(cx, cy, cx, cy - jetH)
      grad.addColorStop(0, rgba(colors.deep, 0.55))
      grad.addColorStop(1, rgba(colors.tint, 0.85))
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.ellipse(cx, cy - jetH / 2, 2.6 - 0.9 * phase, jetH / 2 + 2.4, 0, 0, Math.PI * 2)
      ctx.fill()
      drawDrop(ctx, cx, cy - jetH, 2.8, 1, colors, 0.9)
    }
  }

  // 5. Secondary droplet: pinches off the jet tip, hops, and falls back in.
  if (t >= RO5_SECONDARY_LAUNCH_MS && t <= RO5_SECONDARY_LAND_MS) {
    const ts = t - RO5_SECONDARY_LAUNCH_MS
    const hop = ballisticHeight(ts, s.fallDist * 0.13, RO5_SECONDARY_LAND_MS - RO5_SECONDARY_LAUNCH_MS)
    const baseH = t <= RO5_JET_END_MS
      ? s.fallDist * 0.22 * Math.sin(Math.PI * ((t - RO5_JET_START_MS) / (RO5_JET_END_MS - RO5_JET_START_MS)))
      : 0
    drawDrop(ctx, cx, cy - baseH - hop, 3.2, 1.05, colors, 0.95)
  }
}

function frame(): void {
  if (!domAlive() || !state) return
  const s = state
  const { ctx, field } = s
  if (!ctx || !field) return
  const t = performance.now() - s.startPerf

  // Exact screen center in PADDED-grid coordinates — impulses share the
  // droplet's impact point, so the splash and the wave train stay concentric.
  const cx = s.simCx
  const cy = s.simCy
  while (s.dropsFired < RO4_DROP_TIMES_MS.length && t >= RO4_DROP_TIMES_MS[s.dropsFired]) {
    // Negative: a droplet punches a CAVITY; the crest is the physical rebound.
    // Wide gaussians → long-wavelength swells (thin impulses make thin,
    // scratchy rings — real drop ripples are broad).
    const first = s.dropsFired === 0
    addImpulse(field, cx, cy, -RO4_DROP_AMPLITUDES[s.dropsFired], first ? 7 : 4.6)
    s.dropsFired++
  }
  // Slow loads: sparse ambient droplets — rain on calm water, never a replay.
  if (s.idle && t - s.lastAmbientAt >= RO4_AMBIENT_EVERY_MS) {
    s.lastAmbientAt = t
    const rx = 2 + Math.floor(Math.random() * (field.cols - 4))
    const ry = 2 + Math.floor(Math.random() * (field.rows - 4))
    addImpulse(field, rx, ry, -0.22, 3)
  }

  for (let i = 0; i < WAVE_SUBSTEPS; i++) stepWaveField(field, s.edgeDamp ?? undefined)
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
    simCanvas: null,
    simCtx: null,
    img: null,
    field: null,
    gain: null,
    edgeDamp: null,
    cellPx: 4,
    padCols: 0,
    padRows: 0,
    visCols: 0,
    visRows: 0,
    simCx: 0,
    simCy: 0,
    width: 0,
    height: 0,
    fallDist: 260,
    createdAt: Date.now(),
    startPerf: typeof performance !== "undefined" ? performance.now() : 0,
    rafId: null,
    idleTimer: null,
    idle: false,
    dropsFired: 0,
    lastAmbientAt: 0,
    colors: { base: [255, 255, 255], tint: [...LIGHT_BLUE], deep: [...DEFAULT_BLUE] },
    reduced,
    themeObserver: null,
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
    // MOUNT RACE, same class as components/auth/RippleField.tsx: ThemeProvider
    // adds `dark` to <html> in an effect that runs AFTER this overlay mounts,
    // so the single read in buildWaterColors() sampled the LIGHT --background
    // (#f7f7f5) and painted a white sheet of water over every dark page. The
    // veil is fine on its own (plain `var(--background)`, re-evaluated by CSS);
    // only the canvas caches. Re-read whenever the class list changes.
    s.themeObserver = new MutationObserver(() => {
      if (!domAlive() || state !== s || !s.ctx) return
      s.colors = buildWaterColors(s.ctx, s.node.querySelector<HTMLElement>(".rlo-veil"))
    })
    s.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    })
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
  state.themeObserver?.disconnect()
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
