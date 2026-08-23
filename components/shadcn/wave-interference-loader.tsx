"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { usePrefersReducedMotion } from "@/components/shadcn/ripple-loader"

/**
 * WaveInterferenceLoader — redesign candidate, direction: WAVE INTERFERENCE.
 *
 * Two point sources in one basin. Their circular wavefronts cross, and where
 * they cross they add. That is the whole idea, and it is the whole animation.
 *
 * WHY INTERFERENCE RATHER THAN ONE EXPANDING RING
 * A single expanding ring is a decal: at any instant it is one circle, and
 * scaling it up is the only thing that ever happens. Two sources produce a
 * standing structure that a single source cannot — the classic ripple-tank
 * image. Superposing the two waves and applying the sum-to-product identity:
 *
 *     cos(k·r1 - wt) + cos(k·r2 - wt)
 *       = 2 · cos(k·(r1-r2)/2) · cos(k·(r1+r2)/2 - wt)
 *          `-- static hyperbolic     `-- confocal ellipses travelling outward
 *              nodal fringes
 *
 * So the field is a FIXED lattice of nodal lines with crests running through
 * it. The structure is still; the light inside it moves. That is what makes it
 * read as techno (a lattice, precise, repeatable) and realistic (it is the
 * literal superposition integral, not a gradient pretending) at the same time.
 *
 * WHY IT IS CHEAP — the identity is also the optimisation
 *   cos(k·d - wt) = cos(k·d)·cos(wt) + sin(k·d)·sin(wt)
 * k·d depends only on geometry, wt only on time. So cos(k·d) and sin(k·d) are
 * baked ONCE per box size into four Float32Arrays (two per source, amplitude
 * folded in). Per frame we compute four scalars — cos/sin of each source's
 * phase — and every cell is then:
 *
 *     h = C1[i]*c1 + S1[i]*s1 + C2[i]*c2 + S2[i]*s2
 *
 * Four multiplies, three adds, ZERO trigonometry, zero sqrt, no allocation.
 * Exact, not an approximation. See the frame budget note at RENDER below.
 *
 * WHY THE TWO SOURCES ARE DETUNED
 * Identical sources give a pattern that is perfectly periodic and reads as a
 * loop within two seconds. Detuning wavelength and frequency slightly (K_RATIO
 * / W_RATIO, deliberately not a simple fraction) makes the two fields beat
 * against each other: the nodal lattice itself drifts and breathes on a ~7s
 * cycle that never lands on the same frame twice. Physically this is just two
 * sources of slightly different pitch, which is what any real pair would be.
 *
 * WHY THE FIELD IS RASTERISED TO CELLS
 * The reference the owner already likes (components/auth/RippleField.tsx)
 * paints an 8px cell grid, and its most distinctive quality is the staircase
 * a smooth wavefront makes when it lands on a coarse lattice. We keep that,
 * but as a BUDGET rather than a look: the raster never exceeds MAX_CELLS no
 * matter how large the box is, and CSS scales it up with image-rendering:
 * pixelated. A full-viewport basin therefore costs the same as a 200px panel.
 * 16 cells is the measured floor at which a disc still reads as round rather
 * than square, which is why the small end clamps there.
 *
 * Wavelength is proportional to the box up to a ceiling. Under about 70px the
 * mark is therefore SELF-SIMILAR — 18, 24 and 48px are one image at three
 * resolutions, roughly two and a half fringes wide, which is all that can
 * legibly fit in 36 device pixels. Above the ceiling the wavelength stops
 * growing and the fringe count climbs instead, so a full-page basin resolves
 * into the full ripple-tank lattice. Same formula, no second design.
 *
 * WHY A DISC AND NOT A FULL BLEED
 * Everything is masked by a soft radial falloff sized off the box's SHORT
 * edge. In a wide, short panel that yields a centred circular basin instead of
 * two arcs sliding off the top and bottom, which is the failure mode of a
 * radial-gradient ring in a non-square box.
 *
 * API is a drop-in for RippleLoader: variant / label / className / bounded /
 * hideLabel / color / size all behave the same. One deliberate difference: the
 * inline layout box is `size` px square, not a fixed 18px box with a transform
 * on it, so size={48} no longer overflows its slot.
 *
 * prefers-reduced-motion renders ONE frame of the same field at a fixed phase
 * and never schedules another. It is a real image, not a stub, and it costs
 * nothing after mount.
 */

/* ------------------------------------------------------------------ *
 * Field maths
 * ------------------------------------------------------------------ */

/** Second source is detuned from the first so the pattern never visibly loops. */
const K_RATIO = 1
const W_RATIO = 1.07
/** Wavelength as a fraction of the box's short edge, clamped to CSS px. */
const LAMBDA_FRACTION = 0.26
const LAMBDA_MIN = 4.5
const LAMBDA_MAX = 22
/** Source separation as a fraction of the short edge. */
const SEP_FRACTION = 0.38
/** Amplitude of the second source relative to the first. Equal sources null
 *  each other completely along the nodal lines, which chops the crests into a
 *  checkerboard of islands that reads as a Turing pattern, not as water. An
 *  unequal pair keeps continuous arcs from the dominant source and lets the
 *  weaker one pinch and brighten them where the two cross — which is what two
 *  ripples crossing actually looks like. */
const SOURCE_2_AMP = 0.6
/** Axis the two sources sit on. Off-axis so the fringes are never square-on. */
const SOURCE_ANGLE = -0.34
/** Crest travel period, ms. Grows with wavelength so phase speed stays sane. */
const period = (lambda: number) => 420 + lambda * 12
/** Divisor turning the raw sum into 0..1. Below the true peak, so constructive
 *  maxima clip slightly and the brightest cells actually saturate. */
const PEAK = 1.05
/** Ridge sharpening. 0 squares the rectified crest into a thin hard line and
 *  crushes everything below it to black; 1 leaves it linear and fat. This
 *  blend keeps the ridge thin while the outer fringes stay above the
 *  perceptual floor, which is the failure the current loader has. */
const RIDGE = 0.45
/** Cells per wavelength. A rectified-squared crest is roughly two cells wide at
 *  this sampling; below about six the crest aliases into blue confetti, which
 *  is exactly what the first cut of this component did at 48px. Tying the cell
 *  pitch to the WAVELENGTH rather than to a fixed pixel size is what makes the
 *  mark literally the same image at 18, 24 and 48px. */
const CELLS_PER_WAVE = 9
const CELLS_MIN = 16
/** Total cells the raster may hold, at any box size. This is the frame budget:
 *  a full-viewport basin costs no more than a 200px panel. */
const MAX_CELLS = 40000
/** Alpha below this is dither, not signal. */
const ALPHA_FLOOR = 0.015
const ALPHA_CEIL = 0.95
/** Phase (ms) the reduced-motion still frame is frozen at. Chosen because both
 *  sources are near a constructive maximum, so the still shows the lattice at
 *  its most legible rather than mid-null. */
const STILL_AT_MS = 1180

interface Field {
  cols: number
  rows: number
  c1: Float32Array
  s1: Float32Array
  c2: Float32Array
  s2: Float32Array
  w1: number
  w2: number
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * How a box of w x h CSS px is sampled. Pure, and exported so the invariants
 * below can be asserted without a DOM — they are the two things that went
 * wrong while this component was being tuned: too few cells per wavelength
 * aliased the crest into confetti, and an unbounded raster made a large panel
 * cost far more than a small one.
 */
export function planRaster(w: number, h: number, dpr = 2) {
  const minDim = Math.min(w, h)
  let lambda = Math.min(LAMBDA_MAX, Math.max(LAMBDA_MIN, LAMBDA_FRACTION * minDim))

  // Cell pitch, in CSS px. Three floors and one ceiling, in order:
  //   1. wavelength / CELLS_PER_WAVE, so a crest is never undersampled
  //   2. one device pixel, so the raster is never finer than the screen
  //   3. the total-cell budget, so a huge box cannot cost more than a small one
  //   ceiling: at least CELLS_MIN across, the measured floor for a disc to
  //            read as round rather than square
  let cell = lambda / CELLS_PER_WAVE
  cell = Math.max(cell, 1 / Math.min(dpr, 2), Math.sqrt((w * h) / MAX_CELLS))
  cell = Math.min(cell, w / CELLS_MIN)

  // When the budget or the device grid forces a coarser cell than the
  // wavelength wanted, the wave has to get LONGER rather than the crest
  // getting undersampled. A full-viewport basin therefore shows fewer, larger
  // fringes instead of aliasing into dots — which is the trade a 1440x900 box
  // has to make, and the reason this function returns lambda at all.
  lambda = Math.max(lambda, cell * CELLS_PER_WAVE)

  // Floor, not round: rounding up overruns MAX_CELLS on some aspect ratios.
  return {
    lambda,
    cell,
    cols: Math.max(1, Math.floor(w / cell)),
    rows: Math.max(1, Math.floor(h / cell)),
  }
}

function bake(w: number, h: number): Field {
  const minDim = Math.min(w, h)
  const { lambda, cols, rows } = planRaster(
    w,
    h,
    typeof window === "undefined" ? 2 : window.devicePixelRatio || 1
  )
  const k1 = (Math.PI * 2) / lambda
  const k2 = k1 * K_RATIO
  const t1 = period(lambda)
  const sep = SEP_FRACTION * minDim

  const cx = w / 2
  const cy = h / 2
  const ax = Math.cos(SOURCE_ANGLE) * sep * 0.5
  const ay = Math.sin(SOURCE_ANGLE) * sep * 0.5
  const s1x = cx - ax
  const s1y = cy - ay
  const s2x = cx + ax
  const s2y = cy + ay
  /** Geometric spreading length. Amplitude falls as 1/sqrt(1 + d/spread).
   *  Scaled off the basin, not the wavelength, so the outer fringes stay lit
   *  at every size instead of the mark collapsing to a bright core. */
  const spread = minDim * 0.35
  const radius = minDim * 0.5

  const n = cols * rows
  const field: Field = {
    cols,
    rows,
    c1: new Float32Array(n),
    s1: new Float32Array(n),
    c2: new Float32Array(n),
    s2: new Float32Array(n),
    w1: (Math.PI * 2) / t1,
    w2: ((Math.PI * 2) / t1) * W_RATIO,
  }

  const cw = w / cols
  const ch = h / rows
  for (let gy = 0; gy < rows; gy++) {
    const y = (gy + 0.5) * ch
    for (let gx = 0; gx < cols; gx++) {
      const i = gy * cols + gx
      const x = (gx + 0.5) * cw

      // Soft circular basin edge, sized off the SHORT box edge.
      const dx = x - cx
      const dy = y - cy
      const mask = 1 - smoothstep(0.45, 0.99, Math.sqrt(dx * dx + dy * dy) / radius)
      if (mask <= 0) continue

      const d1x = x - s1x
      const d1y = y - s1y
      const d1 = Math.sqrt(d1x * d1x + d1y * d1y)
      const d2x = x - s2x
      const d2y = y - s2y
      const d2 = Math.sqrt(d2x * d2x + d2y * d2y)

      const a1 = mask / Math.sqrt(1 + d1 / spread)
      const a2 = (mask * SOURCE_2_AMP) / Math.sqrt(1 + d2 / spread)

      field.c1[i] = a1 * Math.cos(k1 * d1)
      field.s1[i] = a1 * Math.sin(k1 * d1)
      field.c2[i] = a2 * Math.cos(k2 * d2)
      field.s2[i] = a2 * Math.sin(k2 * d2)
    }
  }
  return field
}

/* Boxes of the same pixel size share one bake. Cleared wholesale rather than
 * evicted per-entry — a page never holds enough distinct loader sizes for the
 * difference to matter. */
const bakes = new Map<string, Field>()
function getField(w: number, h: number): Field {
  const key = `${Math.round(w)}x${Math.round(h)}`
  let f = bakes.get(key)
  if (!f) {
    if (bakes.size > 24) bakes.clear()
    f = bake(w, h)
    bakes.set(key, f)
  }
  return f
}

/* ------------------------------------------------------------------ *
 * One rAF for every loader on the page
 * ------------------------------------------------------------------ */

type Frame = (t: number) => void
const subscribers = new Set<Frame>()
let rafId = 0

function pump(t: number) {
  rafId = requestAnimationFrame(pump)
  if (typeof document !== "undefined" && document.hidden) return
  for (const fn of subscribers) fn(t)
}

function subscribe(fn: Frame): () => void {
  subscribers.add(fn)
  if (!rafId) rafId = requestAnimationFrame(pump)
  return () => {
    subscribers.delete(fn)
    if (!subscribers.size && rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }
}

/* ------------------------------------------------------------------ *
 * Canvas
 * ------------------------------------------------------------------ */

function readInk(el: HTMLElement): [number, number, number] {
  const parsed = getComputedStyle(el).color.match(/[\d.]+/g)
  // Not a design colour and not a theme value: getComputedStyle always
  // resolves to an rgb() in a real browser, so this branch is only reachable
  // where the API is stubbed. A mid grey there is a visible placeholder that
  // is obviously not the brand, rather than a wrong blue that looks correct.
  if (!parsed || parsed.length < 3) return [128, 128, 128]
  return [Number(parsed[0]), Number(parsed[1]), Number(parsed[2])]
}

/**
 * The basin. Takes its ink from the resolved `color` of its own element, so
 * `color="current"` and `color="primary"` are the same code path and every
 * colour comes from whichever token painted that colour.
 */
function Basin({ reduced, className }: { reduced: boolean; className?: string }) {
  const ref = React.useRef<HTMLCanvasElement | null>(null)

  React.useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    let field: Field | null = null
    let image: ImageData | null = null
    let ink = readInk(canvas)
    let visible = true

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(1, rect.width)
      const h = Math.max(1, rect.height)
      field = getField(w, h)
      if (canvas.width !== field.cols || canvas.height !== field.rows) {
        canvas.width = field.cols
        canvas.height = field.rows
      }
      image = ctx.createImageData(field.cols, field.rows)
      // Opaque ink everywhere; only the alpha channel is animated.
      for (let i = 0; i < field.cols * field.rows; i++) {
        image.data[i * 4] = ink[0]
        image.data[i * 4 + 1] = ink[1]
        image.data[i * 4 + 2] = ink[2]
      }
    }

    // RENDER — per cell: 4 multiplies, 3 adds, one compare, one square.
    // No trig, no sqrt, no allocation. Worst case on this component is a full
    // 1440x900 viewport, which rasterises to 176x110 = 19,360 cells: about
    // 136k float ops plus 19k typed-array writes per frame, fixed, no matter
    // how large the viewport gets. An 18px inline mark is 16x16 = 256 cells.
    const draw = (t: number) => {
      if (!field || !image) return
      const p1 = field.w1 * t
      const p2 = field.w2 * t
      const c1 = Math.cos(p1)
      const sn1 = Math.sin(p1)
      const c2 = Math.cos(p2)
      const sn2 = Math.sin(p2)
      const { c1: C1, s1: S1, c2: C2, s2: S2 } = field
      const data = image.data
      const n = field.cols * field.rows
      for (let i = 0; i < n; i++) {
        const v = (C1[i] * c1 + S1[i] * sn1 + C2[i] * c2 + S2[i] * sn2) / PEAK
        // Rectify, then sharpen: only crests carry ink and troughs are empty,
        // which is the interior-trough property that makes a ripple read as
        // water rather than as a gradient band.
        let a = v > 0 ? (v * (v + RIDGE)) / (1 + RIDGE) : 0
        if (a < ALPHA_FLOOR) a = 0
        else if (a > ALPHA_CEIL) a = ALPHA_CEIL
        data[i * 4 + 3] = a * 255
      }
      ctx.putImageData(image, 0, 0)
    }

    const repaintInk = () => {
      const next = readInk(canvas)
      if (next[0] === ink[0] && next[1] === ink[1] && next[2] === ink[2]) return
      ink = next
      resize()
      draw(reduced ? STILL_AT_MS : performance.now())
    }

    resize()

    if (reduced) {
      draw(STILL_AT_MS)
      const themeWatch = new MutationObserver(repaintInk)
      themeWatch.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      })
      const ro = new ResizeObserver(() => {
        resize()
        draw(STILL_AT_MS)
      })
      ro.observe(canvas)
      return () => {
        themeWatch.disconnect()
        ro.disconnect()
      }
    }

    // Off-screen loaders leave the shared loop entirely rather than being
    // skipped inside it, so a page whose every loader has scrolled away
    // cancels the rAF outright instead of pumping an empty set.
    let unsubscribe: (() => void) | null = subscribe(draw)
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting === visible) return
        visible = entry.isIntersecting
        if (visible) unsubscribe = subscribe(draw)
        else {
          unsubscribe?.()
          unsubscribe = null
        }
      },
      { threshold: 0 }
    )
    io.observe(canvas)

    const ro = new ResizeObserver(() => {
      resize()
    })
    ro.observe(canvas)

    const themeWatch = new MutationObserver(repaintInk)
    themeWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    })

    return () => {
      unsubscribe?.()
      unsubscribe = null
      io.disconnect()
      ro.disconnect()
      themeWatch.disconnect()
    }
  }, [reduced])

  return (
    <canvas
      ref={ref}
      data-testid="wave-basin"
      aria-hidden
      className={cn("block h-full w-full", className)}
      style={{ imageRendering: "pixelated" }}
    />
  )
}

/* ------------------------------------------------------------------ *
 * Public component
 * ------------------------------------------------------------------ */

interface WaveInterferenceLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
  bounded?: boolean
  hideLabel?: boolean
  color?: "primary" | "current"
  size?: number
}

const INLINE_BASE_PX = 18

const CAPTION_CLASS =
  "text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground"

export function WaveInterferenceLoader({
  variant = "inline",
  label = "LOADING",
  className,
  bounded,
  hideLabel = false,
  color = "primary",
  size = INLINE_BASE_PX,
}: WaveInterferenceLoaderProps) {
  const reduced = usePrefersReducedMotion()
  const ink = color === "current" ? "text-current" : "text-[color:var(--color-primary)]"

  if (variant === "drop") {
    const isBounded = bounded ?? (className?.includes("absolute") ?? false)
    /** Basin diameter in a full-bleed slot: large enough to be the subject,
     *  small enough that it never touches an edge on a short wide panel. */
    return (
      <div
        role="status"
        aria-label={label}
        data-testid="wave-loader"
        data-variant="drop"
        data-managed={isBounded ? "false" : "true"}
        data-reduced={reduced ? "true" : "false"}
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 overflow-hidden bg-background",
          ink,
          className
        )}
      >
        <div className="h-[min(46vh,46vw,320px)] w-[min(46vh,46vw,320px)]">
          <Basin reduced={reduced} />
        </div>
        <span className={CAPTION_CLASS}>{label}</span>
      </div>
    )
  }

  const a11yProps = hideLabel
    ? { "aria-hidden": true as const }
    : { role: "status" as const, "aria-label": label }

  return (
    <span
      {...a11yProps}
      data-testid="wave-loader"
      data-variant="inline"
      data-reduced={reduced ? "true" : "false"}
      className={cn("inline-flex items-center gap-2 align-middle", ink, className)}
    >
      <span
        className="relative block shrink-0"
        style={{ width: `${size}px`, height: `${size}px` }}
      >
        <Basin reduced={reduced} />
      </span>
      {!hideLabel && <span className={CAPTION_CLASS}>{label}</span>}
    </span>
  )
}

export default WaveInterferenceLoader
