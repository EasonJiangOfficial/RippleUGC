"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { acquireRippleOverlay } from "@/components/shadcn/ripple-overlay"

/**
 * RippleLoader — the app's single loading mark.
 *
 * ── What this is, and what it deliberately is NOT ──────────────────────────
 *
 * There are two ripple animations in this product and they do different jobs.
 * Owner, 2026-08-20: *"redo the loading animation for loading components, not
 * the realistic ripple page switching on … for ex the one when you switch to
 * post planner from new video tab, that animation looks like shit."*
 *
 *  - THE PAGE SWITCHING ON stays exactly as it is. `variant="drop"` in its
 *    MANAGED mode still delegates to `ripple-overlay.ts` — the body-mounted,
 *    lit-water wave-equation reveal that plays over a whole route change. The
 *    owner likes it; nothing below touches it. It also has to stay imperative
 *    and body-mounted because Suspense yanks fallbacks the moment content
 *    resolves, so an in-tree animation could never finish.
 *  - THE LOADING MARK — every inline spot, every section-level gate, every
 *    bounded `loading.tsx` — is what changed. It used to be a falling droplet
 *    whose crests topped out at a measured 0.19 alpha: a faint pale circle.
 *
 * ── The mark: an instrument and a signal ("techno scan") ───────────────────
 *
 * A fixed, cold lattice of concentric hairline rings is the INSTRUMENT. It is
 * always faintly visible, perfectly even, and never moves. A wave packet is
 * the SIGNAL: a crest front is born at the emitter node and expands smoothly
 * to the rim, thinning and dying — created out of nothing, exactly the way a
 * ring in `components/auth/RippleField.tsx` is created by a drop rather than
 * lit up in place. Its radius is continuous, not snapped to the lattice, so
 * the motion survives at sizes whose lattice has collapsed to two rings (12px
 * and 14px are ~100 of the call sites).
 *
 * The lattice keeps its job: each ring brightens as the front crosses it, and
 * both run off the same distance-over-speed timing, so the ring that lights is
 * always the ring the crest is passing. A detector array responding to a
 * passing front is an instrument — that coherence is the whole idea.
 *
 * Three properties are lifted from RippleField, which is the bar:
 *
 *  1. It is a cosine wave packet, not a gradient band. A gradient can only add
 *     ink, so it can never make a TROUGH. cos() alternates crest/trough/crest,
 *     which is the single biggest reason the field reads as water. Here a
 *     trough is a ring that goes dark.
 *  2. The envelope is asymmetric: steep leading face (sigma 115ms), long
 *     trailing tail (sigma 255ms, about 2.2x). Real surface waves do this. It
 *     is what makes a front feel like it ARRIVES rather than fades up.
 *  3. Geometric spreading: amplitude falls as 1/sqrt(r), so outer rings are
 *     dimmer than the core without ever being clipped off.
 *
 * What is deliberately NOT from RippleField: irregularity. The field spawns
 * drops at random intervals with randomised amplitude and damping — that is
 * water. This is an instrument, so the period is exact, the speed constant,
 * the lattice evenly spaced, and nothing is random. Exactness is the "techno".
 *
 * ── Cost ──────────────────────────────────────────────────────────────────
 *
 * Zero JavaScript frames. Every lattice ring is one element animating opacity
 * only, off ONE shared keyframe, differing solely by animation-delay (a pure
 * travelling wave is the same waveform delayed by distance over speed) and by
 * a static border colour carrying its 1/sqrt(r) amplitude. Each front animates
 * opacity plus transform; its size enters only through the `--ts-r0` custom
 * property, so no keyframe is regenerated per size. Opacity and transform are
 * the two properties that run entirely on the compositor, so there is no rAF
 * loop to stop and a hidden loader produces no paint.
 *
 * ── Motion policy ─────────────────────────────────────────────────────────
 *
 * A loader is not a 200ms state change and it is not a spring: it is a steady
 * periodic readout that a user sees dozens of times an hour. It is linear and
 * exactly periodic on purpose — a spring or an ease would make the same mark
 * read differently on every glance, and an ease-in-out loop pulses like a
 * heartbeat, which reads as a status (alarm) rather than as "working". The
 * 200ms ease default still governs the mark's own APPEARANCE (`ts-appear`).
 *
 * `prefers-reduced-motion: reduce` is honoured in pure CSS below, so it is
 * correct BEFORE hydration too. Reduce kills the animation and each element
 * falls back to its inline opacity/transform, which is one frozen instant of a
 * real packet caught mid-lattice — computed by the same signal()/crest()
 * functions, not a hand-picked stub. Reduced motion means no motion, not no
 * indicator and not a worse picture.
 */

// Effect-based detection (starts false, resolves after mount) so SSR and the
// hydrated client agree — no hydration mismatch — while RTL still flushes the
// swap inside act(). Tests drive this by overriding window.matchMedia.
// NOTE: this only stamps `data-reduced` for tests and tooling, and is exported
// for other components (PlannerUndoSnackbar, the design-lab candidates). The
// loader's VISUAL reduced behaviour is the @media rule in STYLES.
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false)

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    setReduced(mq.matches)
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches)
    mq.addEventListener?.("change", onChange)
    return () => mq.removeEventListener?.("change", onChange)
  }, [])

  return reduced
}

/* ------------------------------------------------------------------ */
/* Wave parameters. Every one of these is a real physical quantity.    */
/* ------------------------------------------------------------------ */

/** One emission cycle. Exact and machine-like on purpose. */
export const LOOP_MS = 1400
/** Temporal period of the carrier at a fixed radius: crest, trough, crest. */
const WAVE_MS = 300
/** Steep leading face of the packet envelope. */
const SIGMA_LEAD_MS = 115
/** Long trailing tail. About 2.2x the lead, matching RippleField. */
const SIGMA_TRAIL_MS = 255
/** Resting lattice level: the instrument is visible even with no signal.
 *  Tuned against a dark capture — at 0.13 the lattice was legible on paper
 *  and effectively invisible on the near-black substrate, which is the
 *  standard ink-on-dark asymmetry. 0.20 holds in both. */
export const FLOOR = 0.2
/** Fraction of the cycle the packet takes to cross the whole lattice. */
const CROSS_FRAC = 0.55
/** Where in the cycle the crest reaches the innermost ring. */
const ARRIVE_FRAC = 0.16
/**
 * Peak ink at the innermost ring. RippleField's crest hits alpha 0.92; the
 * loader this replaces topped out at a measured 0.19, which is why it read as
 * "a faint pale circle". Bright is not the same as busy.
 */
const PEAK = 0.9
/** Phase of the still frame used under prefers-reduced-motion. */
const STILL_U = 0.53
/** Radial fade-in of a newborn front, as a fraction of its travel. Short: a
 *  drop's ring appears abruptly, it does not swell into being. */
const BIRTH_FRAC = 0.1
/** Radial fade-out as the front dissipates into the rim. Long, so the wave
 *  dies by spreading rather than by being switched off at the edge. */
const DEATH_FRAC = 0.34
/**
 * Fronts in flight at once, evenly spaced around the loop.
 *
 * A single front crosses in CROSS_FRAC (0.55) of the cycle, leaving a 45%
 * interval with nothing travelling — a "dead beat" where the mark sits static
 * and dim. Two fronts cover the cycle in the sense that one always EXISTS, but
 * not in the sense that one is always VISIBLE: at the handover the outgoing
 * front is deep in its death fade and the incoming one has barely been born,
 * so the dimmest beat still fell to 0.119 ink.
 *
 * Measured over the loop, the brightest front at the worst phase is:
 *
 *     2 fronts -> 0.119     3 fronts -> 0.552     4 fronts -> 0.612
 *
 * Three is the knee: it lifts the dimmest beat 4.6x, and it does NOT make the
 * mark busier, because at most two fronts are ever visible at once at either
 * count. A fourth buys 0.06 and costs another element on every call site.
 */
export const CRESTS = 3

/** One wave packet sampled at time offset x (ms) from its own crest. */
function pulse(x: number): number {
  const sigma = x < 0 ? SIGMA_LEAD_MS : SIGMA_TRAIL_MS
  const envelope = Math.exp(-(x * x) / (2 * sigma * sigma))
  const carrier = Math.cos((2 * Math.PI * x) / WAVE_MS)
  // Negative half cycles clamp to zero: that is the trough, and a dark ring
  // is how a trough is drawn when ink can only be added.
  return Math.max(0, carrier) * envelope
}

/** Opacity of the innermost ring at phase u in [0,1). Seamless across the
 *  loop boundary because neighbouring cycles are folded in. */
export function signal(u: number): number {
  let v = 0
  for (let k = -1; k <= 1; k++) {
    v = Math.max(v, pulse((u + k - ARRIVE_FRAC) * LOOP_MS))
  }
  return FLOOR + (1 - FLOOR) * v
}

function wrap01(u: number): number {
  return u - Math.floor(u)
}

/**
 * Travel progress of a crest front at cycle phase u: 0 at the emitter node,
 * 1 at the rim. Outside [0,1] the front does not exist yet, or no longer does.
 * Linear in time because the wave speed is constant — that is the physics, and
 * it is also why the radius keyframe needs only its two endpoints.
 */
export function travel(u: number): number {
  return (wrap01(u) - ARRIVE_FRAC) / CROSS_FRAC
}

/**
 * Ink of a crest front at travel progress p. Geometric spreading (1/sqrt(r),
 * the same law the lattice uses) times a short birth ramp and a long death
 * fade. Returning exactly 0 outside the window is what makes this a wave
 * PACKET rather than a rotating band: between packets there is nothing there.
 */
export function crest(p: number): number {
  if (p <= 0 || p >= 1) return 0
  const spread = 1 / Math.sqrt(1 + 2.2 * p)
  const birth = Math.min(1, p / BIRTH_FRAC)
  const death = Math.min(1, (1 - p) / DEATH_FRAC)
  return PEAK * spread * birth * death
}

/* The keyframe is generated once, at module load, from signal() above — the
 * physics is real, it is simply baked so the browser can run it without us. */
const WAVE_KEYFRAMES = (() => {
  const stops: string[] = []
  for (let p = 0; p <= 100; p += 2) {
    stops.push(`${p}%{opacity:${signal(p / 100).toFixed(3)}}`)
  }
  return `@keyframes ts-wave{${stops.join("")}}`
})()

/* The travelling front. Two keyframes, both size-independent:
 *  - ts-crest-o carries the amplitude envelope, sampled from crest() above.
 *  - ts-crest-r carries the radius. It needs only its two endpoints because a
 *    constant wave speed is linear in time; the element's own birth radius
 *    arrives as the custom property --ts-r0, which is why one shared keyframe
 *    serves every size. Outside the travel window the radius is held rather
 *    than reset, and opacity is 0 there, so nothing is drawn mid-rewind. */
const CREST_KEYFRAMES = (() => {
  const stops: string[] = []
  for (let p = 0; p <= 100; p += 2) {
    stops.push(`${p}%{opacity:${crest(travel(p / 100)).toFixed(3)}}`)
  }
  const born = (ARRIVE_FRAC * 100).toFixed(1)
  const died = ((ARRIVE_FRAC + CROSS_FRAC) * 100).toFixed(1)
  return (
    `@keyframes ts-crest-o{${stops.join("")}}` +
    `@keyframes ts-crest-r{0%,${born}%{transform:scale(var(--ts-r0))}` +
    `${died}%,100%{transform:scale(1)}}`
  )
})()

/** Every animated class this component emits. The reduced-motion guard has to
 *  name all of them, and the guard test asserts exactly that — a new animated
 *  class that forgets to join this list is the way reduce silently rots. */
export const ANIMATED_CLASSES = ["ts-node", "ts-crest", "ts-appear"] as const

const STYLES = `
${WAVE_KEYFRAMES}
${CREST_KEYFRAMES}
@keyframes ts-appear{from{opacity:0}to{opacity:1}}
.ts-node{
  animation-name:ts-wave;
  animation-duration:${LOOP_MS}ms;
  animation-timing-function:linear;
  animation-iteration-count:infinite;
  will-change:opacity;
}
.ts-crest{
  animation-name:ts-crest-r,ts-crest-o;
  animation-duration:${LOOP_MS}ms,${LOOP_MS}ms;
  animation-timing-function:linear,linear;
  animation-iteration-count:infinite,infinite;
  will-change:transform,opacity;
}
@media (prefers-reduced-motion: reduce){
  .ts-node{animation:none !important;will-change:auto;}
  .ts-crest{animation:none !important;will-change:auto;}
  .ts-appear{animation:none !important;}
}
`

/** Lattice resolution by size. Below about 22px only three rings plus the
 *  emitter node are separable; past that more rings read as more resolution
 *  rather than more noise. */
export function ringCount(size: number): number {
  // Below 16px three rings crowd into a 6px radius and the lattice collapses
  // into a donut; two rings plus the emitter still show a three-beat
  // propagation and stay separable. Verified at 1x, both themes.
  if (size < 16) return 2
  if (size < 30) return 3
  if (size < 52) return 4
  if (size < 80) return 6
  return 9
}

interface RippleLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
  /** Force bounded (in-tree) mode. Defaults to true when className contains
   *  "absolute" — those call sites position the loader inside a container. */
  bounded?: boolean
  /** Omit the visible uppercase text caption (icon only). The surrounding
   *  control keeps the accessible name; see the a11y note on the component. */
  hideLabel?: boolean
  /** "current" makes the mark use currentColor instead of the brand primary,
   *  so it matches whatever foreground colour it is placed in (a Button's text
   *  on primary/destructive/ghost backgrounds, in both themes) — the same role
   *  `text-current` played on the retired Loader2 icon. Defaults to "primary",
   *  matching every existing standalone call site. */
  color?: "primary" | "current"
  /** Visual size in px of the mark (default 18, the established inline
   *  geometry). This is a REAL layout box, not a transform: the lattice
   *  re-resolves with it, so 12px is a legible two-ring mark rather than a
   *  shrunken nine-ring smudge. */
  size?: number
}

/** The established inline geometry, and the `size` default. */
const INLINE_BASE_PX = 18
/** The mark's size in a full-panel / bounded-drop gate. */
export const PANEL_PX = 96

/** The mark itself: emitter node, concentric detector lattice, travelling
 *  crest fronts. Shared verbatim by both variants — inline and the bounded
 *  drop are the SAME animation at two sizes, never two different marks. */
function ScanMark({
  size,
  colorVar,
  reduced,
}: {
  size: number
  colorVar: string
  reduced: boolean
}) {
  const n = ringCount(size)
  // Hairline, and deliberately sub-linear in size: a lattice that thickens
  // with scale stops reading as an instrument and starts reading as a donut.
  const stroke = Math.min(2, Math.max(0.85, (size / n) * 0.16))
  const node = Math.max(2.5, size * 0.09)

  // The lattice starts partway out, not at the centre: packing rings all the
  // way in fills the middle with ink and the mark reads as a dark disc rather
  // than a lattice. Caught on the first capture pass, at 24px.
  const innerFrac = n <= 2 ? 0.58 : 0.4

  const rings = Array.from({ length: n }, (_, i) => {
    const progress = n === 1 ? 0 : i / (n - 1)
    // 1/sqrt(r) geometric spreading — the wave loses amplitude to the
    // circumference it has to fill, exactly as in RippleField.
    const amplitude = 1 / Math.sqrt(1 + 2.2 * progress)
    return {
      i,
      diameter: `${((innerFrac + (1 - innerFrac) * progress) * 100).toFixed(3)}%`,
      ink: `color-mix(in oklab, ${colorVar} ${(PEAK * amplitude * 100).toFixed(1)}%, transparent)`,
      // A travelling wave is one waveform delayed by distance over speed.
      // Negative delays start already advanced, so there is no dead interval
      // on the first cycle — the old loader showed nothing for its first
      // 560ms and that is most of a typical tab switch.
      delay: `${((progress * CROSS_FRAC - 1) * LOOP_MS).toFixed(0)}ms`,
      still: signal(wrap01(STILL_U - progress * CROSS_FRAC)).toFixed(3),
    }
  })

  // The emitter fires a touch before the innermost ring receives it.
  const nodeDelay = `${((-0.3 * CROSS_FRAC - 1) * LOOP_MS).toFixed(0)}ms`
  const nodeStill = signal(wrap01(STILL_U + 0.3 * CROSS_FRAC)).toFixed(3)

  // The travelling fronts. Each is a full-size ring scaled down to the emitter
  // at birth, so the wave is CREATED at the drop and grows out of nothing
  // rather than being lit up in place. Because scale is continuous, the motion
  // survives at sizes whose lattice has collapsed to two rings.
  const r0 = node / size
  // A scaled element scales its border too, so the base is set for the stroke
  // to read as a hairline around mid-travel; the front therefore broadens
  // slightly as it dies, which is how a real crest dissipates.
  const crestStroke = Math.max(1, stroke * 1.4)
  const fronts = Array.from({ length: CRESTS }, (_, i) => {
    const offset = i / CRESTS
    const p = travel(STILL_U + offset)
    return {
      i,
      // Negative delay starts this front already advanced, so the fronts are
      // evenly spread around the loop and one is always in flight.
      delay: `${(-offset * LOOP_MS).toFixed(0)}ms`,
      stillInk: crest(p).toFixed(3),
      stillScale: (p > 0 && p < 1 ? r0 + (1 - r0) * p : 1).toFixed(4),
    }
  })

  return (
    <span
      data-testid={reduced ? "ripple-still" : "ripple-scan"}
      data-mark-size={size}
      aria-hidden
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      {rings.map((r) => (
        <span
          key={r.i}
          data-testid="ripple-crest"
          data-crest-index={r.i}
          className="ts-node absolute rounded-full"
          style={{
            width: r.diameter,
            height: r.diameter,
            borderWidth: stroke,
            borderStyle: "solid",
            borderColor: r.ink,
            animationDelay: r.delay,
            opacity: Number(r.still),
          }}
        />
      ))}
      {fronts.map((f) => (
        <span
          key={`front-${f.i}`}
          data-testid="ripple-front"
          data-front-index={f.i}
          className="ts-crest absolute rounded-full"
          style={
            {
              width: "100%",
              height: "100%",
              borderWidth: crestStroke,
              borderStyle: "solid",
              // Full-strength ink: the amplitude envelope is carried by the
              // opacity keyframe, so the front can actually reach PEAK.
              borderColor: colorVar,
              "--ts-r0": r0.toFixed(4),
              animationDelay: `${f.delay},${f.delay}`,
              opacity: Number(f.stillInk),
              transform: `scale(${f.stillScale})`,
            } as React.CSSProperties
          }
        />
      ))}
      <span
        data-testid="ripple-drop"
        className="ts-node absolute rounded-full"
        style={{
          width: node,
          height: node,
          background: colorVar,
          animationDelay: nodeDelay,
          opacity: Number(nodeStill),
        }}
      />
    </span>
  )
}

/** Managed drop: a plain in-tree veil (SSR paints calm water) + an acquire on
 *  the body-mounted overlay, which survives this component's unmount and
 *  finishes the reveal on its own. THIS is "the realistic ripple page
 *  switching on" — unchanged, by owner direction. */
function ManagedDrop() {
  React.useEffect(() => acquireRippleOverlay(), [])
  return null
}

export function RippleLoader({
  variant = "inline",
  label = "LOADING",
  className,
  bounded,
  hideLabel = false,
  color = "primary",
  size = INLINE_BASE_PX,
}: RippleLoaderProps) {
  const reduced = usePrefersReducedMotion()
  const colorVar = color === "current" ? "currentColor" : "var(--color-primary)"

  if (variant === "drop") {
    const isBounded = bounded ?? (className?.includes("absolute") ?? false)
    return (
      <div
        role="status"
        aria-label={label}
        data-testid="ripple-loader"
        data-variant="drop"
        data-managed={isBounded ? "false" : "true"}
        data-reduced={reduced ? "true" : "false"}
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 overflow-hidden bg-background text-[color:var(--color-primary)]",
          className
        )}
      >
        <style>{STYLES}</style>
        {isBounded ? (
          <>
            <span className="ts-appear" style={{ animation: "ts-appear 200ms ease both" }}>
              <ScanMark size={PANEL_PX} colorVar="var(--color-primary)" reduced={reduced} />
            </span>
            {!hideLabel && (
              <span className="text-[11px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
                {label}
              </span>
            )}
          </>
        ) : (
          <ManagedDrop />
        )}
      </div>
    )
  }

  // hideLabel means this icon sits inside a control that already has its own
  // accessible name (a <Button>'s visible text, a labelled icon-button, etc.)
  // — role="status" + aria-label here would inject "Loading" into THAT
  // control's computed accessible name (the accname "name from content"
  // algorithm pulls a labelled descendant's aria-label instead of its text),
  // turning e.g. a "Remove" button into "Loading Remove". aria-hidden makes
  // it purely decorative, exactly like the Loader2/RefreshCw icons it
  // replaced — the surrounding control's own label is the accessible name.
  const a11yProps = hideLabel
    ? { "aria-hidden": true as const }
    : { role: "status" as const, "aria-label": label }

  return (
    <span
      {...a11yProps}
      data-testid="ripple-loader"
      data-variant="inline"
      data-reduced={reduced ? "true" : "false"}
      className={cn(
        "inline-flex items-center gap-2 align-middle",
        color === "current" ? "text-current" : "text-[color:var(--color-primary)]",
        className
      )}
    >
      <style>{STYLES}</style>
      <ScanMark size={size} colorVar={colorVar} reduced={reduced} />
      {!hideLabel && (
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      )}
    </span>
  )
}

export default RippleLoader
