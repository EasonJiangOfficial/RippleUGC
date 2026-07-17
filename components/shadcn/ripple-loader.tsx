"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * RippleLoader — the redesign's loading motif: a one-shot water-drop reveal
 * (owner spec, 2026-07-17). The choreography, in order:
 *
 *   1. CALM   (0–120ms)      screen is completely white — still water.
 *   2. DROP   (120–500ms)    a droplet falls in from above and lands center.
 *   3. SPLASH (500–780ms)    impact: the drop squashes and a rebound droplet
 *                            pops up and falls back — the "plip".
 *   4. RIPPLE (500–1650ms)   five feathered wave fronts disperse outward at
 *                            near-constant speed (water waves don't ease-out),
 *                            thinning and fading as amplitude dies with
 *                            distance, until the lead ring passes the screen
 *                            edge (165vmax covers any viewport). A faint
 *                            expanding sheen tints the surface behind the
 *                            rings so the whole screen reads as disturbed
 *                            water, not just outlines.
 *   5. REVEAL (1500–1950ms)  as the last rings near the edge the overlay —
 *                            effect AND white background together — fades
 *                            out, letting the page fade in beneath it.
 *
 * Long waits: most call sites unmount the loader well before the reveal
 * finishes. If one is still mounted 600ms AFTER the reveal has fully
 * completed (a genuinely long condition — Suspense, plan checks), the white
 * fades back in gently and the sequence replays from the droplet. The fade
 * always completes before any replay — the v1 strobe (replaying mid-fade)
 * is structurally impossible here.
 *
 * Two variants:
 *  - `drop`   the full-screen reveal described above.
 *  - `inline` a small steady-state drop+ring pulse for containers/buttons —
 *             same visual language, loops continuously, no overlay.
 *
 * `prefers-reduced-motion: reduce` → no droplet, no rings, no replay; a
 * plain quick fade only (MANDATORY accessibility path, test-covered). A CSS
 * @media guard (.rl-motion) additionally suppresses every animated element
 * before hydration resolves the JS preference.
 */

// Effect-based detection (starts false, resolves after mount) so SSR and the
// hydrated client agree — no hydration mismatch — while RTL still flushes the
// swap inside act(). Tests drive this by overriding window.matchMedia.
function usePrefersReducedMotion(): boolean {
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

/* ── Timeline (ms from cycle start) ─────────────────────────────────────── */
const CALM_MS = 120 // still white before the drop appears
const DROP_FALL_MS = 380 // droplet fall duration
const IMPACT_MS = CALM_MS + DROP_FALL_MS // 500 — the splash + first ring fire here
const SPLASH_MS = 280 // squash + rebound droplet
const RING_COUNT = 5
const RING_STAGGER_MS = 140 // successive wave fronts
const RING_TRAVEL_MS = 1150 // impact-center → past the screen edge
// Lead ring reaches the edge region ≈ IMPACT+RING_TRAVEL (1650). The reveal
// starts a touch earlier so the fade overlaps the rings' last stretch.
const REVEAL_AT_MS = 1500
const REVEAL_FADE_MS = 450
const REVEAL_DONE_MS = REVEAL_AT_MS + REVEAL_FADE_MS // 1950
// Replay only on genuinely long waits: hold fully-revealed, then fade the
// white back before the next droplet. Next cycle starts at 3050ms.
const REPLAY_HOLD_MS = 600
const REPLAY_FADE_IN_MS = 500

interface RippleLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
}

const keyframes = `
@keyframes rl-drop-fall {
  0%   { transform: translateY(-42vh) scale(0.55); opacity: 0; }
  18%  { opacity: 1; }
  100% { transform: translateY(0) scale(1); opacity: 1; }
}
@keyframes rl-splash {
  0%   { transform: scale(1, 1); opacity: 1; }
  35%  { transform: scale(1.55, 0.45); opacity: 0.9; }
  70%  { transform: scale(0.7, 1.2); opacity: 0.5; }
  100% { transform: scale(0.4, 0.4); opacity: 0; }
}
@keyframes rl-rebound {
  0%   { transform: translateY(0) scale(0.5); opacity: 0; }
  30%  { transform: translateY(-2.4rem) scale(0.85); opacity: 0.9; }
  60%  { transform: translateY(-3rem) scale(0.7); opacity: 0.7; }
  100% { transform: translateY(0) scale(0.35); opacity: 0; }
}
/* Wave fronts travel at near-constant speed — amplitude (opacity/thickness
   via the feathered gradient) decays, velocity barely does. */
@keyframes rl-wavefront {
  0%   { transform: scale(0.015); opacity: 0.62; }
  30%  { opacity: 0.44; }
  100% { transform: scale(1); opacity: 0; }
}
/* Faint expanding sheen behind the rings — the disturbed-surface tint. */
@keyframes rl-sheen {
  0%   { transform: scale(0.02); opacity: 0.5; }
  60%  { opacity: 0.22; }
  100% { transform: scale(1); opacity: 0; }
}
@keyframes rl-fade-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes rl-pulse-dot {
  0%, 100% { transform: scale(0.6); opacity: 0.5; }
  50%      { transform: scale(1); opacity: 1; }
}
@keyframes rl-ring-inline {
  0%   { transform: scale(0.3); opacity: 0.6; border-width: 2px; }
  100% { transform: scale(1); opacity: 0; border-width: 0.5px; }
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

/** One feathered wave front. The radial-gradient band (transparent → tint →
 *  transparent) reads as a raised water ridge rather than a hard outline;
 *  successive fronts get thinner/fainter — amplitude decay. */
function WaveFront({ index }: { index: number }) {
  const delay = IMPACT_MS + index * RING_STAGGER_MS
  // Band thickness and strength fall off with each successive front.
  const band = 7 - index // % of the radius the ridge occupies
  const strength = 32 - index * 5 // color-mix percentage of the tint
  return (
    <span
      data-testid="ripple-ring"
      aria-hidden
      className="rl-motion absolute rounded-full"
      style={{
        width: "165vmax",
        height: "165vmax",
        background: `radial-gradient(circle,
          transparent ${58 - band}%,
          color-mix(in oklab, var(--color-primary) ${strength}%, transparent) ${58 - band / 2}%,
          color-mix(in oklab, var(--color-primary) ${Math.round(strength * 0.55)}%, transparent) ${58 + band / 2}%,
          transparent ${58 + band}%)`,
        animationName: "rl-wavefront",
        animationDuration: `${RING_TRAVEL_MS + index * 60}ms`,
        // Constant-speed travel with only a whisper of terminal easing —
        // water waves do not ease out.
        animationTimingFunction: "cubic-bezier(0.3, 0.5, 0.55, 0.95)",
        animationDelay: `${delay}ms`,
        animationIterationCount: 1,
        animationFillMode: "both",
        opacity: 0,
      }}
    />
  )
}

function FullScreenDrop({ label, reduced }: { label: string; reduced: boolean }) {
  // Cycle bookkeeping only — no per-frame JS. `key={cycle}` remounts the
  // animated children so their one-shot keyframes restart cleanly; `phase`
  // drives the overlay's own opacity transition.
  const [cycle, setCycle] = React.useState(0)
  const [phase, setPhase] = React.useState<"running" | "revealed" | "refilling">("running")

  React.useEffect(() => {
    if (reduced) return
    setPhase("running")
    // Reveal STARTS at REVEAL_AT_MS and COMPLETES at REVEAL_DONE_MS. The
    // replay chain only begins REPLAY_HOLD_MS after the fade has fully
    // finished, and re-whitens over REPLAY_FADE_IN_MS before the next
    // droplet — the fade is never interrupted mid-flight.
    const revealTimer = setTimeout(() => setPhase("revealed"), REVEAL_AT_MS)
    const refillTimer = setTimeout(
      () => setPhase("refilling"),
      REVEAL_DONE_MS + REPLAY_HOLD_MS
    )
    const replayTimer = setTimeout(
      () => setCycle((c) => c + 1),
      REVEAL_DONE_MS + REPLAY_HOLD_MS + REPLAY_FADE_IN_MS
    )
    return () => {
      clearTimeout(revealTimer)
      clearTimeout(refillTimer)
      clearTimeout(replayTimer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, cycle])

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
    <div
      data-testid="ripple-drop-cycle"
      data-phase={phase}
      className="relative flex h-full w-full items-center justify-center transition-opacity"
      style={{
        transitionDuration:
          phase === "refilling" ? `${REPLAY_FADE_IN_MS}ms` : `${REVEAL_FADE_MS}ms`,
        transitionTimingFunction: "ease-out",
        opacity: phase === "revealed" ? 0 : 1,
      }}
    >
      <React.Fragment key={cycle}>
        {/* the falling droplet — gravity easing (accelerates into impact) */}
        <span
          data-testid="ripple-drop"
          aria-hidden
          className="rl-motion absolute h-3.5 w-3.5 rounded-full bg-[var(--color-primary)]"
          style={{
            animationName: "rl-drop-fall, rl-splash",
            animationDuration: `${DROP_FALL_MS}ms, ${SPLASH_MS}ms`,
            animationTimingFunction: "cubic-bezier(0.5, 0, 0.95, 0.6), ease-out",
            animationDelay: `${CALM_MS}ms, ${IMPACT_MS}ms`,
            animationIterationCount: "1, 1",
            animationFillMode: "both, both",
            opacity: 0,
          }}
        />
        {/* the rebound droplet that pops back up off the surface */}
        <span
          data-testid="ripple-rebound"
          aria-hidden
          className="rl-motion absolute h-2 w-2 rounded-full bg-[var(--color-primary)]"
          style={{
            animationName: "rl-rebound",
            animationDuration: `${SPLASH_MS + 140}ms`,
            animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.4, 1)",
            animationDelay: `${IMPACT_MS + 40}ms`,
            animationIterationCount: 1,
            animationFillMode: "both",
            opacity: 0,
          }}
        />
        {/* disturbed-surface sheen expanding beneath the wave fronts */}
        <span
          data-testid="ripple-sheen"
          aria-hidden
          className="rl-motion absolute rounded-full"
          style={{
            width: "165vmax",
            height: "165vmax",
            background:
              "radial-gradient(circle, color-mix(in oklab, var(--color-primary) 7%, transparent) 0%, color-mix(in oklab, var(--color-primary) 4%, transparent) 45%, transparent 70%)",
            animationName: "rl-sheen",
            animationDuration: `${RING_TRAVEL_MS + 250}ms`,
            animationTimingFunction: "cubic-bezier(0.3, 0.5, 0.55, 0.95)",
            animationDelay: `${IMPACT_MS}ms`,
            animationIterationCount: 1,
            animationFillMode: "both",
            opacity: 0,
          }}
        />
        {/* the dispersing wave fronts */}
        {Array.from({ length: RING_COUNT }).map((_, i) => (
          <WaveFront key={i} index={i} />
        ))}
      </React.Fragment>
    </div>
  )
}

function InlineMini({ label, reduced }: { label: string; reduced: boolean }) {
  if (reduced) {
    return (
      <span
        data-testid="ripple-fade"
        data-reduced="true"
        className="inline-flex items-center gap-2"
        style={{ animation: "rl-fade-in 200ms ease-out both" }}
      >
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-2">
      <span className="relative inline-flex h-[18px] w-[18px] items-center justify-center">
        <span
          data-testid="ripple-drop"
          className="rl-motion absolute h-1 w-1 rounded-full bg-[var(--color-primary)]"
          style={{ animation: "rl-pulse-dot 1200ms ease-in-out infinite" }}
        />
        {Array.from({ length: 2 }).map((_, i) => (
          <span
            key={i}
            data-testid="ripple-ring"
            className="rl-motion absolute rounded-full border-solid border-[color:var(--color-primary)]"
            style={{
              width: 18,
              height: 18,
              animation: `rl-ring-inline 1200ms cubic-bezier(0.22, 0.61, 0.36, 1) ${i * 350}ms infinite`,
            }}
          />
        ))}
      </span>
      <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
        {label}
      </span>
    </span>
  )
}

export function RippleLoader({
  variant = "inline",
  label = "LOADING",
  className,
}: RippleLoaderProps) {
  const reduced = usePrefersReducedMotion()

  if (variant === "drop") {
    return (
      <div
        role="status"
        aria-label={label}
        data-testid="ripple-loader"
        data-variant="drop"
        data-reduced={reduced ? "true" : "false"}
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-background text-[color:var(--color-primary)]",
          className
        )}
      >
        <style>{keyframes}</style>
        <FullScreenDrop label={label} reduced={reduced} />
      </div>
    )
  }

  return (
    <span
      role="status"
      aria-label={label}
      data-testid="ripple-loader"
      data-variant="inline"
      data-reduced={reduced ? "true" : "false"}
      className={cn("text-[color:var(--color-primary)]", className)}
    >
      <style>{keyframes}</style>
      <InlineMini label={label} reduced={reduced} />
    </span>
  )
}

export default RippleLoader
