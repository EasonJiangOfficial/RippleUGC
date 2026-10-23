"use client";

import { useEffect, useState } from "react";

import CheckerFlip from "@/components/landing/CheckerFlip";

/**
 * The interactive half of the checker-flip harness.
 *
 * ⚠️ THE SLIDER IS NOT THE POINT — THE URL IS. A scroll-driven section cannot
 * be screenshotted at "progress 0.45" by scrolling to a guessed pixel, so this
 * page drives the component from a value instead. A human gets the slider; a
 * capture script gets `?p=0.45`, and `?hud=0` removes the control so the frame
 * under test is the only thing in the shot. Without that second flag every
 * capture carries a translucent panel over the bottom of the grid, which is
 * exactly the region where the phase-2 wave starts.
 *
 * The query string is read in an effect rather than through `useSearchParams`
 * so this page needs no Suspense boundary; the cost is one frame at p=0, which
 * is why the capture commands pass a short wait.
 */
export default function CheckerFlipHarnessClient() {
  const [progress, setProgress] = useState(0);
  const [hud, setHud] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const p = Number.parseFloat(params.get("p") ?? "");
    if (Number.isFinite(p)) setProgress(Math.min(1, Math.max(0, p)));
    if (params.get("hud") === "0") setHud(false);
  }, []);

  return (
    <div className="relative left-1/2 -ml-[50vw] -mt-6 w-screen lg:-mt-8 2xl:-mt-10">
      {/* ── The frame under test, driven by the slider ────────────────── */}
      <CheckerFlip progressOverride={progress} />

      {hud && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex items-center gap-4 bg-[#08090C]/85 px-6 py-4 backdrop-blur">
          <label
            htmlFor="checker-flip-progress"
            className="font-mono text-xs uppercase tracking-[0.12em] text-themed-dim"
          >
            progress
          </label>
          <input
            id="checker-flip-progress"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={progress}
            onChange={(e) => setProgress(Number(e.target.value))}
            className="h-1 flex-1 cursor-pointer"
          />
          <output className="w-14 font-mono text-xs tabular-nums text-themed">
            {progress.toFixed(2)}
          </output>
        </div>
      )}

      {/* ── The same section again, in context and scroll-driven ───────────
          The slider proves the choreography; only this proves the BOUNDARY —
          that the pinned frame arrives on the blue above it with no visible
          page motion, and hands off to white below. */}
      <div className="flex h-[60svh] items-end justify-center pb-10" style={{ backgroundColor: "var(--landing-blue, #002FA7)" }}>
        <p className="font-mono text-xs uppercase tracking-[0.12em]" style={{ color: "#FFFFFF" }}>
          Section 3 tail — the ribbon ends on this blue
        </p>
      </div>

      <CheckerFlip />

      <div className="flex h-[80svh] items-start justify-center pt-10" style={{ backgroundColor: "#FFFFFF" }}>
        <p className="font-mono text-xs uppercase tracking-[0.12em]" style={{ color: "#002FA7" }}>
          Section 4 — the typeform starts on white
        </p>
      </div>
    </div>
  );
}
