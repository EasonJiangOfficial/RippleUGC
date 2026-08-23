"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * TechnoScanLoader — gauntlet candidate: "techno scan".
 *
 * The idea in one line: an INSTRUMENT and a SIGNAL. A fixed, cold lattice of
 * concentric hairline rings is the instrument; it is always faintly visible,
 * perfectly even, and never moves. A wave packet is the signal; it is emitted
 * from a centre node and propagates outward THROUGH the lattice at constant
 * speed, lighting each ring as its crest arrives.
 *
 * Where the physics comes from: components/auth/RippleField.tsx, which the
 * owner likes and which is the bar. Three of its properties are load bearing
 * and are reproduced here exactly:
 *
 *  1. It is a cosine wave packet, not a gradient band. A gradient can only add
 *     ink, so it can never make a TROUGH. cos() alternates crest / trough /
 *     crest, which is the single biggest reason the field reads as water and
 *     the old loader read as a decal. Here a trough is a ring that goes dark.
 *  2. The envelope is asymmetric: a steep leading face (sigma 115ms) and a
 *     long trailing tail (sigma 255ms, about 2.2x). Real surface waves do
 *     this. It is what makes the front feel like it is arriving rather than
 *     fading up.
 *  3. Geometric spreading. Amplitude falls as 1/sqrt(r), so the outer rings
 *     are dimmer than the core without ever being clipped or snapped off.
 *
 * What is deliberately NOT from RippleField: irregularity. The field spawns
 * drops at random intervals with randomised amplitude, speed and damping.
 * That is water. This is an instrument, so the period is exact, the speed is
 * constant, the lattice is evenly spaced and nothing is random. Exactness is
 * the "techno" in techno scan.
 *
 * Cost: zero JavaScript frames. Every ring is one element animating opacity
 * only, off one shared keyframe, differing solely by animation-delay (a pure
 * travelling wave is the same waveform delayed by distance over speed) and by
 * a static border colour carrying its 1/sqrt(r) amplitude. Opacity animations
 * run on the compositor, so main thread cost per frame is nil, there is no
 * rAF loop to stop, and an off-screen or hidden loader produces no paint.
 *
 * prefers-reduced-motion: the CSS below kills the animation, and each ring
 * falls back to its inline opacity, which is one frozen instant of a real
 * packet caught mid lattice (computed by the same signal() function, not a
 * hand-picked stub). Reduced motion means no motion, not no indicator, and
 * not a worse picture. It is also honoured before hydration, because it is a
 * media query rather than a JS branch.
 */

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

/* The keyframe is generated once, at module load, from signal() above — the
 * physics is real, it is simply baked so the browser can run it without us. */
const WAVE_KEYFRAMES = (() => {
  const stops: string[] = []
  for (let p = 0; p <= 100; p += 2) {
    stops.push(`${p}%{opacity:${signal(p / 100).toFixed(3)}}`)
  }
  return `@keyframes ts-wave{${stops.join("")}}`
})()

const STYLES = `
${WAVE_KEYFRAMES}
@keyframes ts-appear{from{opacity:0}to{opacity:1}}
.ts-node{
  animation-name:ts-wave;
  animation-duration:${LOOP_MS}ms;
  animation-timing-function:linear;
  animation-iteration-count:infinite;
  will-change:opacity;
}
@media (prefers-reduced-motion: reduce){
  .ts-node{animation:none !important;will-change:auto;}
  .ts-appear{animation:none !important;}
}
`

/** Lattice resolution by size. Below about 22px only three rings plus the
 *  emitter node are separable; past that more rings read as more resolution
 *  rather than more noise. */
function ringCount(size: number): number {
  // Below 16px three rings crowd into a 6px radius and the lattice collapses
  // into a donut; two rings plus the emitter still show a three-beat
  // propagation and stay separable. Verified at 1x, both themes.
  if (size < 16) return 2
  if (size < 30) return 3
  if (size < 52) return 4
  if (size < 80) return 6
  return 9
}

interface TechnoScanLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
  bounded?: boolean
  hideLabel?: boolean
  color?: "primary" | "current"
  size?: number
}

const INLINE_BASE_PX = 18

/** The mark itself: emitter node plus concentric detector lattice. */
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

  return (
    <span
      data-testid={reduced ? "ripple-still" : "ripple-scan"}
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

export function TechnoScanLoader({
  variant = "inline",
  label = "LOADING",
  className,
  bounded,
  hideLabel = false,
  color = "primary",
  size = INLINE_BASE_PX,
}: TechnoScanLoaderProps) {
  const reduced = useTsReducedMotion()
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
        <span className="ts-appear" style={{ animation: "ts-appear 200ms ease both" }}>
          <ScanMark size={96} colorVar="var(--color-primary)" reduced={reduced} />
        </span>
        <span className="text-[11px] font-medium uppercase tracking-[0.22em] text-muted-foreground">
          {label}
        </span>
      </div>
    )
  }

  const a11y = hideLabel
    ? { "aria-hidden": true as const }
    : { role: "status" as const, "aria-label": label }

  return (
    <span
      {...a11y}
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

/** Only used to stamp data-reduced for tests and tooling. The VISUAL reduced
 *  behaviour is pure CSS above, so it is correct before hydration too. */
function useTsReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false)
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    setReduced(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches)
    mq.addEventListener?.("change", onChange)
    return () => mq.removeEventListener?.("change", onChange)
  }, [])
  return reduced
}

export default TechnoScanLoader
