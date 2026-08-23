"use client"

import { useEffect, useState } from "react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"
import { SingleRippleDecay } from "@/components/shadcn/single-ripple-decay"
// gauntlet candidate: techno-scan (self-contained block below, additive)
import { TechnoScanLoader } from "@/components/shadcn/techno-scan-loader"
import { WaveInterferenceLoader } from "@/components/shadcn/wave-interference-loader"

/**
 * Full-screen loader demo: remounts the managed drop loader on a fixed cycle
 * so the whole storyboard (white → dot merge → wave train → reveal) replays
 * continuously. Review surface only — nothing links here.
 */
const CYCLE_MS = 3200


/* ---- CANDIDATE: wave-interference (self-contained, additive) ------------ */

function WaveInterferenceCandidate() {
  const [full, setFull] = useState(false)

  useEffect(() => {
    if (!full) return
    const t = setTimeout(() => setFull(false), 9000)
    return () => clearTimeout(t)
  }, [full])

  return (
    <section
      data-testid="candidate-wave-interference"
      className="relative z-[60] mx-auto w-full max-w-3xl rounded-xl border border-[var(--glass-border)] bg-[var(--surface)] p-6"
    >
      <header className="mb-5">
        <h2 className="text-[15px] font-medium text-foreground">
          Candidate: wave interference
        </h2>
        <p className="mt-1 text-[13px] text-muted-foreground">
          Two point sources, slightly out of step. Crests travel outward from
          the stronger one and break into a nodal lattice where the weaker one
          crosses them.
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-8">
        {[18, 24, 48].map((s) => (
          <div key={s} className="flex flex-col items-center gap-2">
            <div style={{ height: 48 }} className="flex items-end">
              <WaveInterferenceLoader hideLabel size={s} />
            </div>
            <span className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {s}px
            </span>
          </div>
        ))}
        <div className="flex flex-col items-center gap-2">
          <div style={{ height: 48 }} className="flex items-end">
            <WaveInterferenceLoader size={24} />
          </div>
          <span className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            label
          </span>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <span className="inline-flex items-center gap-2 rounded-lg bg-[var(--color-primary)] px-3 py-2 text-[13px] text-[color:var(--color-primary-foreground)]">
          <WaveInterferenceLoader hideLabel size={16} color="current" />
          Publishing
        </span>
        <span className="inline-flex items-center gap-2 rounded-lg border border-[var(--glass-border)] px-3 py-2 text-[13px] text-foreground">
          <WaveInterferenceLoader hideLabel size={14} color="current" />
          Saving
        </span>
        <button
          type="button"
          onClick={() => setFull(true)}
          data-testid="wave-show-full"
          className="rounded-lg border border-[var(--glass-border)] px-3 py-2 text-[13px] text-foreground"
        >
          Show full page
        </button>
      </div>

      <div
        data-testid="wave-panel-slot"
        className="relative mt-6 h-[220px] overflow-hidden rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)]"
      >
        <WaveInterferenceLoader variant="drop" className="absolute" />
      </div>

      {full ? <WaveInterferenceLoader variant="drop" /> : null}
    </section>
  )
}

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
      {/* ---- gauntlet candidate: TECHNO SCAN (self-contained, additive) ---- */}
      <section
        data-testid="techno-scan-lab"
        className="relative z-[60] w-full bg-[var(--background)] px-8 py-10 text-[color:var(--foreground)]"
      >
        <h2 className="mb-1 text-sm font-medium uppercase tracking-[0.18em] text-muted-foreground">
          Candidate: techno scan
        </h2>
        <p className="mb-8 max-w-xl text-xs text-muted-foreground">
          One emitter node, one lattice of detector rings, one wave packet
          crossing it at constant speed. Cosine carrier, so rings go dark
          between crests.
        </p>

        <div className="flex flex-wrap items-end gap-10">
          {[12, 14, 18, 24, 32, 48, 64].map((s) => (
            <div key={s} className="flex flex-col items-center gap-3">
              <TechnoScanLoader size={s} hideLabel />
              <span className="text-[10px] tabular-nums text-muted-foreground">{s}px</span>
            </div>
          ))}
        </div>

        <div className="mt-10 flex flex-wrap items-center gap-8">
          <TechnoScanLoader size={18} />
          <TechnoScanLoader size={24} label="SAVING" />
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-[8px] bg-[var(--color-primary)] px-3 py-2 text-[13px] font-medium text-[color:var(--color-primary-foreground)]"
          >
            <TechnoScanLoader size={14} color="current" hideLabel />
            On a filled button
          </button>
          <span className="inline-flex items-center gap-2 rounded-[8px] border border-[var(--glass-border)] px-3 py-2 text-[13px]">
            <TechnoScanLoader size={14} color="current" hideLabel />
            currentColor on surface
          </span>
        </div>

        <div
          data-testid="techno-scan-panel"
          className="relative mt-10 h-[320px] w-full overflow-hidden rounded-[12px] border border-[var(--glass-border)]"
        >
          <TechnoScanLoader variant="drop" className="absolute" />
        </div>
      </section>

      {showing ? <RippleLoader key={cycle} variant="drop" /> : null}
      <WaveInterferenceCandidate />
      <SingleRippleDecayCandidate />
    </main>
  )
}

/* ---- gauntlet candidate: SINGLE RIPPLE DECAY (self-contained, additive) ---- */
function SingleRippleDecayCandidate() {
  const [block, setBlock] = useState(false)

  return (
    <section
      data-testid="srd-lab"
      className="relative z-[60] w-full bg-[var(--background)] px-8 py-10 text-[color:var(--foreground)]"
    >
      <div className="mb-8 flex items-start justify-between gap-6">
        <div>
          <h2 className="mb-1 text-sm font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Candidate: single ripple decay
          </h2>
          <p className="max-w-xl text-xs text-muted-foreground">
            One drop, one wave packet, constant speed, viscous decay. Crest,
            trough, crest. Dot-grid renderer at 32px and above.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setBlock((b) => !b)}
          className="shrink-0 rounded-[8px] border border-[var(--glass-border)] px-3 py-2 text-xs"
        >
          {block ? "hide" : "show"} full-page block
        </button>
      </div>

      <div data-testid="srd-sizes" className="flex flex-wrap items-end gap-10">
        {[12, 14, 18, 24, 32, 48, 64].map((s) => (
          <div key={s} className="flex flex-col items-center gap-3">
            <SingleRippleDecay size={s} hideLabel />
            <span className="text-[10px] tabular-nums text-muted-foreground">{s}px</span>
          </div>
        ))}
      </div>

      <div data-testid="srd-context" className="mt-10 flex flex-wrap items-center gap-8">
        <SingleRippleDecay size={18} />
        <SingleRippleDecay size={24} label="SAVING" />
        <button
          type="button"
          className="inline-flex items-center gap-2 rounded-[8px] bg-[var(--color-primary)] px-3 py-2 text-[13px] font-medium text-[color:var(--color-primary-foreground)]"
        >
          <SingleRippleDecay size={14} color="current" hideLabel />
          On a filled button
        </button>
        <span className="inline-flex items-center gap-2 rounded-[8px] border border-[var(--glass-border)] px-3 py-2 text-[13px]">
          <SingleRippleDecay size={14} color="current" hideLabel />
          currentColor on surface
        </span>
      </div>

      <div
        data-testid="srd-panel"
        className="relative mt-10 h-[320px] w-full overflow-hidden rounded-[12px] border border-[var(--glass-border)]"
      >
        <SingleRippleDecay variant="drop" className="absolute" />
      </div>

      {block ? <SingleRippleDecay variant="drop" /> : null}
    </section>
  )
}
