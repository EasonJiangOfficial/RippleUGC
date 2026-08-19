"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  acquireRippleOverlay,
  RO_CALM_MS,
  RO_CREST_DELAYS_MS,
  RO_CREST_FINAL_SCALE,
  RO_CREST_PEAK_OPACITY,
  RO_CREST_TRAVEL_MS,
  RO_DROP_FALL_MS,
  RO_IDLE_AT_MS,
  RO_IMPACT_MS,
  RO_SPLASH_MS,
  RO_WOBBLE_MS,
} from "@/components/shadcn/ripple-overlay"

/**
 * RippleLoader — the redesign's loading motif (owner spec v3, 2026-07-17):
 * a water-drop whose final ripple *is* the page reveal.
 *
 * `variant="drop"` has two modes:
 *
 *  - MANAGED (default for full-screen use — route `loading.tsx` files,
 *    AppLayout/TrialGate/ReconcileGate): the component renders only a plain
 *    white veil in-tree (so SSR paints calm water) and delegates the whole
 *    animation to the module-level overlay in `ripple-overlay.ts`, mounted
 *    under document.body. Because Suspense yanks fallbacks the moment content
 *    resolves, an in-tree animation can never finish — the managed overlay
 *    OUTLIVES the React unmount and always completes. v4 (owner storyboard
 *    2026-07-17): white screen → a center dot merges into the background →
 *    a blue particle field driven by a real 2D wave-equation sim carries
 *    multiple ripples to the screen edges → everything fades in (~1.25s).
 *
 *  - BOUNDED (any call site passing `className="absolute"`, or explicit
 *    `bounded`): a self-contained, pure-CSS one-shot of the same choreography
 *    inside the positioned parent — design-lab previews and section-level
 *    gates. No timers, no overlay; the parent controls its lifetime.
 *
 * The wave physics both modes share: three crests (not a stamped stack) —
 * trailing crests launch later, travel slower, and die sooner (dispersion +
 * 1/r amplitude decay), each an asymmetric slim ridge (steep leading face,
 * long tail), never a thick glowing band. A small damped wobble marks the
 * impact point. Nothing eases out like a UI element; wavefronts run at
 * near-constant speed with only viscous decay.
 *
 * `variant="inline"` (owner direction, 2026-07-29: "there are multiple
 * different ripple animations… there should only be one"): an 18px slot for
 * buttons and small loading spots. It is NOT a different animation — it is
 * the exact drop→impact→wave-train choreography above, replayed on a loop
 * (`RL_INLINE_CYCLE_MS`) instead of once. The three-concentric-ring pulse
 * this replaced was the "different ripple" the owner was complaining about;
 * `InlineMini` now shares testids (`ripple-drop`, `ripple-crest`) and the
 * `crestBackground` ridge texture with the bounded drop so the two variants
 * read as one family, just scaled.
 *
 * `prefers-reduced-motion: reduce` → no droplet, no crests; a plain quick
 * fade (component) / plain veil + fade-out (overlay). A CSS @media guard
 * (.rl-motion) additionally suppresses every animated element before
 * hydration resolves the JS preference.
 */

// Effect-based detection (starts false, resolves after mount) so SSR and the
// hydrated client agree — no hydration mismatch — while RTL still flushes the
// swap inside act(). Tests drive this by overriding window.matchMedia.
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

interface RippleLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
  /** Force bounded (in-tree) mode. Defaults to true when className contains
   *  "absolute" — those call sites position the loader inside a container. */
  bounded?: boolean
  /** inline variant only: omit the visible uppercase text caption (icon
   *  only). The aria-label still carries `label` for screen readers. Use
   *  this when the loader sits beside its own text — e.g. inside a
   *  <Button> that already renders the action label. */
  hideLabel?: boolean
  /** inline variant only: "current" makes the droplet/splash/wave-train use
   *  currentColor instead of the brand primary, so the loader matches
   *  whatever foreground color it's placed in (e.g. a <Button>'s text color
   *  on primary/destructive/ghost backgrounds, in both themes) — the same
   *  role `text-current` played on the retired Loader2 icon. Defaults to
   *  "primary", matching every existing standalone call site. */
  color?: "primary" | "current"
  /** inline variant only: visual size in px (default 18, the established
   *  inline geometry). Applied as a `transform: scale()` on the icon box, so
   *  every proportion — droplet, fall distance, splash, wave train — scales
   *  uniformly and it stays the exact same animation at any size, from a
   *  12px in-button spinner up to a 64px panel placeholder slot. */
  size?: number
}

/* Keyframes for the in-tree modes (bounded drop + inline). The managed
 * overlay carries its own copy in ripple-overlay.ts. */
const keyframes = `
@keyframes rl-drop-fall {
  0%   { transform: translateY(-42vh) scale(0.9, 1.25); opacity: 0; }
  16%  { opacity: 1; }
  88%  { transform: translateY(-2vh) scale(0.94, 1.18); }
  100% { transform: translateY(0) scale(1, 1); opacity: 1; }
}
@keyframes rl-splash {
  0%   { transform: scale(1, 1); opacity: 0.9; }
  40%  { transform: scale(1.5, 0.4); opacity: 0.65; }
  100% { transform: scale(0.3, 0.3); opacity: 0; }
}
@keyframes rl-rebound {
  0%   { transform: translateY(0) scale(0.45); opacity: 0; }
  28%  { transform: translateY(-1.9rem) scale(0.75); opacity: 0.75; }
  100% { transform: translateY(0) scale(0.3); opacity: 0; }
}
@keyframes rl-crest {
  0%   { transform: scale(0.04); opacity: 0; }
  6%   { opacity: var(--rl-peak); }
  40%  { opacity: calc(var(--rl-peak) * 0.55); }
  75%  { opacity: calc(var(--rl-peak) * 0.28); }
  100% { transform: scale(var(--rl-final, 1)); opacity: 0; }
}
@keyframes rl-wobble {
  0%   { transform: scale(0.2); opacity: 0.3; }
  30%  { transform: scale(0.55); opacity: 0.18; }
  55%  { transform: scale(0.4); opacity: 0.1; }
  80%  { transform: scale(0.5); opacity: 0.05; }
  100% { transform: scale(0.45); opacity: 0; }
}
@keyframes rl-breath {
  0%   { transform: scale(0.1); opacity: 0; }
  35%  { opacity: 0.09; }
  100% { transform: scale(0.55); opacity: 0; }
}
@keyframes rl-fade-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
/*
 * Inline drop-loop — variant="inline" is the SAME fall-then-ripple animation
 * as variant="drop", just scaled to an 18px slot and looping (owner spec,
 * 2026-07-29: the two variants must read as one animation family, not a
 * generic pulse). Each element's keyframes span the FULL loop period
 * (RL_INLINE_CYCLE_MS) with the visible action placed at the percentage
 * matching the drop choreography's timing; the rest of the cycle holds the
 * element invisible. That is what lets animation-iteration-count: infinite
 * repeat the whole calm-fall-impact-ripple sequence cleanly (a plain
 * delay+infinite loop only offers a constant phase shift, it can't express a
 * "pause, then act, then pause again" cycle on its own).
 *
 * Percentages are tuned so the FADE-OUT tail of the last crest (crest2, ~99%)
 * overlaps almost exactly with the next cycle's droplet fading back IN
 * (~2%) — caught via visual verification: an earlier cut (droplet visible
 * only 9%-27%, crest2 fading out by 92%) left a ~270ms fully-invisible gap
 * every 1600ms cycle, which reads as a stutter/freeze on a continuous
 * loading indicator, not a deliberate pause. The remaining gap here is ~50ms
 * (3% of the cycle) and lands while crest2 is still fading toward zero, not
 * a hard cut to nothing.
 */
@keyframes rl-inline-drop {
  0%   { opacity: 0; transform: translateY(-6px) scale(0.85, 1.3); }
  1%   { opacity: 0; }
  2%   { opacity: 1; transform: translateY(-6px) scale(0.85, 1.3); }
  13%  { transform: translateY(-0.6px) scale(0.92, 1.15); }
  16%  { opacity: 1; transform: translateY(0) scale(1, 1); }
  18%  { opacity: 0; }
  100% { opacity: 0; }
}
@keyframes rl-inline-splash {
  0%, 15% { opacity: 0; transform: scale(0.3); }
  16%     { opacity: 0.85; transform: scale(0.5); }
  30%     { opacity: 0; transform: scale(1.5); }
  100%    { opacity: 0; }
}
@keyframes rl-inline-crest1 {
  0%, 15% { transform: scale(0.05); opacity: 0; }
  17%     { opacity: var(--rl-peak); transform: scale(0.1); }
  40%     { opacity: calc(var(--rl-peak) * 0.55); }
  65%     { opacity: calc(var(--rl-peak) * 0.22); }
  72%     { transform: scale(var(--rl-final, 1)); opacity: 0; }
  100%    { opacity: 0; }
}
@keyframes rl-inline-crest2 {
  0%, 20% { transform: scale(0.05); opacity: 0; }
  23%     { opacity: var(--rl-peak); transform: scale(0.12); }
  50%     { opacity: calc(var(--rl-peak) * 0.5); }
  90%     { opacity: calc(var(--rl-peak) * 0.18); }
  99%     { transform: scale(var(--rl-final, 1)); opacity: 0; }
  100%    { opacity: 0; }
}
/*
 * Pre-hydration reduced-motion guard. usePrefersReducedMotion() starts false
 * and only resolves in an effect after mount, so SSR / the first client paint
 * would otherwise render animated elements for a prefers-reduced-motion user.
 * This @media branch ships in the markup and suppresses every animated element
 * (marked .rl-motion) BEFORE hydration — the !important beats the inline
 * animation styles. The JS reduced branch remains the post-hydration source of
 * truth (it drops the animated markup entirely).
 */
@media (prefers-reduced-motion: reduce) {
  .rl-motion { animation: none !important; opacity: 0 !important; }
}
`

/* Wavefronts travel at near-constant speed with a whisper of viscous decay. */
const WAVE_EASING = "cubic-bezier(0.25, 0.45, 0.6, 0.98)"

/* One full calm→fall→impact→ripple cycle for the inline variant. All inline
 * elements share this exact animation-duration and loop `infinite`, with each
 * element's own keyframes placing its visible action at the matching
 * percentage — see the rl-inline-* keyframes above for why. */
const RL_INLINE_CYCLE_MS = 1600

function tint(strength: number, colorVar = "var(--color-primary)"): string {
  return `color-mix(in oklab, ${colorVar} ${strength}%, transparent)`
}

/* Asymmetric slim ridge — steep leading face, long trailing tail. Thin enough
 * (≈2% of radius) that it stays a fine line even fully expanded. */
function crestBackground(strength: number, colorVar = "var(--color-primary)"): string {
  return `radial-gradient(circle,
    transparent 57.4%,
    ${tint(Math.round(strength * 0.4), colorVar)} 58.2%,
    ${tint(strength, colorVar)} 58.8%,
    ${tint(Math.round(strength * 0.28), colorVar)} 59.6%,
    transparent 60.4%)`
}

/** One crest of the bounded drop's wave train. */
function Crest({ index }: { index: number }) {
  return (
    <span
      data-testid="ripple-crest"
      data-crest-index={index}
      aria-hidden
      className="rl-motion absolute rounded-full"
      style={
        {
          width: "200%",
          height: "200%",
          background: crestBackground(Math.round(RO_CREST_PEAK_OPACITY[index] * 100)),
          "--rl-peak": String(RO_CREST_PEAK_OPACITY[index]),
          "--rl-final": String(RO_CREST_FINAL_SCALE[index]),
          animationName: "rl-crest",
          animationDuration: `${RO_CREST_TRAVEL_MS[index]}ms`,
          animationTimingFunction: WAVE_EASING,
          animationDelay: `${RO_IMPACT_MS + RO_CREST_DELAYS_MS[index]}ms`,
          animationIterationCount: 1,
          animationFillMode: "both",
          opacity: 0,
        } as React.CSSProperties
      }
    />
  )
}

/** Bounded (in-tree) drop: the full choreography as a pure-CSS one-shot —
 *  no timers, no overlay. After the crest train, late-starting breathing
 *  swells loop for as long as the parent keeps it mounted. */
function BoundedDrop({ label, reduced }: { label: string; reduced: boolean }) {
  if (reduced) {
    return (
      <div
        data-testid="ripple-fade"
        data-reduced="true"
        className="flex flex-col items-center justify-center gap-3"
        style={{ animation: "rl-fade-in 200ms ease-out both" }}
      >
        <span className="text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {label}
        </span>
      </div>
    )
  }

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      {/* the falling droplet — gravity easing, slight in-flight elongation */}
      <span
        data-testid="ripple-drop"
        aria-hidden
        className="rl-motion absolute h-3.5 w-3.5 rounded-full bg-[var(--color-primary)]"
        style={{
          animationName: "rl-drop-fall, rl-splash",
          animationDuration: `${RO_DROP_FALL_MS}ms, ${RO_SPLASH_MS}ms`,
          animationTimingFunction: "cubic-bezier(0.55, 0, 0.9, 0.6), ease-out",
          animationDelay: `${RO_CALM_MS}ms, ${RO_IMPACT_MS}ms`,
          animationIterationCount: "1, 1",
          animationFillMode: "both, both",
          opacity: 0,
        }}
      />
      {/* one damped rebound bead — the "plip" */}
      <span
        data-testid="ripple-rebound"
        aria-hidden
        className="rl-motion absolute h-[7px] w-[7px] rounded-full bg-[var(--color-primary)]"
        style={{
          animationName: "rl-rebound",
          animationDuration: `${RO_SPLASH_MS + 120}ms`,
          animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.4, 1)",
          animationDelay: `${RO_IMPACT_MS + 30}ms`,
          animationIterationCount: 1,
          animationFillMode: "both",
          opacity: 0,
        }}
      />
      {/* dispersing crest train */}
      {RO_CREST_DELAYS_MS.map((_, i) => (
        <Crest key={i} index={i} />
      ))}
      {/* damped after-wobble at the impact point */}
      <span
        data-testid="ripple-wobble"
        aria-hidden
        className="rl-motion absolute rounded-full"
        style={{
          width: "14%",
          height: "14%",
          background: `radial-gradient(circle, transparent 52%, ${tint(14)} 57%, transparent 63%)`,
          animationName: "rl-wobble",
          animationDuration: `${RO_WOBBLE_MS}ms`,
          animationTimingFunction: "ease-out",
          animationDelay: `${RO_IMPACT_MS}ms`,
          animationIterationCount: 1,
          animationFillMode: "both",
          opacity: 0,
        }}
      />
      {/* calm breathing swells for long waits — start late, loop forever */}
      {[0, 1750].map((breathDelay, i) => (
        <span
          key={i}
          data-testid="ripple-breath"
          aria-hidden
          className="rl-motion absolute rounded-full"
          style={
            {
              width: "120%",
              height: "120%",
              background: `radial-gradient(circle, transparent 55%, ${tint(9)} 58.5%, transparent 62%)`,
              animationName: "rl-breath",
              animationDuration: "3500ms",
              animationTimingFunction: WAVE_EASING,
              animationDelay: `${RO_IDLE_AT_MS + breathDelay}ms`,
              animationIterationCount: "infinite",
              animationFillMode: "both",
              opacity: 0,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  )
}

/** Managed drop: a plain in-tree veil (SSR paints calm water) + an acquire on
 *  the body-mounted overlay, which survives this component's unmount and
 *  finishes the reveal on its own. */
function ManagedDrop() {
  React.useEffect(() => acquireRippleOverlay(), [])
  return null
}

/** One crest of the inline drop-loop's mini wave train — same crestBackground
 *  ridge texture as the bounded drop's Crest, timed against RL_INLINE_CYCLE_MS
 *  instead of a one-shot delay so it can loop. */
function InlineCrest({
  index,
  keyframeName,
  peakOpacity,
  finalScale,
  colorVar,
}: {
  index: number
  keyframeName: string
  peakOpacity: number
  finalScale: number
  colorVar: string
}) {
  return (
    <span
      data-testid="ripple-crest"
      data-crest-index={index}
      aria-hidden
      className="rl-motion absolute rounded-full"
      style={
        {
          width: "220%",
          height: "220%",
          background: crestBackground(Math.round(peakOpacity * 100), colorVar),
          "--rl-peak": String(peakOpacity),
          "--rl-final": String(finalScale),
          animationName: keyframeName,
          animationDuration: `${RL_INLINE_CYCLE_MS}ms`,
          animationTimingFunction: WAVE_EASING,
          animationIterationCount: "infinite",
          opacity: 0,
        } as React.CSSProperties
      }
    />
  )
}

/** Inline variant — the SAME falling-droplet-then-ripple choreography as
 *  variant="drop" (see file header, Decision 1), scaled to an 18px slot and
 *  looping. A literal 3D droplet reads fine at this size (verified visually);
 *  nothing was simplified away — droplet, impact splash, and a two-crest wave
 *  train, all on one shared loop timeline. */
const INLINE_BASE_PX = 18

function InlineMini({
  label,
  reduced,
  hideLabel,
  color,
  size,
}: {
  label: string
  reduced: boolean
  hideLabel: boolean
  color: "primary" | "current"
  size: number
}) {
  const colorVar = color === "current" ? "currentColor" : "var(--color-primary)"
  const dropClassName =
    color === "current"
      ? "rl-motion absolute h-1 w-1 rounded-full bg-current"
      : "rl-motion absolute h-1 w-1 rounded-full bg-[var(--color-primary)]"

  const scale = size / INLINE_BASE_PX

  if (reduced) {
    // REDUCE MOTION MEANS NO MOTION, NOT NO INDICATOR.
    //
    // This branch used to render the caption and nothing else, so with
    // `hideLabel` — which every migrated Spinner and every Button in its
    // isLoading state passes — it produced a literally EMPTY span. The
    // media query only resolves after mount, so a reduced-motion user watched
    // the page's sole loading indicator appear and then VANISH, leaving a blank
    // area with no signal that anything was still happening (reproduced on the
    // portfolio editor via PortfolioEditView's hideLabel). App-wide regression
    // from #1175/#1179, found 2026-07-30 (review E2).
    //
    // The fallback is a static ripple mark: the same two concentric rings and
    // centre droplet the animation settles into, painted once and never moved.
    // It carries no animationName at all — the CSS `.rl-motion` guard is about
    // suppressing animation, and there is nothing here to suppress. `scale` is
    // applied exactly as in the animated branch so `size` keeps working.
    return (
      <span
        data-testid="ripple-fade"
        data-reduced="true"
        className="inline-flex items-center gap-2"
        style={{ animation: "rl-fade-in 200ms ease-out both" }}
      >
        <span
          data-testid="ripple-still"
          aria-hidden
          className="relative inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center"
          style={scale !== 1 ? { transform: `scale(${scale})` } : undefined}
        >
          {/* outer ring — the dispersed crest.
              Plain `border-color` + `opacity` rather than the tint()
              color-mix() the animated branch uses: this element must survive in
              the widest possible set of renderers (and be assertable in jsdom),
              and there is no gradient here for color-mix to buy anything on. */}
          <span
            className="absolute rounded-full"
            style={{
              width: "100%",
              height: "100%",
              border: "1.5px solid",
              borderColor: colorVar,
              opacity: 0.4,
            }}
          />
          {/* inner ring — the second crest */}
          <span
            className="absolute rounded-full"
            style={{
              width: "58%",
              height: "58%",
              border: "1.5px solid",
              borderColor: colorVar,
              opacity: 0.65,
            }}
          />
          {/* the droplet at rest */}
          <span
            className={
              color === "current"
                ? "absolute h-1 w-1 rounded-full bg-current"
                : "absolute h-1 w-1 rounded-full bg-[var(--color-primary)]"
            }
          />
        </span>
        {!hideLabel && (
          <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            {label}
          </span>
        )}
      </span>
    )
  }


  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="relative inline-flex h-[18px] w-[18px] items-center justify-center overflow-visible"
        style={scale !== 1 ? { transform: `scale(${scale})` } : undefined}
      >
        {/* the falling droplet */}
        <span
          data-testid="ripple-drop"
          aria-hidden
          className={dropClassName}
          style={{
            animationName: "rl-inline-drop",
            animationDuration: `${RL_INLINE_CYCLE_MS}ms`,
            animationTimingFunction: "linear",
            animationIterationCount: "infinite",
            opacity: 0,
          }}
        />
        {/* impact splash */}
        <span
          data-testid="ripple-splash"
          aria-hidden
          className="rl-motion absolute rounded-full"
          style={{
            width: "60%",
            height: "60%",
            background: `radial-gradient(circle, ${tint(60, colorVar)} 0%, ${tint(20, colorVar)} 55%, transparent 72%)`,
            animationName: "rl-inline-splash",
            animationDuration: `${RL_INLINE_CYCLE_MS}ms`,
            animationIterationCount: "infinite",
            opacity: 0,
          }}
        />
        {/* two-crest wave train, dispersing like the bounded drop's */}
        <InlineCrest index={0} keyframeName="rl-inline-crest1" peakOpacity={0.55} finalScale={1} colorVar={colorVar} />
        <InlineCrest index={1} keyframeName="rl-inline-crest2" peakOpacity={0.32} finalScale={0.85} colorVar={colorVar} />
      </span>
      {!hideLabel && (
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      )}
    </span>
  )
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
          "pointer-events-none fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-background text-[color:var(--color-primary)]",
          className
        )}
      >
        <style>{keyframes}</style>
        {isBounded ? <BoundedDrop label={label} reduced={reduced} /> : <ManagedDrop />}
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
      className={cn(color === "current" ? "text-current" : "text-[color:var(--color-primary)]", className)}
    >
      <style>{keyframes}</style>
      <InlineMini label={label} reduced={reduced} hideLabel={hideLabel} color={color} size={size} />
    </span>
  )
}

export default RippleLoader
