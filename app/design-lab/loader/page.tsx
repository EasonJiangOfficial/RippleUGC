"use client"

import { useEffect, useState } from "react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"

/**
 * Full-screen loader demo: remounts the managed drop loader on a fixed cycle
 * so the whole storyboard (white → dot merge → wave train → reveal) replays
 * continuously. Review surface only — nothing links here.
 */
const CYCLE_MS = 3200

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
    <main className="flex min-h-screen items-center justify-center bg-[var(--background)]">
      <p className="max-w-md text-center text-sm text-themed-muted">
        Ripple loader demo — the full-screen drop replays every{" "}
        {(CYCLE_MS / 1000).toFixed(1)}s. The page text underneath is what the
        reveal fades into.
      </p>
      {showing ? <RippleLoader key={cycle} variant="drop" /> : null}
    </main>
  )
}
