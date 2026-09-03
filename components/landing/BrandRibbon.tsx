"use client";

/**
 * BRAND RIBBON — a white helix corkscrewing down a field of International
 * Klein Blue, carrying "used by creators at:" and the marks of the brands our
 * creators work with.
 *
 * ═══ WHAT THE REFERENCE ACTUALLY IS ════════════════════════════════════════
 * Owner, on the first attempt: *"the swirl on the 3rd page needs to look like
 * perplexity's right now it does not look good ... it needs to swirl from top
 * to bottom and basically have the same scroll animation ... the band is low
 * res and cut off ... like what is this"*.
 *
 * He was right, and the first version was wrong at the level of the MODEL, not
 * the tuning. It drew a flat 2D S-curve and blurred the whole shape to fake
 * softness, which is how a band ends up reading as a smudge with a logo lying
 * on top of it. Captured from perplexity.ai/products/computer at four scroll
 * positions, theirs is a 3D strip on a perspective camera: `unifies-helix-back`
 * and `unifies-helix-front`, two canvases, a band that enters from ABOVE,
 * corkscrews down through about two and a half turns, passes behind and in
 * front of itself, and is gone by the end of the track. The copy on it
 * foreshortens — large on the near pass, small and dim on the far one.
 *
 * ═══ SO OURS IS 3D TOO ═════════════════════════════════════════════════════
 * `brand-ribbon-helix.ts` holds the whole renderer: a triangle strip wrapped on
 * an invisible vertical cylinder, projected through a perspective camera, drawn
 * back-to-front from a statically sorted index buffer (scroll moves only the
 * vertical offset, so depth order never changes). One draw call, rendered at
 * `devicePixelRatio`, edges feathered by a `smoothstep` across the band and by
 * nothing else. The logos are baked into the band's own texture, so they are
 * ON the surface and turn with it.
 *
 * ⚠️ THE SVG IS STILL HERE AND IS NOT DEAD CODE. It is the fallback for no
 * WebGL2 and for reduced motion, and it is what the server renders. The canvas
 * fades in over it once the atlas is baked — the same trade `HeroRivers` makes
 * with `WaterRiverCanvas`.
 *
 * ═══ i18n ══════════════════════════════════════════════════════════════════
 * ⛔ THE LABEL IS HARD-CODED AND THAT IS TEMPORARY. `components/landing` is on
 * the surface guarded by `__tests__/design/editor-surface-is-translated.test.ts`,
 * so this string must come through `useEditorT("landing")` — but the catalogues
 * (`lib/i18n/{en,hi,id,tl,ur}/landing/page.ts`) are owned by another change
 * this round and `MessageKey<"landing">` is a typed union, so a key that is not
 * in them yet is a compile error rather than a fallback. The key to add is
 * `brandRibbon.label` → "used by creators at:", after which the annotations
 * below come off and both sites read `{t("brandRibbon.label")}`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
} from "framer-motion";

import {
  BRANDS,
  COMPACT_MAX_WIDTH,
  COMPACT_FRAME,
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
import {
  COMPACT_HELIX,
  DESKTOP_HELIX,
  createHelix,
  drawRunAtlas,
  type HelixHandle,
} from "./brand-ribbon-helix";

/** One sampled point on the fallback path: position plus the tangent. */
type Sample = { x: number; y: number; angle: number };

/** Sampling step for the fallback path, in path units. */
const SAMPLE_STEP = 3;

/** The label, in one place, for the atlas and the two DOM copies. */
const LABEL = "used by creators at:";

/** Klein blue as the shader sees it, for the far pass to sink toward. */
const KLEIN_RGB = [0x00 / 255, 0x2f / 255, 0xa7 / 255] as const;

function sampleRibbon(path: SVGPathElement): {
  samples: Sample[];
  length: number;
} {
  // jsdom implements neither of these; every caller must survive their absence.
  /**
   * ⚠️ BOTH GEOMETRY METHODS, NOT JUST THE FIRST ONE. jsdom implements
   * `getTotalLength` and does NOT implement `getPointAtLength`, so a guard on
   * `getTotalLength` alone passes and the very next line throws
   * "path.getPointAtLength is not a function".
   *
   * ⬅️ THIS FIX HAS BEEN APPLIED TWICE. It went in when this section was first
   * mounted into `app/LandingClient.tsx`, and a later merge of this file's own
   * branch took it back out — at which point every case in
   * `app/__tests__/landing-plan-cards-gated-by-typeform.test.tsx` started
   * dying again on a TypeError before reaching a single expectation. It is not
   * optional and it is not this file's own suite that needs it: the landing
   * page renders this component, so the landing page's suites do too.
   *
   * The empty-sample fallback below is the correct answer in that environment:
   * with no layout engine there is no curve to walk, and the band renders as
   * nothing rather than taking the whole page down with it.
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
    const q = path.getPointAtLength(Math.min(length, d + SAMPLE_STEP));
    samples[i] = {
      x: p.x,
      y: p.y,
      angle: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI,
    };
  }
  return { samples, length };
}

/** Loads every brand mark. Resolves with nulls for any that failed. */
function loadBrandImages(): Promise<(HTMLImageElement | null)[]> {
  return Promise.all(
    BRANDS.map(
      (b) =>
        new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.decoding = "async";
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = b.src;
        }),
    ),
  );
}

export default function BrandRibbon() {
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

  /** Phone or not. Same hydration rule; tracked live for a dragged window. */
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${COMPACT_MAX_WIDTH}px)`);
    const sync = () => setCompact(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const helixRef = useRef<HelixHandle | null>(null);
  const [glReady, setGlReady] = useState(false);

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  // ── The helix ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (reduced || !mounted) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let handle: HelixHandle | null = null;
    let cancelled = false;
    const cfg = compact ? COMPACT_HELIX : DESKTOP_HELIX;

    loadBrandImages().then((images) => {
      if (cancelled) return;
      const atlas = drawRunAtlas(images, BRANDS, LABEL, cfg);
      if (!atlas) return;
      handle = createHelix(canvas, atlas, cfg, KLEIN_RGB);
      if (!handle) return;
      helixRef.current = handle;
      handle.setProgress(scrollYProgress.get());
      setGlReady(true);
    });

    const onResize = () => handle?.resize();
    window.addEventListener("resize", onResize);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      helixRef.current = null;
      handle?.destroy();
      setGlReady(false);
    };
  }, [compact, mounted, reduced, scrollYProgress]);

  // ── The SVG fallback ─────────────────────────────────────────────────────
  const pathRef = useRef<SVGPathElement | null>(null);
  const ribbonRef = useRef<SVGGElement | null>(null);
  const itemRefs = useRef<(SVGGElement | null)[]>([]);
  const [geom, setGeom] = useState<{ samples: Sample[]; length: number }>({
    samples: [],
    length: 0,
  });

  useEffect(() => {
    if (pathRef.current) setGeom(sampleRibbon(pathRef.current));
  }, []);

  const frame = compact ? COMPACT_FRAME : DESKTOP_FRAME;

  const items = useMemo(
    () => ribbonItems(repeatsForLength(geom.length || ITEM_SPACING * 8)),
    [geom.length],
  );
  const spacing = useMemo(
    () =>
      reduced ? REDUCED_SPACING : spacingForLength(geom.length, items.length),
    [geom.length, items.length, reduced],
  );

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
        const s =
          samples[Math.min(samples.length - 1, Math.floor(d / SAMPLE_STEP))];
        if (!s) continue;
        g.setAttribute(
          "transform",
          `translate(${s.x.toFixed(1)} ${s.y.toFixed(1)}) rotate(${tiltAngle(s.angle).toFixed(2)})`,
        );
        g.setAttribute("opacity", tiltOpacity(s.angle).toFixed(3));
      }
    };
  }, [frame, geom, items.length, reduced, spacing]);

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
    helixRef.current?.setProgress(p);
    if (!reduced && !glReady) paint(p);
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
        height: reduced ? "100svh" : "300svh",
        backgroundColor: "var(--landing-blue, #002FA7)",
      }}
    >
      <div className="sticky top-[var(--nav-height)] h-[calc(100svh-var(--nav-height))] w-full overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 h-full w-full transition-opacity duration-500"
          style={{ opacity: glReady ? 1 : 0, willChange: "opacity" }}
        />

        <svg
          className="absolute inset-0 h-full w-full transition-opacity duration-500"
          viewBox={`0 ${frame.viewBox.minY} ${frame.viewBox.width} ${frame.viewBox.height}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
          focusable="false"
          style={{ opacity: glReady ? 0 : 1 }}
        >
          <defs>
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
                      used by creators at:{/* i18n-exempt: pending catalogue key brandRibbon.label */}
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

        {/* The accessible copy of the band. Both the canvas and the SVG are
            `aria-hidden` — a screen reader has no use for a corkscrew of
            repeating logos — so the names live here once, off screen but in
            the tree. */}
        <ul className="sr-only">
          {/* i18n-exempt: pending catalogue key brandRibbon.label. */}
          <li>used by creators at:</li>
          {BRANDS.map((b) => (
            <li key={b.label}>{b.label}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
