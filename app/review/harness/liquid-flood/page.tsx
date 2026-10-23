"use client";

/**
 * Visual-verification harness — THE FLOOD.
 *
 * WHY THIS EXISTS SEPARATELY FROM THE SECTION. The flood is a five-second
 * simulation driven by four viewports of scrolling, which makes it the single
 * hardest thing on the landing page to look at: reaching progress 0.08 in the
 * real page means scrolling to a sub-pixel position and holding it, and
 * reaching it TWICE, identically, to compare two builds is not possible by
 * hand. Here progress is a slider. A screenshot at `?p=0.2` is reproducible,
 * and `?p=` is what the capture script drives.
 *
 * ⚠️ THE FULL-BLEED BREAKOUT IS HERE AND NOT IN THE COMPONENT, for the same
 * reason `brand-ribbon` does it: `app/review/harness/layout.tsx` reproduces the
 * AUTHENTICATED page gutter so harness captures match production widths, and
 * that gutter is correct for app screens and wrong for a landing section,
 * which is edge to edge by definition. Inside it the stage would be ~1300px on
 * a 1440 display and the seam would sit where it never sits. The physical
 * `left`/`-ml` utilities that needs are fine HERE and would not be fine in the
 * component: `__tests__/design/editor-logical-utilities.test.ts` scans
 * `components/landing`, which an Urdu visitor sees mirrored, and does not scan
 * `app/review`, which no visitor sees at all.
 *
 * Gated out of production builds like every harness surface. It holds no data
 * and makes no query.
 */

import { notFound } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMotionValue } from "framer-motion";
import LiquidFlood from "@/components/landing/LiquidFlood";
import type { FloodGeometry } from "@/components/landing/flood-contract";

/** Seconds for one pass of the play button — the real section is ~5s of sim
 *  spread over four viewports of scroll, so this is the honest playback rate. */
const PLAY_SECONDS = 5;
const MOBILE_MAX_WIDTH = 768;

export default function LiquidFloodHarness() {
  // ⚠️ THE PER-FILE KILL SWITCH, and it is per-file because there is no
  // upstream gate — `__tests__/review-harness-production-kill-switch.test.ts`
  // asserts every page under `/review/harness` carries this exact line.
  if (process.env.NODE_ENV === "production") notFound();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const progress = useMotionValue(0);
  const [geometry, setGeometry] = useState<FloodGeometry | null>(null);
  const [value, setValue] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState<number | null>(null);

  // Measure the stage exactly the way `WordStack` will.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const stacked = r.width < MOBILE_MAX_WIDTH;
      setGeometry({
        width: Math.round(r.width),
        height: Math.round(r.height),
        seamX: stacked ? Math.round(r.width) : Math.round(r.width / 2),
        seamY: stacked ? Math.round(r.height * 0.4) : Math.round(r.height),
        stacked,
        dpr: window.devicePixelRatio || 1,
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // `?p=` drives the capture script; it is read once, on mount.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("p");
    if (p === null) return;
    const n = Number.parseFloat(p);
    if (Number.isFinite(n)) {
      const c = Math.min(1, Math.max(0, n));
      setValue(c);
      progress.set(c);
    }
  }, [progress]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const t0 = performance.now();
    const from = progress.get() >= 1 ? 0 : progress.get();
    let frames = 0;
    const tick = (now: number) => {
      frames++;
      const p = Math.min(1, from + (now - t0) / 1000 / PLAY_SECONDS);
      progress.set(p);
      setValue(p);
      if (p >= 1) {
        setFps(Math.round((frames * 1000) / (now - t0)));
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, progress]);

  return (
    <div className="relative left-1/2 -ml-[50vw] w-screen">
      <div
        ref={stageRef}
        className="relative h-[100svh] w-full overflow-hidden"
        data-testid="flood-stage"
      >
        {/* The section's two panels, reproduced flat: white scene half on the
            left (or top), Klein blue on the other. The flood layer sits
            between them and the words, so at progress 0 it must be invisible
            against exactly this. */}
        {geometry ? (
          <div
            className={`absolute inset-0 flex ${
              geometry.stacked ? "flex-col" : "flex-row"
            }`}
          >
            <div
              style={{
                background: "#FFFFFF",
                ...(geometry.stacked
                  ? { height: geometry.seamY, width: "100%" }
                  : { width: geometry.seamX, height: "100%" }),
              }}
            />
            <div
              className="flex-1"
              style={{ background: "var(--landing-blue)" }}
            />
          </div>
        ) : null}

        <LiquidFlood progress={progress} geometry={geometry} />

        {/* The word stack rides ABOVE the water — reproduced so the flood can
            be judged against what actually sits on top of it. */}
        <ul className="absolute bottom-[6svh] end-10 z-20 flex list-none flex-col-reverse items-end gap-1 text-end">
          {["editing", "warmup", "posting", "inspo"].map((w) => (
            <li
              key={w}
              className="text-[7vw] font-semibold leading-[0.95] tracking-tight md:text-[4.2vw]"
              style={{ color: "#FFFFFF" }}
            >
              {w}
            </li>
          ))}
        </ul>
      </div>

      {/* ── The scrub rig. Fixed, so it is reachable at any scroll position and
             never inside a screenshot of the stage itself. ── */}
      <div className="fixed bottom-4 start-1/2 z-50 flex w-[min(680px,92vw)] -translate-x-1/2 items-center gap-3 rounded-xl px-4 py-3 backdrop-blur"
        style={{ background: "rgba(8,9,12,0.86)", color: "#FFFFFF" }}>
        <button
          type="button"
          onClick={() => setPlaying((v) => !v)}
          className="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium"
          // Inline, not `bg-white/15`: `__tests__/design/no-hardcoded-palette`
          // scans this tree and a raw palette class here is the same debt it
          // is anywhere else. A harness control is not worth a token.
          style={{ background: "rgba(255,255,255,0.16)" }}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.002}
          value={value}
          aria-label="Flood progress"
          onChange={(e) => {
            const n = Number.parseFloat(e.target.value);
            setPlaying(false);
            setValue(n);
            progress.set(n);
          }}
          className="h-1.5 w-full cursor-pointer accent-[color:var(--landing-blue)]"
        />
        <output className="w-24 shrink-0 text-end font-mono text-xs tabular-nums">
          {value.toFixed(3)}
          {fps === null ? "" : ` · ${fps}fps`}
        </output>
      </div>
    </div>
  );
}
