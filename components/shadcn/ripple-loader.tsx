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
 *
 *  - THE PAGE SWITCHING ON stays exactly as it is. `variant="drop"` in its
 *    MANAGED mode still delegates to `ripple-overlay.ts` — the body-mounted,
 *    lit-water wave-equation reveal that plays over a whole route change. The
 *    owner likes it; nothing below touches it. It also has to stay imperative
 *    and body-mounted because Suspense yanks fallbacks the moment content
 *    resolves, so an in-tree animation could never finish.
 *  - THE LOADING MARK — every inline spot, every section-level gate, every
 *    bounded `loading.tsx` — is what this file draws.
 *
 * ── What was deleted, and why ──────────────────────────────────────────────
 *
 * The previous mark ("techno scan") drew a PERMANENT lattice of up to nine
 * hairline detector rings, plus three travelling fronts, plus a filled dot at
 * the centre — thirteen elements, twelve of them concentric circles, one of
 * them never moving. Owner, 2026-08-20: *"it looks tacky, make it more simple
 * and minimal but classy and elegant, physics water effect."*
 *
 * The diagnosis is geometric, not aesthetic: a FIXED set of concentric rings
 * with a filled dot in the middle is a target. It is what a radar scope and a
 * bullseye are made of, and no amount of good timing on top of it reads as
 * water. Real water has no permanent rings. It has one disturbance, the rings
 * that disturbance makes, and then nothing.
 *
 * So the lattice is gone, the centre dot is gone, and the separate "front"
 * element is gone. What is left is the smallest thing that is still physics:
 *
 * ── The mark: a periodic point source on a damped surface ──────────────────
 *
 * A drop lands every EMIT_MS. Each drop makes exactly ONE crest, which leaves
 * at constant speed and dies. RINGS (2) elements are alive at any instant —
 * the same element recycled, one per drop in flight. Nothing on screen is
 * static. Every ring exists because a drop made it, and stops existing when
 * the wave dies.
 *
 * Each parameter is a physical quantity, not a taste setting:
 *
 *  - RADIUS is LINEAR in time (`radius()`). Surface waves at a fixed
 *    wavelength travel at a constant phase speed; that is the whole reason a
 *    ripple is a circle expanding evenly rather than accelerating or easing.
 *    It is also why the mark must be linear-timed: an eased loop pulses like a
 *    heartbeat and reads as an alarm rather than as "working".
 *  - AMPLITUDE falls by two independent mechanisms (`amplitude()`), which is
 *    what makes the fade read as physics rather than as a fade-out:
 *      1. geometric spreading — a fixed amount of energy is smeared around a
 *         circumference that grows with r, so the crest height goes as
 *         1/sqrt(r). Same law RippleField uses.
 *      2. viscous damping — exp(-DAMP * r). Water loses energy to itself.
 *    Together the crest is at 0.78 ink just after impact and 0.22 by the time
 *    the next drop lands. That IS the damped train: the outer ring is
 *    genuinely quieter, not drawn faint on purpose. That IS the damped train: the
 *    outer rings are genuinely quieter, not drawn faint on purpose.
 *  - STROKE THINS as the ring grows (`strokeLerp()`), by exactly the same
 *    1/sqrt(r) spreading factor. At birth the disturbance is the drop's own
 *    footprint — a stroke thicker than the ring's radius, so it renders as a
 *    small filled blob — and it sharpens into a hairline as it spreads. That
 *    blob is the source mark, and it earns its place because it is not a
 *    permanent dot inside rings: it IS the newest ring, one frame old, and it
 *    leaves. There is no bullseye centre because there is no centre element.
 *  - CADENCE is exact, because a periodic source is periodic. EMIT_MS 800 is
 *    slow enough to read as a drip rather than a flutter.
 *
 * ── Cost ──────────────────────────────────────────────────────────────────
 *
 * Zero JavaScript frames, zero rAF, zero canvas. RINGS (2) spans, one shared
 * keyframe, differing only by a negative animation-delay — a periodic source
 * is one waveform delayed by one emission interval. Size never enters the
 * keyframe: radius is a percentage of the mark's own box, and the two stroke
 * endpoints arrive as per-element custom properties, so ONE stylesheet serves
 * 12px and 96px. Opacity is composited; width/border-width repaint a box at
 * most 96px on a side, and browsers do not paint offscreen elements or run
 * animations on a hidden tab, so a loader nobody is looking at costs nothing.
 *
 * ── Reduced motion ────────────────────────────────────────────────────────
 *
 * `prefers-reduced-motion: reduce` is honoured in pure CSS, so it is correct
 * BEFORE hydration too. Every ring carries its still-frame `--rp-p`, `--rp-s`
 * and opacity as inline styles; the animation overrides them while it runs and
 * the @media rule stops it. What is left is one real instant of the wave train
 * at phase STILL_U, computed by the same amplitude()/radius() functions the
 * animation is baked from — not a hand-picked stub, and never an empty slot.
 */

// Effect-based detection (starts false, resolves after mount) so SSR and the
// hydrated client agree — no hydration mismatch — while RTL still flushes the
// swap inside act(). Tests drive this by overriding window.matchMedia.
// NOTE: this only stamps `data-reduced` for tests and tooling, and is exported
// for other components (PlannerUndoSnackbar). The loader's VISUAL reduced
// behaviour is the @media rule in STYLES.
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

/**
 * Crests alive at once. One per drop still in flight.
 *
 * TWO, not three. Three was tried and photographed: at most phases it puts
 * three concentric circles on screen at once, and a still of that — which is
 * exactly what a page-load screenshot is — reads as a bullseye again, however
 * good the motion is. Two is the smallest number that still shows a WAVE
 * rather than a pulsing dot: a drop, and the ring its predecessor left.
 */
export const RINGS = 2
/** One crest's whole life, birth to death. */
export const LOOP_MS = 1600
/** A drop lands this often. Exactly periodic, because the source is. */
export const EMIT_MS = LOOP_MS / RINGS
/**
 * Birth radius as a fraction of the mark's half-box: the drop's own footprint.
 * The crest does not start at a mathematical point — it starts the size of the
 * thing that made it.
 */
export const R0 = 0.22
/** Viscous damping over the crest's full travel. exp(-DAMP * p). */
const DAMP = 1.6
/** Crest ink at birth. RippleField's crest peaks at alpha 0.92; matched. */
export const PEAK = 0.92
/** Impact ramp. A drop lands abruptly; it does not swell into being. */
export const BIRTH_FRAC = 0.05
/** Final taper, so the crest reaches exactly zero at the rim rather than
 *  being switched off while still visible. */
const DEATH_FRAC = 0.12
/** Phase of the still frame used under prefers-reduced-motion. Chosen so the
 *  two rings sit at 0.10 and 0.60 — a young crest just after impact and the
 *  previous one half-way out and fading. That is the instant that carries the
 *  most information: a disturbance AND its wave. */
export const STILL_U = 0.1

/** Radius of a crest at travel progress p, as a fraction of the half-box.
 *  Linear in p: constant wave speed. */
export function radius(p: number): number {
  return R0 + (1 - R0) * p
}

/** How far the crest has spread, relative to its birth radius. */
function spread(p: number): number {
  return radius(p) / R0
}

/**
 * Crest ink at travel progress p. Geometric spreading (1/sqrt(r)) times
 * viscous damping (exp(-DAMP*p)), with an abrupt impact ramp and a clean zero
 * at the rim. Exactly 0 outside [0,1]: between drops there is nothing there,
 * which is what makes this a wave rather than a rotating decoration.
 */
export function amplitude(p: number): number {
  if (p <= 0 || p >= 1) return 0
  const decay = Math.exp(-DAMP * p) / Math.sqrt(spread(p))
  const birth = Math.min(1, p / BIRTH_FRAC)
  const death = Math.min(1, (1 - p) / DEATH_FRAC)
  return PEAK * decay * birth * death
}

/**
 * Stroke interpolation 0..1 across the crest's life, following the SAME
 * 1/sqrt(r) spreading factor as the amplitude: the crest's cross-section is
 * drawn out thinner by the circumference it has to fill. Normalised so it
 * reaches exactly 1 at the rim.
 */
export function strokeLerp(p: number): number {
  const norm = 1 - 1 / Math.sqrt(spread(1))
  return (1 - 1 / Math.sqrt(spread(Math.max(0, Math.min(1, p))))) / norm
}

/* The keyframe is generated once, at module load, from the functions above —
 * the physics is real, it is simply baked so the browser can run it without
 * us. `--rp-p` drives the radius (a percentage of the element's own box) and
 * `--rp-s` drives the stroke, so neither the keyframe nor the stylesheet ever
 * mentions a pixel and one copy serves every size. */
const RING_KEYFRAMES = (() => {
  const stops: string[] = []
  for (let i = 0; i <= 50; i++) {
    const p = i / 50
    stops.push(
      `${(p * 100).toFixed(0)}%{--rp-p:${p.toFixed(3)};--rp-s:${strokeLerp(p).toFixed(
        3
      )};opacity:${amplitude(p).toFixed(3)}}`
    )
  }
  return `@keyframes rp-ring{${stops.join("")}}`
})()

/** Every animated class this component emits. The reduced-motion guard has to
 *  name all of them, and the guard test asserts exactly that — a new animated
 *  class that forgets to join this list is the way reduce silently rots. */
export const ANIMATED_CLASSES = ["rp-ring", "rp-appear"] as const

const STYLES = `
@property --rp-p{syntax:"<number>";inherits:false;initial-value:0;}
@property --rp-s{syntax:"<number>";inherits:false;initial-value:0;}
${RING_KEYFRAMES}
@keyframes rp-appear{from{opacity:0}to{opacity:1}}
.rp-ring{
  position:absolute;
  inset:0;
  margin:auto;
  border-radius:50%;
  border-style:solid;
  width:calc(100% * (${R0} + ${(1 - R0).toFixed(3)} * var(--rp-p)));
  height:calc(100% * (${R0} + ${(1 - R0).toFixed(3)} * var(--rp-p)));
  border-width:calc(var(--rp-w0) + (var(--rp-w1) - var(--rp-w0)) * var(--rp-s));
  animation-name:rp-ring;
  animation-duration:${LOOP_MS}ms;
  animation-timing-function:linear;
  animation-iteration-count:infinite;
  will-change:opacity;
}
.rp-appear{
  animation-name:rp-appear;
  animation-duration:200ms;
  animation-timing-function:ease;
  animation-fill-mode:both;
}
@media (prefers-reduced-motion: reduce){
  .rp-ring{animation:none !important;will-change:auto;}
  .rp-appear{animation:none !important;}
}
`

/**
 * The two stroke endpoints, in real pixels, for a mark of this size.
 *
 *  - birth: the newborn crest is the drop's footprint — a solid disc.
 *  - rim: a hairline, with a 1px floor so the mature ring stays crisp at the
 *    12-16px sizes that are ~100 of the call sites. This is why `size` is a
 *    real layout box and not a transform: a scaled 96px mark would carry a
 *    scaled 0.2px hairline and disappear.
 */
export function strokePx(size: number): { birth: number; rim: number } {
  return {
    // EXACTLY half the newborn crest's own diameter, so its two border walls
    // meet in the middle and it renders as a clean filled disc. A hair more
    // and the browser clamps the border against the box and the disc comes
    // out as a rounded SQUARE — visible at 12-24px, and the reason R0 is as
    // large as it is: the drop's footprint has to be wide enough that half of
    // it is still thicker than the hairline it decays to.
    birth: (R0 * size) / 2,
    rim: Math.max(1, size * 0.018),
  }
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
   *  geometry). This is a REAL layout box, not a transform: the stroke
   *  endpoints re-resolve with it, so 12px is a legible hairline ring rather
   *  than a shrunken smudge. */
  size?: number
}

/** The established inline geometry, and the `size` default. */
const INLINE_BASE_PX = 18
/** The mark's size in a full-panel / bounded-drop gate. */
export const PANEL_PX = 96

/** The mark itself: a periodic point source and the crests it makes. Shared
 *  verbatim by both variants — inline and the bounded drop are the SAME
 *  animation at two sizes, never two different marks. */
function RippleMark({
  size,
  colorVar,
  reduced,
}: {
  size: number
  colorVar: string
  reduced: boolean
}) {
  const stroke = strokePx(size)

  const crests = Array.from({ length: RINGS }, (_, i) => {
    // A periodic source is ONE waveform delayed by one emission interval.
    // The delays are negative so the train is already established on the
    // first frame — the old mark showed nothing for its first half second,
    // which is most of a typical tab switch.
    const offset = i / RINGS
    const p = STILL_U + offset >= 1 ? STILL_U + offset - 1 : STILL_U + offset
    return {
      i,
      delay: `${-Math.round(offset * LOOP_MS)}ms`,
      stillP: p.toFixed(3),
      stillS: strokeLerp(p).toFixed(3),
      stillInk: amplitude(p).toFixed(3),
    }
  })

  return (
    <span
      data-testid={reduced ? "ripple-still" : "ripple-mark"}
      data-mark-size={size}
      aria-hidden
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      {crests.map((c) => (
        <span
          key={c.i}
          data-testid="ripple-crest"
          data-crest-index={c.i}
          className="rp-ring"
          style={
            {
              borderColor: colorVar,
              "--rp-w0": `${stroke.birth}px`,
              "--rp-w1": `${stroke.rim}px`,
              "--rp-p": c.stillP,
              "--rp-s": c.stillS,
              animationDelay: c.delay,
              opacity: Number(c.stillInk),
            } as React.CSSProperties
          }
        />
      ))}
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
          "pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 overflow-hidden bg-background text-[color:var(--color-primary)]",
          className
        )}
      >
        <style>{STYLES}</style>
        {isBounded ? (
          <>
            <span className="rp-appear">
              <RippleMark size={PANEL_PX} colorVar="var(--color-primary)" reduced={reduced} />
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
      <RippleMark size={size} colorVar={colorVar} reduced={reduced} />
      {!hideLabel && (
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      )}
    </span>
  )
}

export default RippleLoader
