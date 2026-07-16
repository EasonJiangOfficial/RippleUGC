"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * RippleLoader — the redesign's loading motif (plan §4), styled to the
 * CURRENT app palette (--color-primary ink, current fonts). Pure CSS/SVG;
 * no animation library. Two variants:
 *
 *  - `drop`   full-screen "the drop": a droplet falls and its impact spawns
 *             four concentric rings that expand while their stroke thins
 *             and fades. Content is meant to fade/rise in beneath it. <900ms.
 *  - `inline` mini-ripple for containers/buttons: two pulsing concentric
 *             rings + a small "LOADING" microlabel.
 *
 * `prefers-reduced-motion: reduce` → a plain, motionless fade (MANDATORY).
 * The reduced-motion branch is the load-bearing accessibility path and is
 * covered by tests (a mutation there must turn the suite red).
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

interface RippleLoaderProps {
  variant?: "drop" | "inline"
  label?: string
  className?: string
}

const keyframes = `
@keyframes rl-drop {
  0%   { transform: translateY(-140%) scale(0.6); opacity: 0; }
  55%  { transform: translateY(-10%) scale(1); opacity: 1; }
  70%  { transform: translateY(0) scaleY(0.55) scaleX(1.25); opacity: 1; }
  100% { transform: translateY(0) scale(0); opacity: 0; }
}
@keyframes rl-expand {
  0%   { transform: scale(0.15); opacity: 0; stroke-width: 6; }
  25%  { opacity: 0.9; }
  100% { transform: scale(1); opacity: 0; stroke-width: 0.75; }
}
@keyframes rl-pulse {
  0%, 100% { transform: scale(0.72); opacity: 0.35; }
  50%      { transform: scale(1); opacity: 1; }
}
@keyframes rl-fade-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
`

function FullScreenDrop({ label, reduced }: { label: string; reduced: boolean }) {
  if (reduced) {
    // Motionless fallback: static concentric rings + label, single fade-in.
    return (
      <div
        data-testid="ripple-fade"
        data-reduced="true"
        className="flex flex-col items-center justify-center gap-4"
        style={{ animation: "rl-fade-in 200ms ease-out both" }}
      >
        <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <circle
              key={i}
              data-testid="ripple-ring"
              cx="36"
              cy="36"
              r={10 + i * 11}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              opacity={0.5 - i * 0.12}
            />
          ))}
        </svg>
        <span className="text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {label}
        </span>
      </div>
    )
  }

  return (
    <div className="relative flex h-24 w-24 items-center justify-center">
      {/* falling droplet */}
      <span
        data-testid="ripple-drop"
        className="absolute h-3 w-3 rounded-full bg-[var(--color-primary)]"
        style={{ animation: "rl-drop 820ms cubic-bezier(0.4, 0, 0.2, 1) forwards" }}
      />
      {/* impact rings — expand while the stroke thins and fades */}
      <svg
        className="absolute inset-0 h-full w-full overflow-visible"
        viewBox="0 0 96 96"
        aria-hidden="true"
      >
        {Array.from({ length: RING_COUNT }).map((_, i) => (
          <circle
            key={i}
            data-testid="ripple-ring"
            cx="48"
            cy="48"
            r="40"
            fill="none"
            stroke="currentColor"
            strokeWidth={6}
            style={{
              transformOrigin: "48px 48px",
              opacity: 0,
              animation: `rl-expand 900ms cubic-bezier(0.2, 0.6, 0.3, 1) ${
                360 + i * 160
              }ms infinite`,
            }}
          />
        ))}
      </svg>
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
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          {Array.from({ length: 2 }).map((_, i) => (
            <circle
              key={i}
              data-testid="ripple-ring"
              cx="9"
              cy="9"
              r={4 + i * 3.5}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              opacity={0.7 - i * 0.3}
            />
          ))}
        </svg>
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </span>
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-2">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        {Array.from({ length: 2 }).map((_, i) => (
          <circle
            key={i}
            data-testid="ripple-ring"
            cx="9"
            cy="9"
            r={4 + i * 3.5}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.25}
            style={{
              transformOrigin: "9px 9px",
              animation: `rl-pulse 1200ms ease-in-out ${i * 300}ms infinite`,
            }}
          />
        ))}
      </svg>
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
          "fixed inset-0 z-50 flex items-center justify-center bg-background text-[color:var(--color-primary)]",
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
