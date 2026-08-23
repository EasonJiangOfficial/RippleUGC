"use client"

import { useEffect, useState } from "react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"

/**
 * Loader review surface. Nothing links here.
 *
 * Every block below renders the REAL shipped `RippleLoader` — there are no
 * candidate copies any more. The gauntlet candidates (techno-scan, wave
 * interference, single-ripple-decay) were deleted with the redesign: a lab
 * page full of stale near-copies is how the wrong mark gets reviewed.
 *
 * The full-screen managed drop remounts on a fixed cycle so the page-reveal
 * storyboard replays continuously.
 */
const CYCLE_MS = 3200

const SIZES = [12, 14, 18, 24, 32, 48, 64, 96]

export default function LoaderPreviewPage() {
  const [cycle, setCycle] = useState(0)
  const [showing, setShowing] = useState(true)

  useEffect(() => {
    const stop = setTimeout(() => setShowing(false), CYCLE_MS - 900)
    const next = setTimeout(() => {
      setCycle((c) => c + 1)
      setShowing(true)
    }, CYCLE_MS)
    return () => {
      clearTimeout(stop)
      clearTimeout(next)
    }
  }, [cycle])

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background p-8">
      <p className="max-w-md text-center text-sm text-muted-foreground">
        Ripple loader demo — the full-screen drop replays every{" "}
        {(CYCLE_MS / 1000).toFixed(1)}s. The page text underneath is what the
        reveal fades into.
      </p>

      <section
        data-testid="ripple-lab"
        className="relative z-[60] w-full bg-[var(--background)] px-8 py-10 text-[color:var(--foreground)]"
      >
        <h2 className="mb-1 text-sm font-medium uppercase tracking-[0.18em] text-muted-foreground">
          Loading mark (SHIPPED)
        </h2>
        <p className="mb-8 max-w-xl text-xs text-muted-foreground">
          A drop every 800ms. One crest per drop, constant speed, dying to
          geometric spreading and viscous damping. Nothing on screen is static.
        </p>

        <div data-testid="ripple-sizes" className="flex flex-wrap items-end gap-10">
          {SIZES.map((s) => (
            <div key={s} className="flex flex-col items-center gap-3">
              <RippleLoader size={s} hideLabel />
              <span className="text-[10px] tabular-nums text-muted-foreground">{s}px</span>
            </div>
          ))}
        </div>

        <div data-testid="ripple-context" className="mt-10 flex flex-wrap items-center gap-8">
          <RippleLoader size={18} />
          <RippleLoader size={24} label="SAVING" />
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-[8px] bg-[var(--color-primary)] px-3 py-2 text-[13px] font-medium text-[color:var(--color-primary-foreground)]"
          >
            <RippleLoader size={14} color="current" hideLabel />
            On a filled button
          </button>
          <span className="inline-flex items-center gap-2 rounded-[8px] border border-[var(--glass-border)] px-3 py-2 text-[13px]">
            <RippleLoader size={14} color="current" hideLabel />
            currentColor on surface
          </span>
        </div>

        <div
          data-testid="ripple-panel"
          className="relative mt-10 h-[320px] w-full overflow-hidden rounded-[12px] border border-[var(--glass-border)]"
        >
          <RippleLoader variant="drop" className="absolute" />
        </div>
      </section>

      {showing ? <RippleLoader key={cycle} variant="drop" /> : null}
    </main>
  )
}
