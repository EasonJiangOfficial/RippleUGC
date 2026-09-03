"use client";

/**
 * BRAND RIBBON — a white band winding across International Klein Blue, carrying
 * "used by creators at:" and the marks of the brands our creators work with.
 *
 * ═══ THE REFERENCE, AND WHAT WE TOOK FROM IT ═══════════════════════════════
 * Owner: *"background is klien blue solid and the strip is white and it has all
 * the images of the brands creators are from, and as you scroll the winding
 * strip moves untill it's off screen and onto the next section"*, pointing at
 * the "Computer unifies" section of perplexity.ai/products/computer.
 *
 * Perplexity draws that with CANVAS, not SVG: three stacked `<canvas>` layers
 * (`unifies-dreamcloud` for the ground, then `unifies-helix-back` and
 * `unifies-helix-front`) so a TWISTING band can pass behind and in front of
 * itself. We are not twisting — our band winds in plane — so the second and
 * third layers buy us nothing, and canvas would cost us the two things this
 * section is actually made of: real `<img>` logos the browser caches, and
 * accessible names on them. A screen reader gets nothing at all out of a
 * canvas. So: SVG.
 *
 * ═══ HOW OURS WORKS ════════════════════════════════════════════════════════
 * ONE path (`RIBBON_PATH_D`), drawn twice into one SVG:
 *
 *   • the BAND is that path stroked white at 190 units with round caps, inside
 *     a `<g>` carrying a `feGaussianBlur`. Blurring the stroked shape is what
 *     feathers its edges; the reference's band has no hard boundary anywhere.
 *   • the CONTENT rides the same path, in a sibling `<g>` with NO filter, so
 *     the logos stay sharp on a soft band.
 *
 * Content placement is measured, not guessed: the path is sampled once with
 * `getPointAtLength` into a lookup table of {x, y, angle} at ~3-unit steps.
 * After that, positioning an item is an array index — no geometry per frame.
 *
 * ⚠️ NOTHING IN THE SCROLL LOOP TOUCHES REACT STATE. `useScroll` gives a motion
 * value; `useMotionValueEvent` writes `transform` straight onto the item `<g>`
 * refs and the ribbon wrapper. Re-rendering ~30 `<image>` elements per scroll
 * event is the version of this that drops frames.
 *
 * ═══ i18n ══════════════════════════════════════════════════════════════════
 * ⛔ THE LABEL IS HARD-CODED AND THAT IS TEMPORARY. `components/landing` is on
 * the surface guarded by `__tests__/design/editor-surface-is-translated.test.ts`,
 * so this string must come through `useEditorT("landing")` — but the catalogues
 * (`lib/i18n/{en,hi,id,tl,ur}/landing/page.ts`) are owned by another agent this
 * round and `MessageKey<"landing">` is a typed union, so a key that is not in
 * them yet is a compile error rather than a fallback. The key to add is
 * `brandRibbon.label` → "used by creators at:", after which the annotation
 * below comes off and this reads `{t("brandRibbon.label")}`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
} from "framer-motion";

import {
  BRANDS,
  COMPACT_FRAME,
  COMPACT_MAX_WIDTH,
  DESKTOP_FRAME,
  ITEM_SPACING,
  REDUCED_SPACING,
  RIBBON_PATH_D,
  itemDistance,
  repeatsForLength,
  ribbonItems,
  spacingForLength,
  tiltAngle,
  tiltOpacity,
} from "./brand-ribbon-path";

/** One sampled point on the path: position plus the tangent, in degrees. */
type Sample = { x: number; y: number; angle: number };

/** Sampling step, in path units. Small enough that 90px logos never jitter. */
const SAMPLE_STEP = 3;

function sampleRibbon(path: SVGPathElement): {
  samples: Sample[];
  length: number;
} {
  // jsdom implements neither of these; every caller must survive their absence.
  /**
   * ⚠️ BOTH GEOMETRY METHODS, NOT JUST THE FIRST ONE. jsdom implements
   * `getTotalLength` and does NOT implement `getPointAtLength`, so a guard on
   * `getTotalLength` alone passes and the very next line throws
   * "path.getPointAtLength is not a function" — which is exactly what happened
   * the moment this section was mounted into `app/LandingClient.tsx` and the
   * landing page's own suites started rendering it.
   *
   * The empty-sample fallback below is the correct answer in that
   * environment: with no layout engine there is no curve to walk, and the
   * band renders as nothing rather than taking the page down with it.
   */
  if (
    typeof path.getTotalLength !== "function" ||
    typeof path.getPointAtLength !== "function"
  ) {
    return { samples: [], length: 0 };
  }
  const length = path.getTotalLength();
  const count = Math.max(2, Math.ceil(length / SAMPLE_STEP));
  const samples: Sample[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const d = (i / count) * length;
    const p = path.getPointAtLength(d);
    // Tangent from a short forward difference. Cheaper and steadier than
    // differentiating the cubics, and it is a one-time cost.
    const q = path.getPointAtLength(Math.min(length, d + SAMPLE_STEP));
    samples[i] = {
      x: p.x,
      y: p.y,
      angle: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI,
    };
  }
  return { samples, length };
}

export default function BrandRibbon() {
  /**
   * ⬅️ THE LABEL WAS AN `i18n-exempt` LITERAL AND IS NOT ANY MORE. This
   * file's own header said the key was "pending"; `brandRibbon.label` now
   * exists in all five catalogues, so both render sites read it through the
   * same `t` every other landing surface uses. `components/landing` is covered
   * by `__tests__/design/editor-surface-is-translated.test.ts`, and a
   * marketing band reading "used by creators at:" in English above translated
   * copy is exactly what that guard is for.
   *
   * ⛔ THE THIRTY BRAND NAMES STAY LITERALS. They are proper nouns — the
   * catalogue's own docblock exempts them by name — and a translator asked
   * for the Urdu of a company is being asked the wrong question.
   */
  const t = useEditorT("landing");
  const prefersReduced = useReducedMotion() ?? false;
  /**
   * ⚠️ `useReducedMotion` DISAGREES WITH ITSELF ACROSS HYDRATION. It reads
   * `matchMedia` in a state initialiser, so on a machine that asks for reduced
   * motion the first CLIENT render says true while the SERVER render said
   * false — and the track's height depends on it, which is a React hydration
   * error, not a cosmetic one. Gating on `mounted` makes both first renders
   * agree and lets the truth arrive in an effect.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const reduced = mounted && prefersReduced;

  /**
   * Phone or not. Same hydration rule as `reduced`: false on both first
   * renders, then measured. Tracked live because a desktop window dragged
   * narrow crosses the same boundary a phone is born on.
   */
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${COMPACT_MAX_WIDTH}px)`);
    const sync = () => setCompact(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const ribbonRef = useRef<SVGGElement | null>(null);
  const itemRefs = useRef<(SVGGElement | null)[]>([]);

  const [geom, setGeom] = useState<{ samples: Sample[]; length: number }>({
    samples: [],
    length: 0,
  });

  // The path is a fixed string in a fixed viewBox, so its length in USER units
  // never changes — not on resize, not on zoom. Measured once.
  useEffect(() => {
    if (pathRef.current) setGeom(sampleRibbon(pathRef.current));
  }, []);

  const frame = compact ? COMPACT_FRAME : DESKTOP_FRAME;

  const items = useMemo(
    () => ribbonItems(repeatsForLength(geom.length || ITEM_SPACING * 8)),
    [geom.length],
  );
  const spacing = useMemo(
    () => (reduced ? REDUCED_SPACING : spacingForLength(geom.length, items.length)),
    [geom.length, items.length, reduced],
  );

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  useEffect(() => {
    itemRefs.current.length = items.length;
  }, [items.length]);

  /** Writes every transform for one scroll position. No React involved. */
  const paint = useMemo(() => {
    return (progress: number) => {
      const { samples, length } = geom;
      if (ribbonRef.current) {
        const x =
          frame.travel.from + (frame.travel.to - frame.travel.from) * progress;
        ribbonRef.current.setAttribute("transform", `translate(${x} 0)`);
      }
      if (samples.length === 0 || length === 0) return;
      for (let i = 0; i < items.length; i++) {
        const g = itemRefs.current[i];
        if (!g) continue;
        const d = itemDistance(i, progress, length, spacing);
        const s = samples[Math.min(samples.length - 1, Math.floor(d / SAMPLE_STEP))];
        if (!s) continue;
        g.setAttribute(
          "transform",
          `translate(${s.x.toFixed(1)} ${s.y.toFixed(1)}) rotate(${tiltAngle(s.angle).toFixed(2)})`,
        );
        // Content leaves the band where the band turns end-on — see CONTENT_FADE.
        g.setAttribute("opacity", tiltOpacity(s.angle).toFixed(3));
      }
    };
  }, [frame, geom, items.length, reduced, spacing]);

  // Paint once on mount and after every measure, so the server render's
  // untransformed pile of items is corrected before the first frame is seen.
  /**
   * ⚠️ REDUCED MOTION PARKS AT PROGRESS 0, NOT MID-TRACK. Mid-track looks like
   * the natural "average" frame and is the wrong one: the label rides at the
   * head of the train, so at 0.5 the section shows three logos and never says
   * what they are. Scroll 0 is the only position guaranteed to hold both.
   */
  useEffect(() => {
    paint(reduced ? 0 : scrollYProgress.get());
  }, [paint, reduced, scrollYProgress]);

  useMotionValueEvent(scrollYProgress, "change", (p) => {
    if (!reduced) paint(p);
  });

  return (
    <section
      ref={trackRef}
      className="relative w-full"
      /* ⚠️ ONE BLUE, SHARED. The section above this one ends by flooding the
         viewport with the same International Klein Blue, so the two read as a
         single continuous ground and any drift between them shows up as a seam
         across the full width. The value lives in `app/globals.css` as
         `--landing-blue`; the literal is the fallback, not a second source of
         truth. It is a style and not a Tailwind arbitrary class so that the
         `var()` cannot be lost to a JIT scan of a class string. */
      style={{
        height: reduced ? "100svh" : "280svh",
        backgroundColor: "var(--landing-blue, #002FA7)",
      }}
    >
      <div className="sticky top-[var(--nav-height)] h-[calc(100svh-var(--nav-height))] w-full overflow-hidden">
        <svg
          className="absolute inset-0 h-full w-full"
          viewBox={`0 ${frame.viewBox.minY} ${frame.viewBox.width} ${frame.viewBox.height}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            {/* The feather. `stdDeviation` is in viewBox units, so it scales
                with the band and stays a fixed fraction of its thickness. */}
            <filter
              id="brand-ribbon-feather"
              x="-6%"
              y="-6%"
              width="112%"
              height="112%"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur stdDeviation="9" />
            </filter>
          </defs>

          <g ref={ribbonRef} style={{ willChange: "transform" }}>
            <g filter="url(#brand-ribbon-feather)">
              <path
                ref={pathRef}
                d={RIBBON_PATH_D}
                fill="none"
                stroke="#FFFFFF"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={frame.stroke}
              />
            </g>

            <g>
              {items.map((item, i) => (
                <g
                  key={item.key}
                  ref={(el) => {
                    itemRefs.current[i] = el;
                  }}
                  style={{ willChange: "transform" }}
                >
                  {item.kind === "label" ? (
                    <text
                      x="0"
                      y={frame.label * 0.36}
                      textAnchor="middle"
                      fill="#04123B"
                      fontSize={frame.label}
                      className="font-mono uppercase tracking-[0.12em]"
                    >
                      {t("brandRibbon.label")}
                    </text>
                  ) : (
                    <image
                      href={item.brand.src}
                      x={-frame.logo.width / 2}
                      y={-frame.logo.height / 2}
                      width={frame.logo.width}
                      height={frame.logo.height}
                      preserveAspectRatio="xMidYMid meet"
                    />
                  )}
                </g>
              ))}
            </g>
          </g>
        </svg>

        {/* The accessible copy of the band. The SVG is `aria-hidden` — a
            screen reader has no use for thirty repeating logos on a curve —
            so the names live here once, off screen but in the tree. */}
        <ul className="sr-only">
          <li>{t("brandRibbon.label")}</li>
          {BRANDS.map((b) => (
            <li key={b.label}>{b.label}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
