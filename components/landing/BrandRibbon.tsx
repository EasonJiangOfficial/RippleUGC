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
 * The label comes through `useEditorT("landing")` as `brandRibbon.label`
 * (all five catalogues), and feeds the atlas, the SVG fallback and the
 * screen-reader list from ONE value — so the three can never disagree.
 */

import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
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
import {
  RIBBON_DEPTH_PROP,
  RIBBON_WATER,
  RIBBON_WATER_REDUCED,
  ribbonDepthMix,
} from "./brand-ribbon-depth";

/** One sampled point on the fallback path: position plus the tangent. */
type Sample = { x: number; y: number; angle: number };

/** Sampling step for the fallback path, in path units. */
const SAMPLE_STEP = 3;

/** The label's catalogue key: the atlas and the two DOM copies all read it. */
const LABEL_KEY = "brandRibbon.label";

/**
 * How far this section is pulled up over the one above it.
 *
 * Exactly one pinned frame: the sticky child is `100svh - nav-height` tall, so
 * pulling the section up by that much makes it pin on the same pixel the frame
 * above unpins, leaving no unpinned stretch between them. Change the frame's
 * height and this must change with it.
 */
const SECTION_OVERLAP = "calc(var(--nav-height) - 100svh)";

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
  const t = useEditorT("landing");
  const label = t(LABEL_KEY);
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
  const frameRef = useRef<HTMLDivElement | null>(null);
  /**
   * ⚠️ TWO CANVASES, ONE HELIX. The band has to pass IN FRONT OF the phone on
   * its near pass and BEHIND it on the far one — that is what "the ribbon
   * swirls around it" means, and one canvas cannot do it because a DOM element
   * is either over a canvas or under it, never inside it.
   *
   * So the same geometry, the same atlas and the same config are drawn twice,
   * each pass discarding the half of the cylinder it does not own (`u_sideSel`
   * in `brand-ribbon-helix.ts`), into two stacked canvases with the phone
   * between them. There is no second helix: `createHelix` is called twice with
   * one extra argument, and both handles are driven by the same progress.
   *
   * ⚠️ The seam is at the SILHOUETTE, where the strip has rolled edge-on and
   * measures about a pixel. The shader lets the two halves overlap slightly
   * there rather than meet on an exact zero, so what lands on the seam is
   * white over white and not a hairline of Klein blue.
   */
  const backCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const helixRef = useRef<HelixHandle[]>([]);
  const [glReady, setGlReady] = useState(false);
  const [frontPinned, setFrontPinned] = useState(false);

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * ═══ THE HANDOFF: NOTHING MAY TRANSLATE BUT THE HELIX ═════════════════════
   * Owner: *"it looks like the big text dropping down is one section and the
   * ribbon is another section, maybe freeze the frame or something so it looks
   * like it's coming from the top"*.
   *
   * ⚠️ THE HELIX WAS NEVER THE PROBLEM — THE GAP BETWEEN THE TWO TRACKS WAS.
   * Measured on the real page: the word stack's section runs 900→6660 with a
   * sticky frame that UNPINS at scrollY 5760, and this section used to start at
   * 6660 and PIN at 6604. Between 5760 and 6604 — 844px, a whole viewport —
   * neither frame is pinned: the word stack's slides up and this block slides
   * in from below. Both are Klein blue, but the eye reads any full-bleed
   * translation as "a new section arriving", which is exactly the sentence the
   * owner used. Starting the helix earlier or later cannot fix a gap.
   *
   * So the section is pulled up by one frame height (`SECTION_OVERLAP`) and
   * PINS ON THE EXACT PIXEL the one above it unpins. There is no unpinned
   * stretch left to slide.
   *
   * ⛔ AND THE FRAME PAINTS NOTHING UNTIL IT IS PINNED. The overlap means this
   * section's box now covers the tail of the one above it, and this element
   * comes later in the DOM, so an opaque background here would slide UP over
   * the word stack and wipe it out from the bottom — trading one visible
   * translation for a worse one. Holding the frame at zero opacity until it
   * pins means the approach renders exactly what it rendered before, and the
   * blue appears only once it has stopped moving. That is the "freeze the
   * frame" the owner asked for.
   *
   * ⚠️ THE TEST IS THE ELEMENT'S OWN RECT, NOT `scrollYProgress`. The progress
   * value is clamped to 0 and does not leave it until the section's TOP meets
   * the viewport top — `nav-height` px AFTER the pin — so driving this from
   * progress leaves a 56px window with the frame still invisible and the page
   * already sliding. `top <= nav-height` is true on the exact pin frame.
   */
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;

    /**
     * The nav height is read once and the write is conditional: the first
     * version called `getComputedStyle(documentElement)` inside the scroll
     * handler and assigned `style.opacity` on every event, and both of those
     * force a style recalculation on the busiest event the page has.
     *
     * ⚠️ THIS IS HYGIENE, NOT A MEASURED FIX. The run that prompted it read
     * 30fps, and so did the SAME suite on the commit before this watcher
     * existed — the box was simply capped or loaded at the time. Do not cite it
     * as the cause of a frame-rate change; the handler is written this way
     * because a per-event forced layout is wrong on its own terms.
     */
    let nav = 56;
    let pinned: boolean | null = null;

    const readNav = () => {
      const v = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
      );
      if (Number.isFinite(v)) nav = v;
    };

    const sync = () => {
      const next = frame.getBoundingClientRect().top <= nav + 1;
      if (next === pinned) return;
      pinned = next;
      frame.style.opacity = next ? "1" : "0";
      setFrontPinned(next);
    };

    const onResize = () => {
      readNav();
      sync();
    };

    readNav();
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // ── The helix ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (reduced || !mounted) return;
    const back = backCanvasRef.current;
    const front = frontCanvasRef.current;
    if (!back || !front) return;
    let handles: HelixHandle[] = [];
    let cancelled = false;
    const cfg = compact ? COMPACT_HELIX : DESKTOP_HELIX;

    /* ═══ THE LABEL BAKES IN PP MONDWEST, AND IT HAS TO BE THERE FIRST ═════
     *
     * ⬅️ IT WAS NOT. This code already awaited `document.fonts.load()` and
     * still baked the serif fallback — a 4x crop of the shipped ribbon shows
     * "USED BY CREATORS AT:" in Editorial New, not in the pixel face. Two
     * reasons, and the fix needs both:
     *
     *   1. `--font-pixel` is a LIST — next/font emits something like
     *      `'__PPMondwest_a1b2', '__PPMondwest_Fallback_a1b2'`. Handing that
     *      whole list to `fonts.load()` is not reliable; the spec parses it as
     *      a font shorthand and a list can resolve against the fallback, so
     *      the promise settles happily without the real face ever arriving.
     *   2. `fonts.load()` RESOLVING is not `fonts.check()` being true. It
     *      resolves with the set of faces it matched, which may be empty.
     *
     * So: take the FIRST family only, quoted, poll `check()` for up to two
     * seconds, and then PROVE it with a pixel probe before trusting it.
     *
     * ⛔ CANVAS TEXT CANNOT FALL BACK ONCE DRAWN. This is the whole reason for
     * the ceremony: a DOM node re-renders when a webfont lands, and a baked
     * atlas does not. Whatever is on the canvas at bake time is on the ribbon
     * for the life of the page.
     *
     * ⚠️ AND IT BAKES ANYWAY IF THE FACE NEVER COMES. A ribbon with a fallback
     * label is worse than one with Mondwest and better than no ribbon at all,
     * so the timeout logs and continues rather than leaving the section empty.
     */
    const familyList =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--font-pixel")
        .trim() || "ui-monospace, monospace";
    /** The first family, unquoted then re-quoted — `check()` wants one name. */
    const firstFamily = familyList.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const probeSpec = `400 32px "${firstFamily}"`;

    /**
     * Is `probeSpec` actually painting Mondwest, or a fallback wearing its
     * name? Rasterise one glyph twice — once in the candidate, once in a
     * generic the candidate is definitely not — and compare the bitmaps.
     *
     * ⚠️ A WIDTH COMPARISON IS NOT ENOUGH. Two faces can agree on an advance
     * and disagree on every pixel inside it, which is exactly the case that
     * shipped: the fallback's metrics were close enough that nothing noticed.
     * Pixels are the only thing that answers "is this the face I asked for".
     */
    const facePaints = (): boolean => {
      try {
        const probe = document.createElement("canvas");
        probe.width = 64;
        probe.height = 48;
        const ctx = probe.getContext("2d", { willReadFrequently: true });
        if (!ctx) return false;
        const render = (font: string) => {
          ctx.clearRect(0, 0, 64, 48);
          ctx.font = font;
          ctx.textBaseline = "top";
          // "W" has a distinct skeleton in a pixel face and in every generic.
          ctx.fillText("W", 2, 2);
          return ctx.getImageData(0, 0, 64, 48).data;
        };
        const mine = render(probeSpec);
        const generic = render("400 32px monospace");
        const serif = render("400 32px serif");
        const differs = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
          let n = 0;
          for (let i = 3; i < a.length; i += 4) if (a[i] !== b[i]) n++;
          return n > 24; // more than antialiasing noise
        };
        // It must differ from BOTH generics; matching either means the
        // candidate never resolved and the UA substituted.
        return differs(mine, generic) && differs(mine, serif);
      } catch {
        return false;
      }
    };

    const fontsReady = (async () => {
      if (typeof document.fonts?.load !== "function") return;
      try {
        await document.fonts.load(probeSpec);
      } catch {
        /* `load()` throwing is not fatal — `check()` below is the real gate. */
      }
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if (document.fonts.check(probeSpec) && facePaints()) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      // eslint-disable-next-line no-console
      console.warn(
        `[BrandRibbon] ${firstFamily} did not arrive within 2s; the ribbon's ` +
          "label is baking in a fallback face. The atlas cannot re-render, so " +
          "this is permanent for this page load.",
      );
    })();

    Promise.all([loadBrandImages(), fontsReady]).then(([images]) => {
      if (cancelled) return;
      // One canvas per pass of the strip: the band carries several differently
      // ordered runs so that no two turns show the same marks in the same
      // place. See `brand-ribbon-sequence.ts`.
      const atlas = drawRunAtlas(images, BRANDS, label, cfg, `"${firstFamily}"`);
      if (!atlas || atlas.length === 0) return;
      const far = createHelix(back, atlas, cfg, KLEIN_RGB, -1);
      const near = createHelix(front, atlas, cfg, KLEIN_RGB, 1);
      // ⚠️ ALL OR NOTHING. Half a helix is worse than the SVG fallback, so if
      // either context is refused the whole canvas layer stays hidden and the
      // one that did come up is torn down again.
      if (!far || !near) {
        far?.destroy();
        near?.destroy();
        return;
      }
      handles = [far, near];
      helixRef.current = handles;
      for (const h of handles) h.setProgress(scrollYProgress.get());
      setGlReady(true);
    });

    const onResize = () => {
      for (const h of handles) h.resize();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      helixRef.current = [];
      for (const h of handles) h.destroy();
      setGlReady(false);
    };
  }, [compact, label, mounted, reduced, scrollYProgress]);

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
    for (const h of helixRef.current) h.setProgress(p);
    /* THE WATER GETS DARKER AS THE TRACK RUNS OUT. One custom property write
       on the frame; `color-mix` in the frame's own background does the rest,
       so there is no new element, no filter and no stacking context — all
       three of which would break the pin chain. Reduced motion never gets
       here: it has a still gradient instead. */
    frameRef.current?.style.setProperty(
      RIBBON_DEPTH_PROP,
      ribbonDepthMix(p).toFixed(4),
    );
    if (!reduced && !glReady) paint(p);
    // The fixed near-half canvas would otherwise outlive the pin by one nav
    // height and paint over the checkerboard's first frame.
    const front = frontCanvasRef.current;
    if (front) front.style.visibility = p >= 0.999 ? "hidden" : "visible";
  });

  return (
    <section
      ref={trackRef}
      data-brand-ribbon=""
      data-reduced-motion={reduced ? "" : undefined}
      className="relative w-full"
      /* ⚠️ THE SECTION ITSELF IS TRANSPARENT AND THE BLUE IS ON THE FRAME. The
         negative margin makes this box overlap the tail of the section above,
         and this element paints later, so a background here would cover that
         section as it scrolls past. See the pin watcher above. */
      style={{
        height: reduced ? "100svh" : "300svh",
        marginTop: reduced ? undefined : SECTION_OVERLAP,
      }}
    >
      <div
        ref={frameRef}
        className="sticky top-[var(--nav-height)] h-[calc(100vh-var(--nav-height))] supports-[height:1svh]:h-[calc(100svh-var(--nav-height))] w-full overflow-hidden"
        /* ⚠️ ONE BLUE, SHARED. The section above ends by flooding the viewport
           with the same International Klein Blue, so the two read as a single
           continuous ground and any drift between them is a seam across the
           full width. The value lives in `app/globals.css` as `--landing-blue`;
           the literal is the fallback, not a second source of truth. It is a
           style and not a Tailwind arbitrary class so the `var()` cannot be
           lost to a JIT scan of a class string.

           ⚠️ IT STARTS ON KLEIN AND ENDS ON `--landing-deep`. The mix weight
           is `--ribbon-depth`, written by the scroll handler above; at
           progress 0 the mix is 0% and this IS Klein, which is what the word
           stack's flood hands over, and at progress 1 it is exactly
           `--landing-deep`, which is what the checkerboard opens on. Reduced
           motion paints the whole descent as a still gradient on top.

           `opacity` starts at 0 and the pin watcher raises it. Reduced motion
           has no overlap and no approach, so it starts visible. */
        style={{
          backgroundColor: RIBBON_WATER,
          backgroundImage: reduced ? RIBBON_WATER_REDUCED : undefined,
          opacity: reduced ? 1 : 0,
        }}
      >
        {/* ⚠️ PAINT ORDER IS DOCUMENT ORDER HERE, ON PURPOSE. Nothing in this
            frame sets a `z-index` and nothing may: an `isolate` or a stacking
            context on the sticky child is one of the two ways this pin breaks
            (see `CheckerFlip.tsx`). So the sandwich is simply the DOM —
            fallback, far half of the band, the phone, near half of the band. */}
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
                      className="font-pixel uppercase tracking-[0.08em]"
                    >
                      {label}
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

        {/* ⚠️ KEYED ON `compact`. The helix effect re-runs when the breakpoint
            flips, and the re-run needs new canvas elements: without the key the
            second run got a dead context back and the band vanished (measured:
            20 getContext calls, 2 lost).

            ⚠️ AND THE KEY IS WHAT MAKES LOSING THE CONTEXT SAFE HERE. `destroy()`
            in brand-ribbon-helix.ts now gives the context back only when the
            canvas is no longer in the document — which is true on this keyed
            swap and on unmount, and false on every re-run that reuses these
            same elements (StrictMode, a Fast Refresh, a `reduced` or `label`
            change). Those used to end with a permanently dead canvas. */}
        <canvas
          key={`back-${compact ? "c" : "w"}`}
          ref={backCanvasRef}
          aria-hidden="true"
          className="absolute inset-0 h-full w-full transition-opacity duration-500"
          style={{ opacity: glReady ? 1 : 0, willChange: "opacity" }}
        />

        {/* THE PHONE, ON THE HELIX AXIS, IS NOT IN THIS TREE. It is the one
            real 3D phone (`Phone3D.tsx`, a fixed full-viewport canvas mounted
            once in `LandingClient`) and it sits between these two halves by
            z-order: the far half here, the phone's canvas above the page, and
            the near half below made `fixed` above the phone while the frame
            is pinned. */}

        {/* The near half, PORTALLED TO <body>. Owner: *"the ribbon should be
            spinning around it… like the phone is on top of the ribbon."* A
            fixed canvas inside this frame lost its z-order whenever an
            ancestor made a stacking context (an opacity transition, a
            transform) — then the phone's canvas (root, z-40) painted over it.
            On <body> it is in the root context for certain: far half (here)
            < phone (z-40) < near half (z-41). Same size and top as the frame;
            follows the frame's pin; off past the end of the track so it never
            covers the checkerboard's first frame. */}
        {mounted
          ? createPortal(
              <canvas
                key={`front-${compact ? "c" : "w"}`}
                ref={frontCanvasRef}
                aria-hidden="true"
                data-ribbon-front=""
                className="pointer-events-none fixed inset-x-0 top-[var(--nav-height)] z-[41] h-[calc(100vh-var(--nav-height))] supports-[height:1svh]:h-[calc(100svh-var(--nav-height))] w-full transition-opacity duration-500"
                style={{ opacity: glReady && frontPinned ? 1 : 0, willChange: "opacity" }}
              />,
              document.body,
            )
          : null}

        {/* The accessible copy of the band. Both the canvas and the SVG are
            `aria-hidden` — a screen reader has no use for a corkscrew of
            repeating logos — so the names live here once, off screen but in
            the tree. */}
        <ul className="sr-only">
          <li>{label}</li>
          {BRANDS.map((b) => (
            <li key={b.label}>{b.label}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
