"use client";

import { useCallback, useEffect, useState } from "react";

import FeatureCards from "@/components/landing/FeatureCards";

/**
 * The interactive half of the feature-cards harness.
 *
 * ⚠️ THE SLIDER IS NOT THE POINT — THE URL IS. A `whileInView` spring cannot be
 * screenshotted at "mid-wave" by scrolling to a guessed pixel, so the top copy
 * is driven from a value instead: a human gets the slider and a REPLAY button,
 * a capture script gets `?p=0.45`, and `?hud=0` removes the control so the
 * frame under test is the only thing in the shot.
 *
 * ⚠️ REPLAY REMOUNTS THE SCROLL-DRIVEN COPY, IT DOES NOT REWIND IT. The real
 * section's viewport trigger is `once: true` — deliberately, so the entrance
 * is not a tic on every scroll past — which means there is nothing to rewind.
 * Bumping a `key` throws the subtree away and builds a fresh one, which is the
 * only honest way to watch the same first-time entrance twice.
 *
 * The query string is read in an effect rather than through `useSearchParams`
 * so this page needs no Suspense boundary; the cost is one frame at p=0, which
 * is why the capture commands pass a short wait.
 */
export default function FeatureCardsHarnessClient() {
  const [progress, setProgress] = useState(0);
  const [hud, setHud] = useState(true);
  const [replayKey, setReplayKey] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const p = Number.parseFloat(params.get("p") ?? "");
    if (Number.isFinite(p)) setProgress(Math.min(1, Math.max(0, p)));
    if (params.get("hud") === "0") setHud(false);
  }, []);

  const replay = useCallback(() => {
    setReplayKey((k) => k + 1);
    // Send the live copy back off-screen so its `whileInView` can fire again.
    document
      .getElementById("fc-harness-live")
      ?.scrollIntoView({ block: "start" });
  }, []);

  return (
    <div className="relative left-1/2 -ml-[50vw] -mt-6 w-screen lg:-mt-8 2xl:-mt-10">
      {/* ── The frame under test, pinned to the slider ─────────────────── */}
      <FeatureCards progressOverride={progress} />

      {hud && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex items-center gap-4 bg-[#08090C]/85 px-6 py-4 backdrop-blur">
          <label
            htmlFor="feature-cards-progress"
            className="font-mono text-xs uppercase tracking-[0.12em] text-themed-dim"
          >
            wave
          </label>
          <input
            id="feature-cards-progress"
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
          <button
            type="button"
            onClick={replay}
            // Lowercase on purpose: `__tests__/design/typography-hierarchy.test.ts`
            // bans caps on an interactive control, and the slider's own LABEL
            // beside it is not one — so the two do not have to match.
            className="rounded-badge border border-[rgba(255,255,255,0.22)] px-3 py-1.5 font-mono text-xs tracking-[0.12em] text-themed hover:border-[rgba(255,255,255,0.45)]"
          >
            replay
          </button>
        </div>
      )}

      {/* ── The boundary the section actually arrives on ────────────────
          The checkerboard ends on a FLAT WHITE FRAME and this section starts
          on white, so the only thing that proves the handover is a white strip
          above it: if the wash ever grew a visible top edge, it would show
          here and nowhere else. */}
      <div
        className="flex h-[70svh] items-end justify-center pb-10"
        style={{ backgroundColor: "#FFFFFF" }}
      >
        <p
          className="font-mono text-xs uppercase tracking-[0.12em]"
          style={{ color: "#002FA7" }}
        >
          Checker flip ends here — flat white
        </p>
      </div>

      {/* ── The real thing: scroll-triggered, loops running ─────────────── */}
      <div id="fc-harness-live">
        <FeatureCards key={replayKey} />
      </div>

      <div
        className="flex h-[50svh] items-start justify-center pt-10"
        style={{ backgroundColor: "#FFFFFF" }}
      >
        <p
          className="font-mono text-xs uppercase tracking-[0.12em]"
          style={{ color: "#002FA7" }}
        >
          Next section starts here
        </p>
      </div>
    </div>
  );
}
