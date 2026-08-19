// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the MOTIF's geometry.
 *
 * The signal motif is the page's whole thesis: "one impulse, a decaying wave
 * train, drawn as a cross-section on a graticule". `wavePoints()` computes it
 * and `SignalWave` writes the result into a `points` attribute. Two existing
 * floors touch that motif and neither looks at the numbers:
 *
 *  - design-language-svg-paint.test.tsx checks the COLOUR on `stroke=`/`fill=`.
 *  - design-language-positioning.test.tsx checks the wave has a containing
 *    block, i.e. WHERE the <svg> box lands — not what is drawn inside it.
 *
 * Everything geometry can get wrong here fails SILENTLY. An SVG `points`
 * attribute is parsed leniently: a `NaN` coordinate makes the browser drop
 * the polyline (and every point after it) with no console error, so the
 * "cross-section" renders as a bare axis line and a screenshot review reads
 * it as an intentionally empty panel. Likewise a crest pushed past the
 * viewBox is CLIPPED, not scaled — `preserveAspectRatio="none"` means the
 * excursion is silently sliced flat at the frame edge and the wave train
 * reads as a square wave.
 *
 * These are all reachable from an ordinary edit, because every knob is a
 * bare number at the call site (`amp={72} lambda={72} tau={240}`) with no
 * type or range protecting it: `amp` raised past `h/2` clips, `tau` raised
 * kills the decay the caption promises, an odd `w` ends the trace a column
 * short of its own frame (the loop steps `x += 2`), and dropping the
 * `Math.abs` in the envelope makes the left half diverge exponentially
 * instead of decaying.
 *
 * Every number below is READ BACK off the real component's rendered DOM —
 * `w`/`h` from the viewBox, `amp` from the impulse line the component itself
 * draws — so nothing here re-implements `wavePoints`.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

type Wave = {
  where: string;
  w: number;
  h: number;
  cx: number;
  cy: number;
  /** Peak excursion, as the component's OWN impulse line declares it. */
  amp: number;
  pts: Array<{ x: number; y: number }>;
  raw: string;
};

/**
 * Every motif in the page, in the given theme. A motif is an <svg> that
 * carries the wave train; the page's other SVG (the checkbox tick) has no
 * polyline, so the polyline is what identifies it.
 */
function waves(theme: "light" | "dark"): Wave[] {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const out: Wave[] = [];

  for (const svg of Array.from(container.querySelectorAll("svg"))) {
    const poly = svg.querySelector("polyline");
    if (!poly) continue;

    const box = (svg.getAttribute("viewBox") ?? "").trim().split(/\s+/).map(Number);
    expect(box).toHaveLength(4);
    const [, , w, h] = box;

    // The impulse: the one dashed line, drawn from the crest down to the
    // axis. Its y1 IS the amplitude the component is claiming.
    const impulse = Array.from(svg.querySelectorAll("line")).filter((l) =>
      l.getAttribute("stroke-dasharray"),
    );
    expect(impulse).toHaveLength(1);
    const y1 = Number(impulse[0].getAttribute("y1"));
    const y2 = Number(impulse[0].getAttribute("y2"));

    const raw = poly.getAttribute("points") ?? "";
    const pts = raw
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => {
        const [x, y] = p.split(",");
        return { x: Number(x), y: Number(y) };
      });

    out.push({
      where: `svg[viewBox="0 0 ${w} ${h}"]`,
      w,
      h,
      cx: w / 2,
      cy: h / 2,
      amp: y2 - y1,
      pts,
      raw,
    });
  }
  return out;
}

/** The largest excursion from the axis over a slice of the frame. */
const envelope = (wv: Wave, keep: (d: number) => boolean) =>
  Math.max(...wv.pts.filter((p) => keep(Math.abs(p.x - wv.cx))).map((p) => Math.abs(p.y - wv.cy)));

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the motif is a wave train that fits its own frame",
  (theme) => {
    it("draws the motif at all — a page with no wave train would pass every check below vacuously", () => {
      const found = waves(theme);
      expect(found.length).toBeGreaterThanOrEqual(3);
      for (const wv of found) expect(wv.pts.length).toBeGreaterThan(50);
    });

    it("writes only real numbers, so no coordinate silently drops the polyline", () => {
      const bad: string[] = [];
      for (const wv of waves(theme)) {
        // Guard the SOURCE text too: `Number("")` is 0 and `Number(undefined)`
        // is NaN, so a malformed pair could otherwise parse into a plausible
        // point. Every token must be a signed decimal, nothing else.
        for (const pair of wv.raw.split(/\s+/).filter(Boolean)) {
          if (!/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(pair)) bad.push(`${wv.where} — "${pair}"`);
        }
        for (const p of wv.pts) {
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
            bad.push(`${wv.where} — (${p.x}, ${p.y})`);
          }
        }
      }
      expect(bad).toEqual([]);
    });

    it("keeps every crest and trough inside the viewBox, so nothing is clipped flat", () => {
      const clipped: string[] = [];
      for (const wv of waves(theme)) {
        for (const p of wv.pts) {
          if (p.y < 0 || p.y > wv.h) {
            clipped.push(`${wv.where} — y=${p.y} outside 0..${wv.h}`);
          }
        }
        // The impulse marker is drawn to the crest, so it has to fit too.
        if (wv.cy - wv.amp < 0) clipped.push(`${wv.where} — impulse top ${wv.cy - wv.amp} above the frame`);
      }
      expect(clipped).toEqual([]);
    });

    it("spans the full frame — the trace starts at the left edge and reaches the right", () => {
      const short: string[] = [];
      for (const wv of waves(theme)) {
        const first = wv.pts[0];
        const last = wv.pts[wv.pts.length - 1];
        if (first.x !== 0) short.push(`${wv.where} — starts at x=${first.x}, not 0`);
        if (last.x !== wv.w) short.push(`${wv.where} — ends at x=${last.x}, not ${wv.w}`);
      }
      expect(short).toEqual([]);
    });

    it("is symmetric about the impulse — the two halves of the cross-section mirror", () => {
      const skew: string[] = [];
      for (const wv of waves(theme)) {
        // Sampling is uniform and the frame is centred, so point i mirrors
        // point n-1-i. If it does not, the sweep below is measuring nothing.
        const n = wv.pts.length;
        expect(wv.pts[0].x + wv.pts[n - 1].x).toBe(wv.w);
        for (let i = 0; i < Math.floor(n / 2); i++) {
          const a = wv.pts[i];
          const b = wv.pts[n - 1 - i];
          if (a.y !== b.y) skew.push(`${wv.where} — x=${a.x} y=${a.y} vs x=${b.x} y=${b.y}`);
        }
      }
      expect(skew).toEqual([]);
    });

    it("crests exactly where the impulse marker points, so the diagram does not lie", () => {
      const lying: string[] = [];
      for (const wv of waves(theme)) {
        const crest = Math.min(...wv.pts.map((p) => p.y));
        if (crest !== wv.cy - wv.amp) {
          lying.push(`${wv.where} — crest y=${crest}, impulse points at ${wv.cy - wv.amp}`);
        }
      }
      expect(lying).toEqual([]);
    });

    it("decays — the wave train is spent by the frame edge, which is the whole caption", () => {
      const undecayed: string[] = [];
      for (const wv of waves(theme)) {
        const peak = envelope(wv, (d) => d <= 1);
        const edge = envelope(wv, (d) => d >= 0.4 * wv.w);
        expect(peak).toBeGreaterThan(0);
        if (edge / peak > 0.3) {
          undecayed.push(`${wv.where} — edge/peak = ${(edge / peak).toFixed(2)}`);
        }
      }
      expect(undecayed).toEqual([]);
    });
  },
);
