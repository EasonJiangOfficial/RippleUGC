"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { usePrefersReducedMotion } from "@/components/shadcn/ripple-loader"

/**
 * SingleRippleDecay — loader candidate "single-ripple-decay".
 *
 * ONE ripple, perfectly damped. One drop lands, one wave packet leaves at
 * constant speed and dies of viscosity. Nothing else. The rhythm is a steady
 * drip, so a second copy of the identical packet runs half a cycle out of
 * phase and there is never a frame with nothing on screen.
 *
 * WHY IT LOOKS LIKE WATER AND THE OLD MARK DID NOT
 * ------------------------------------------------
 * `components/auth/RippleField.tsx` — the effect the owner already likes —
 * evaluates cos(2*pi*x / wavelength) per cell, so the disturbance ALTERNATES:
 * crest, trough, crest. A one-stop radial gradient can only ever add ink, so
 * the old loader could not produce a trough and read as a decal. Here the
 * troughs are the wide transparent gaps between three thin ridges, which is
 * optically the same thing: a bright annulus with a dark interior.
 *
 * Five properties are carried over verbatim from the field, measured from it:
 *
 *  1. Interior trough. Three ridges at r, 0.58r and 0.16r with wide gaps
 *     (~33% duty cycle). The field measures ~28%.
 *  2. Near-full-alpha crest. The field peaks at alpha 0.92; the old loader
 *     topped out at a measured 0.19 because it multiplied a 55% tint by a
 *     0.55 element opacity. Here the gradient is opaque and element opacity
 *     carries the ENTIRE amplitude, so peak alpha is exactly 0.92, once.
 *  3. Asymmetric envelope. Leading (outward) face falls off over 0.68W,
 *     trailing over 1.5W — the field's 2.2:1 ratio. The front edge arrives.
 *  4. Constant speed, viscous decay. The field's radius is literally
 *     speed * age, so `--srd-r` is linear in time and only the amplitude
 *     decays: exp(-2.2t) / sqrt(r), sampled at nine keyframe stops.
 *  5. Death by fading, never a radius cap. Amplitude reaches 0 exactly as
 *     the ring reaches the box edge.
 *
 * DISPERSION comes for free: ridge half-width W grows with r
 * (0.05 -> 0.08 of the half-box) while ridge SPACING is 0.42r, so the packet
 * starts as a blob and refines into a hairline ring. No extra animation.
 *
 * THE TECHNO LAYER. At >= 120px the packet is masked by a dot grid, so a
 * smooth wavefront becomes a staircase of lit pixels — the field's own
 * quantisation, for two CSS properties instead of 13,560 fillRects a frame.
 * Below that the cell is the same scale as the ridge and the mask destroys
 * the packet instead of stylising it (measured at 64px, see GRID_MIN_PX), so
 * the same packet renders smooth. One physics core, two renderers.
 *
 * COST. Zero JavaScript, zero rAF, zero canvas. Three spans, two of which
 * repaint one radial gradient per frame inside a box that is at most 200px
 * on a side. Browsers do not paint offscreen elements and pause animations on
 * a hidden tab, so it costs nothing when it is not being looked at. Contrast
 * with the field, which measures 2.8s of script per 4s wall clock.
 *
 * REDUCED MOTION is a real image, not a stub: the same packet frozen at two
 * radii plus the impact point, which is what the animation looks like at its
 * most informative instant. Nothing moves and nothing is missing.
 */

/** One ripple's whole life. A new drop lands every SRD_CYCLE_MS / 2. */
export const SRD_CYCLE_MS = 1400

const BASE_PX = 18
/**
 * The grid is a LARGE-FORMAT renderer, and the floor is set by the ridge, not
 * by the box. A cell only styles the wavefront if the ridge is ~3 cells wide;
 * at fewer than that the quantisation is the same scale as the feature and it
 * destroys the packet instead of stylising it. Measured at 64px / 4px cells:
 * the crest-trough-crest structure disappeared into a fuzzy dotted disc and
 * read dimmer than the smooth 48px mark beside it. Ridge span is ~0.10 * size,
 * so 3 cells of >= 4px needs >= 120px.
 */
const CELLS_ACROSS = 25
const GRID_MIN_PX = 120

function tint(strength: number, colorVar: string): string {
  return strength >= 100
    ? colorVar
    : `color-mix(in oklab, ${colorVar} ${strength}%, transparent)`
}

/**
 * The wave packet as a single radial gradient, in the element's own px space.
 * `--srd-r` (registered <number>, 0..1) is the crest radius as a fraction of
 * the half-box; every other length derives from it inside calc(), so ONE
 * animated property drives the entire shape at every size.
 */
function packet(colorVar: string): string {
  const R = "var(--srd-R)"
  const W = "var(--srd-W)"
  return `radial-gradient(circle closest-side,
    transparent calc(0.16 * ${R} - 1.5 * ${W}),
    ${tint(14, colorVar)} calc(0.16 * ${R}),
    transparent calc(0.16 * ${R} + 0.68 * ${W}),
    transparent calc(0.58 * ${R} - 1.5 * ${W}),
    ${tint(42, colorVar)} calc(0.58 * ${R}),
    transparent calc(0.58 * ${R} + 0.68 * ${W}),
    transparent calc(${R} - 1.5 * ${W}),
    ${tint(100, colorVar)} ${R},
    transparent calc(${R} + 0.68 * ${W}))`
}

/**
 * amplitude(t) = 0.92 * exp(-2.2t) / sqrt(max(t, 0.25)), normalised, with a
 * 3% impact ramp at birth and a clean zero at death. Radius is linear in t:
 * r = 0.02 + 0.98t. Sampled, then played back with animation-timing-function:
 * linear, because an eased curve between nine stops would stutter nine times.
 */
const css = `
@property --srd-r {
  syntax: "<number>";
  inherits: false;
  initial-value: 0.34;
}
@keyframes srd-ripple {
  0%   { --srd-r: 0.020; opacity: 0; }
  3%   { --srd-r: 0.049; opacity: 0.92; }
  15%  { --srd-r: 0.167; opacity: 0.74; }
  30%  { --srd-r: 0.314; opacity: 0.485; }
  45%  { --srd-r: 0.461; opacity: 0.285; }
  60%  { --srd-r: 0.608; opacity: 0.177; }
  75%  { --srd-r: 0.755; opacity: 0.114; }
  90%  { --srd-r: 0.902; opacity: 0.075; }
  100% { --srd-r: 1.000; opacity: 0; }
}
@keyframes srd-impact {
  0%   { transform: scale(0.25); opacity: 0; }
  4%   { transform: scale(1);    opacity: 0.95; }
  22%  { transform: scale(0.5);  opacity: 0; }
  100% { transform: scale(0.25); opacity: 0; }
}
@keyframes srd-fade-in { from { opacity: 0; } to { opacity: 1; } }
/* Pre-hydration guard: usePrefersReducedMotion resolves only in an effect, so
   SSR and the first client paint would otherwise animate for a reduce user. */
@media (prefers-reduced-motion: reduce) {
  .rl-motion { animation: none !important; }
}
`

/** One wave packet. `phase` 0 or 0.5 of the cycle. */
const GRID_DOT = "radial-gradient(circle, black 0 44%, transparent 58%)"

function gridMask(cell: number) {
  return {
    maskImage: GRID_DOT,
    maskSize: `${cell}px ${cell}px`,
    maskRepeat: "repeat" as const,
    maskPosition: "center" as const,
    WebkitMaskImage: GRID_DOT,
    WebkitMaskSize: `${cell}px ${cell}px`,
    WebkitMaskRepeat: "repeat" as const,
    WebkitMaskPosition: "center" as const,
  }
}

function Packet({
  index,
  colorVar,
  half,
  cell,
  still,
}: {
  index: number
  colorVar: string
  half: number
  cell: number | null
  still?: number
}) {
  const mask = cell ? gridMask(cell) : null

  return (
    <span
      data-testid="ripple-crest"
      data-crest-index={index}
      aria-hidden
      className={cn("absolute inset-0 rounded-full", still === undefined && "rl-motion")}
      style={
        {
          "--srd-half": `${half}px`,
          "--srd-R": "calc(var(--srd-r) * var(--srd-half))",
          // Dispersion: the packet widens as it travels, with a sub-pixel floor
          // so the mature hairline ring never vanishes at 12-18px.
          "--srd-W": "max(0.9px, calc(var(--srd-half) * (0.05 + 0.03 * var(--srd-r))))",
          ...(still === undefined
            ? {
                animationName: "srd-ripple",
                animationDuration: `${SRD_CYCLE_MS}ms`,
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                animationDelay: `${-index * (SRD_CYCLE_MS / 2)}ms`,
                opacity: 0,
              }
            : { "--srd-r": String(still) }),
          background: packet(colorVar),
          ...mask,
        } as unknown as React.CSSProperties
      }
    />
  )
}

interface SingleRippleDecayProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
  bounded?: boolean
  hideLabel?: boolean
  color?: "primary" | "current"
  size?: number
}

function Mark({
  size,
  colorVar,
  reduced,
}: {
  size: number
  colorVar: string
  reduced: boolean
}) {
  const half = size / 2
  // Below 32px the grid has too few cells to read as anything but a square.
  const cell =
    size >= GRID_MIN_PX ? Math.min(8, Math.max(4, Math.round(size / CELLS_ACROSS))) : null
  // The impact point. 12% of the box, so ~2px at 18px and 24px at 200px.
  const dot = Math.max(2, Math.round(size * 0.12))

  if (reduced) {
    // A real frame of the animation, not a stub: the two packets at the
    // instant they carry the most information, plus the impact point at rest.
    return (
      <span
        data-testid="ripple-fade"
        data-reduced="true"
        aria-hidden
        className="relative block shrink-0"
        style={{ width: size, height: size }}
      >
        <span data-testid="ripple-still" className="absolute inset-0">
        <span style={{ position: "absolute", inset: 0, opacity: 0.45 }}>
          <Packet index={0} colorVar={colorVar} half={half} cell={cell} still={0.34} />
        </span>
        <span style={{ position: "absolute", inset: 0, opacity: 0.11 }}>
          <Packet index={1} colorVar={colorVar} half={half} cell={cell} still={0.82} />
        </span>
        <span
          className="absolute rounded-full"
          style={{
            width: dot,
            height: dot,
            left: `calc(50% - ${dot / 2}px)`,
            top: `calc(50% - ${dot / 2}px)`,
            background: colorVar,
            ...(cell ? gridMask(cell) : null),
            opacity: 0.55,
          }}
        />
        </span>
      </span>
    )
  }

  return (
    <span
      className="relative block shrink-0"
      style={{ width: size, height: size }}
    >
      <Packet index={0} colorVar={colorVar} half={half} cell={cell} />
      <Packet index={1} colorVar={colorVar} half={half} cell={cell} />
      {/* the drop landing — one short beat per impact, twice per packet cycle */}
      <span
        data-testid="ripple-drop"
        aria-hidden
        className="rl-motion absolute rounded-full"
        style={{
          width: dot,
          height: dot,
          left: `calc(50% - ${dot / 2}px)`,
          top: `calc(50% - ${dot / 2}px)`,
          background: colorVar,
          ...(cell ? gridMask(cell) : null),
          animationName: "srd-impact",
          animationDuration: `${SRD_CYCLE_MS / 2}ms`,
          animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.4, 1)",
          animationIterationCount: "infinite",
          opacity: 0,
        }}
      />
    </span>
  )
}

export function SingleRippleDecay({
  variant = "inline",
  label = "LOADING",
  className,
  bounded,
  hideLabel = false,
  color = "primary",
  size = BASE_PX,
}: SingleRippleDecayProps) {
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
          "pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 overflow-hidden bg-background",
          className
        )}
      >
        <style>{css}</style>
        {/* A page loader is a figure on a page, not a full-bleed field. 200px
            keeps the per-frame repaint at ~40k px instead of a viewport. */}
        <Mark size={200} colorVar={colorVar} reduced={reduced} />
        <span className="text-[11px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {label}
        </span>
      </div>
    )
  }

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
      style={reduced ? { animation: "srd-fade-in 200ms ease-out both" } : undefined}
    >
      <style>{css}</style>
      <Mark size={size} colorVar={colorVar} reduced={reduced} />
      {!hideLabel && (
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      )}
    </span>
  )
}

export default SingleRippleDecay
