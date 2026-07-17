"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * RippleLoader — the redesign's loading motif (plan §4), a water-drop
 * ripple: a small drop lands, four concentric rings emanate outward until
 * they visibly reach the edges of the viewport, and the overlay fades to
 * reveal the page as the last ring nears the edge. Pure CSS keyframes/
 * transitions — no per-frame JS. Two variants:
 *
 *  - `drop`   full-screen: drop lands (~130ms) → 4 rings expand out to
 *             ~1.5x the viewport's longest side, staggered, easing out,
 *             fading/thinning as they grow (amplitude dies with distance)
 *             → the whole overlay fades ~250ms. One pass completes in
 *             ~1.15s (under the 1.2s budget). If the loader is still
 *             mounted after a pass (a genuinely long wait — Suspense/plan
 *             checks aren't fixed-duration), it replays rather than going
 *             blank, so every call site still renders sensibly no matter
 *             how long the real condition takes.
 *  - `inline` mini drop+ring cycle for containers/buttons — same visual
 *             language, no full-screen overlay, loops continuously.
 *
 * `prefers-reduced-motion: reduce` → rings are skipped entirely; a plain,
 * quick fade only (MANDATORY). The reduced-motion branch is the
 * load-bearing accessibility path and is covered by tests (a mutation
 * there must turn the suite red).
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

const RING_COUNT = 4
// Timing budget (ms), full-screen variant. Kept comfortably under the 1.2s
// ceiling so the animation never reads as slow.
const DROP_MS = 130
const RING_STAGGER_MS = 130
const RING_DURATION_MS = 620
const FADE_DURATION_MS = 250
// "mount to fully revealed" — the overlay starts fading as the last ring
// (delay DROP_MS + 3*STAGGER = 520ms, ends 1140ms) nears the edge.
const FADE_DELAY_MS = 900
const TOTAL_CYCLE_MS = FADE_DELAY_MS + FADE_DURATION_MS // 1150ms, under the 1.2s budget
// Brief invisible pause before replaying, only reached on genuinely long
// waits (most call sites unmount the loader well before this).
const CYCLE_PAUSE_MS = 200

interface RippleLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
}

const keyframes = `
@keyframes rl-drop {
  0%   { transform: scale(0.3); opacity: 0; }
  55%  { transform: scale(1.2); opacity: 1; }
  100% { transform: scale(1); opacity: 1; }
}
@keyframes rl-ring {
  0%   { transform: scale(0.02); opacity: 0.55; border-width: 5px; }
  25%  { opacity: 0.4; }
  100% { transform: scale(1.5); opacity: 0; border-width: 0.5px; }
}
@keyframes rl-ring-inline {
  0%   { transform: scale(0.3); opacity: 0.6; border-width: 2px; }
  100% { transform: scale(1); opacity: 0; border-width: 0.5px; }
}
@keyframes rl-pulse-dot {
  0%, 100% { transform: scale(0.6); opacity: 0.5; }
  50%      { transform: scale(1); opacity: 1; }
}
@keyframes rl-fade-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
/*
 * Pre-hydration reduced-motion guard. usePrefersReducedMotion() starts false
 * and only resolves in an effect after mount, so SSR / the first client paint
 * would otherwise render animated rings for a prefers-reduced-motion user.
 * This @media branch ships in the markup and suppresses every animated element
 * (marked .rl-motion) BEFORE hydration — the !important beats the inline
 * animation/opacity styles. The JS reduced branch remains the post-hydration
 * source of truth (it drops the ring/drop markup entirely).
 */
@media (prefers-reduced-motion: reduce) {
  .rl-motion { animation: none !important; opacity: 0 !important; }
}
`

function FullScreenDrop({ label, reduced }: { label: string; reduced: boolean }) {
  // One-shot-per-cycle bookkeeping only — no per-frame JS. `key={cycle}`
  // remounts the animated children so their CSS keyframes restart cleanly;
  // `revealed` drives the overlay's own opacity transition.
  const [cycle, setCycle] = React.useState(0)
  const [revealed, setRevealed] = React.useState(false)

  React.useEffect(() => {
    if (reduced) return
    setRevealed(false)
    // Fade STARTS at FADE_DELAY_MS (900ms) and, over FADE_DURATION_MS (250ms),
    // COMPLETES at TOTAL_CYCLE_MS (1150ms). Replay only fires after the fade has
    // fully completed plus a brief pause (1350ms) — never mid-fade, so a long
    // wait never strobes the opacity back up while the overlay is still fading.
    const revealTimer = setTimeout(() => setRevealed(true), FADE_DELAY_MS)
    const loopTimer = setTimeout(() => setCycle((c) => c + 1), TOTAL_CYCLE_MS + CYCLE_PAUSE_MS)
    return () => {
      clearTimeout(revealTimer)
      clearTimeout(loopTimer)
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
      data-revealed={revealed ? "true" : "false"}
      className="relative flex h-full w-full items-center justify-center transition-opacity"
      style={{ transitionDuration: `${FADE_DURATION_MS}ms`, opacity: revealed ? 0 : 1 }}
    >
      <React.Fragment key={cycle}>
        {/* falling droplet */}
        <span
          data-testid="ripple-drop"
          className="rl-motion absolute h-3 w-3 rounded-full bg-[var(--color-primary)]"
          style={{ animation: `rl-drop ${DROP_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1) both` }}
        />
        {/* impact rings — expand toward the viewport edges while thinning/fading */}
        {Array.from({ length: RING_COUNT }).map((_, i) => (
          <span
            key={i}
            data-testid="ripple-ring"
            className="rl-motion absolute rounded-full border-solid border-[color:var(--color-primary)]"
            style={{
              width: "100vmax",
              height: "100vmax",
              marginLeft: "-50vmax",
              marginTop: "-50vmax",
              animation: `rl-ring ${RING_DURATION_MS}ms cubic-bezier(0.22, 0.61, 0.36, 1) ${
                DROP_MS + i * RING_STAGGER_MS
              }ms both`,
            }}
          />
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
          "fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-background text-[color:var(--color-primary)]",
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
