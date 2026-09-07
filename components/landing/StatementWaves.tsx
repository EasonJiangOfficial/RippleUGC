"use client";

/**
 * THE STATEMENT — the white section between the hero and the word stack.
 *
 * Owner, 2026-09-03: *"Put a new section in between the hero and the second
 * section. The background should be completely white. with textured waves in
 * the background, And large text on screen that looks like this kinda [the
 * newformcap.com statement] ... say 'you handle the filming, we handle the'
 * and then... instead of images I want you to generate with Higgs field ...
 * cool stickers ... If I hover over the sticker, it should kind of twist a
 * little bit. Also ... the word 'film' should be blue and should be in the
 * Sloop BD font ... and then the rest of the words are black."*
 *
 * The reference is four huge grotesk lines with small rounded photos inset
 * between the words. Here the photos are die-cut stickers (Higgsfield, see
 * `public/landing/stickers/`), one per line, and the accent word is the
 * script face in Klein blue. "the rest." completes the owner's sentence.
 *
 * ═══ THE EXIT (owner, same day) ═════════════════════════════════════════════
 * *"everything [fades] except for the phone sticker and then the phone
 * sticker is spinning around on screen ... turns into an actual phone. It
 * then goes to the position on the screen where the next section starts.
 * Also while this is happening there's a wave effect coming in from the right
 * of the screen that's creating the blue half screen basically of that
 * section."*
 *
 * So the section is a pinned scroll track, like every section after it. The
 * first `STATEMENT_SETTLE` of the track is the still statement; the rest is
 * the exit: the copy, the waves and three stickers fade, a blue wave enters
 * from the END edge and settles as exactly the word stack's blue panel, and
 * the last frame is white-start / blue-end with nothing on it — the word
 * stack's own first frame (its words are off the top at progress 0).
 *
 * ⚠️ THE PHONE STICKER IS NOT ANIMATED HERE. A separate, real-3D phone layer
 * (owned elsewhere) appears over the sticker on the exit's first frame and
 * flies to the word stack. This component only has to (a) keep the sticker's
 * box stable, (b) hide the sticker the moment the exit starts, and (c) publish
 * where things are: `data-phone-sticker` + `data-rotate` on the sticker, and
 * `data-statement-progress` (the exit's 0..1) on the section, written from the
 * motion value on every change — no React state, no re-render.
 *
 * ═══ THE WAVES ARE DRAWN, NOT A PICTURE ═════════════════════════════════════
 * newformcap's ground is a fine moiré of contour lines. That is one `<svg>`
 * of stacked, gently wobbling paths at ~7% ink — a deterministic function of
 * the row index, so the server and the client draw the same lines (no
 * `Math.random`, no hydration drift). Static: the text is the subject.
 *
 * ═══ THE TWIST IS `transform` ONLY ══════════════════════════════════════════
 * Hover, focus and tap all rotate a sticker a few degrees off its resting
 * tilt and scale it a touch, on a spring. Reduced motion gets the resting
 * frame and no spring.
 */

import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  WORD_STACK_SEAM,
  floodEase,
  floodEdgeLine,
  floodEdgePath,
} from "./word-stack-motion";

const INK = "var(--landing-ink)";
const BLUE = "var(--landing-blue)";
const PAPER = "#FFFFFF";

/** Scroll track: one settled viewport, then the exit. */
export const STATEMENT_TRACK_HEIGHT = "360svh";
/** Track progress at which the exit begins. Before it the statement is still. */
export const STATEMENT_SETTLE = 0.3;
/** Exit progress at which the sticker hides and the 3D phone takes over. */
export const STATEMENT_PHONE_HANDOFF = 0.02;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Track progress → exit progress (0 until `STATEMENT_SETTLE`, then 0..1). */
export function statementExit(trackProgress: number): number {
  return clamp01((trackProgress - STATEMENT_SETTLE) / (1 - STATEMENT_SETTLE));
}

/** One sticker: the file, its resting tilt, and the direction it twists. */
/** `overlapEm`: how far the sticker sits over its neighbouring letter — a
 *  third of a glyph reads as "on the word"; a whole glyph reads as a typo. */
type Sticker = { file: string; rest: number; twist: number; overlapEm: number; dropEm?: number; sizeEm?: number };

// Owner: *"The stickers look too 3D... The cash one is fine. The iPhone one
// is fine. The play button, actually, turn it into an Instagram sticker. Also
// for the Ripple coin sticker it should look like the Ripple coin for the
// credits pack."* — `instagram` and `coin` are flat SVG art (the coin is the
// `public/credits/pack-*.webp` coin, one disc, straight on); every sticker
// then gets the same baked die-cut white border and soft shadow.
const STICKERS: Record<"instagram" | "phone" | "coin" | "dollar", Sticker> = {
  // Sits low and barely over the ellipsis so all three dots stay visible.
  instagram: { file: "instagram.webp", rest: -6, twist: 7, overlapEm: 0.1, dropEm: 0.22 },
  // The owner's own iPhone Air back-view sticker (matte cleaned, our band
  // baked on). The artwork is already tilted ~-8°, so `rest` is 0 and
  // `data-rotate` reports the true angle to the 3D hand-off.
  phone: { file: "phone.webp", rest: 0, twist: -7, overlapEm: 0.1, sizeEm: 1.15 },
  coin: { file: "coin.webp", rest: -4, twist: 8, overlapEm: 0.14 },
  dollar: { file: "dollar.webp", rest: 6, twist: -6, overlapEm: 0.2 },
};

/* ─── The waves ─────────────────────────────────────────────────────────── */

const WAVE_ROWS = 120;
const WAVE_W = 1600;
const WAVE_H = 900;
const WAVE_SAMPLES = 48;

/**
 * One displacement field for every row, so the lines undulate TOGETHER —
 * newformcap's ground is contour lines of one surface, not rows of separate
 * squiggles. Two slow sines in x, each drifting with y, summed.
 */
function waveField(x: number, y: number): number {
  return (
    16 * Math.sin(x / 230 + y / 150) +
    9 * Math.sin(x / 95 - y / 260 + 1.3) +
    4 * Math.sin(x / 41 + y / 70)
  );
}

/** Row `i` of the field, as a smooth path. */
function wavePath(i: number): string {
  const y0 = (i + 0.5) * (WAVE_H / WAVE_ROWS);
  const dx = WAVE_W / WAVE_SAMPLES;
  const pts: string[] = [];
  for (let sIdx = 0; sIdx <= WAVE_SAMPLES; sIdx++) {
    const x = sIdx * dx;
    pts.push(`${x.toFixed(1)} ${(y0 + waveField(x, y0)).toFixed(1)}`);
  }
  return `M${pts.join(" L")}`;
}

const WAVE_PATHS = Array.from({ length: WAVE_ROWS }, (_, i) => wavePath(i));

function Waves() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox={`0 0 ${WAVE_W} ${WAVE_H}`}
      preserveAspectRatio="none"
    >
      <g fill="none" stroke={INK} strokeOpacity={0.09} strokeWidth={1}>
        {WAVE_PATHS.map((d, i) => (
          <path key={i} d={d} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    </svg>
  );
}

/* ─── The stickers ──────────────────────────────────────────────────────── */

function StickerImg({
  sticker,
  reduced,
  phone = false,
  hidden,
  live = false,
  overlap,
}: {
  sticker: Sticker;
  reduced: boolean;
  /** The one the 3D phone replaces: exposed, and hidden once the exit starts. */
  phone?: boolean;
  hidden?: boolean;
  /** The 3D phone has taken the slot: keep the box, hide the picture. */
  live?: boolean;
  /** Which neighbour the sticker overlaps: it sits ~40% over that word. */
  overlap: "start" | "end";
}) {
  const twisted = { rotate: sticker.rest + sticker.twist, scale: 1.06 };
  return (
    <motion.img
      src={`/landing/stickers/${sticker.file}`}
      alt=""
      draggable={false}
      tabIndex={hidden ? -1 : 0}
      data-phone-sticker={phone ? "" : undefined}
      data-phone-sticker-live={phone ? String(live) : undefined}
      data-rotate={phone ? sticker.rest : undefined}
      className="relative z-10 inline-block w-auto select-none align-middle outline-none [filter:drop-shadow(0_6px_10px_rgba(0,0,0,0.18))]"
      style={{
        height: `${sticker.sizeEm ?? 1.05}em`,
        rotate: sticker.rest,
        opacity: hidden ? 0 : 1,
        visibility: live ? "hidden" : undefined,
        [overlap === "start" ? "marginInlineStart" : "marginInlineEnd"]: `-${sticker.overlapEm}em`,
        verticalAlign: sticker.dropEm ? `-${sticker.dropEm}em` : undefined,
        willChange: reduced ? undefined : "transform",
      }}
      whileHover={reduced || hidden ? undefined : twisted}
      whileFocus={reduced || hidden ? undefined : twisted}
      whileTap={
        reduced || hidden
          ? undefined
          : { rotate: sticker.rest - sticker.twist, scale: 0.98 }
      }
      transition={{ type: "spring", stiffness: 300, damping: 14, mass: 0.6 }}
    />
  );
}

/* ─── The section ───────────────────────────────────────────────────────── */

/**
 * The 3D phone layer (owned elsewhere) draws the real phone in the sticker's
 * slot once its canvas is up, and announces it with
 * `document.documentElement.dataset.phone3d = "live"`. From then on the
 * photo sticker is the no-WebGL fallback only: it goes `visibility: hidden`
 * with its box kept, so the rect it anchors never moves.
 */
function usePhone3dLive(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setLive(root.dataset.phone3d === "live");
    read();
    const mo = new MutationObserver(read);
    mo.observe(root, { attributes: true, attributeFilter: ["data-phone3d"] });
    return () => mo.disconnect();
  }, []);
  return live;
}

export function StatementWaves() {
  const t = useEditorT("landing");
  const reduced = useReducedMotion() ?? false;
  const trackRef = useRef<HTMLElement | null>(null);
  const phone3dLive = usePhone3dLive();

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });
  const smooth = useSpring(scrollYProgress, {
    stiffness: 90,
    damping: 26,
    mass: 0.55,
    restDelta: 0.0005,
  });
  const exit = useTransform(reduced ? scrollYProgress : smooth, statementExit);

  // Published for the 3D phone layer, written straight to the DOM.
  useMotionValueEvent(exit, "change", (v) => {
    trackRef.current?.setAttribute("data-statement-progress", v.toFixed(4));
  });

  // The sticker hides on the hand-off frame; a boolean because `opacity` on
  // the sticker must be a hard 0/1, never a fade, or the 3D phone would sit
  // over a ghost of itself.
  //
  // ⚠️ IT HIDES FOR THE 3D PHONE, NOT FOR THE SCROLL POSITION — see
  // `hidden={phoneHidden && phone3dLive}` below. Measured 2026-09-04 on the
  // baseline, scrolling to the hand-off with the phone's assets clamped to
  // Fast 3G: `data-phone3d` unset, sticker opacity 0. Nothing at all in the
  // slot. The sticker now holds until the phone's first frame, which is the
  // same rule the no-WebGL visitor has always wanted.
  const [phoneHidden, setPhoneHidden] = useState(false);
  useMotionValueEvent(exit, "change", (v) =>
    setPhoneHidden(v > STATEMENT_PHONE_HANDOFF),
  );
  useEffect(() => setPhoneHidden(exit.get() > STATEMENT_PHONE_HANDOFF), [exit]);

  // Everything but the phone sticker fades out just after the hand-off.
  const copyOpacity = useTransform(exit, [STATEMENT_PHONE_HANDOFF, 0.3], [1, 0]);

  // The blue wave, from the end edge, on the word stack's own flood geometry.
  // The wave runs over the first 60% of the exit; the last 40% (~100svh of
  // track) is the plain tail the word stack overlaps onto — the frozen frame.
  const advance = useTransform(exit, (v) =>
    floodEase(clamp01((v - 0.1) / 0.5)),
  );
  const ink = useTransform(advance, [0, 0.01], [0, 1]);
  const bodyX = useTransform(
    advance,
    [0, 1],
    ["110%", `${(WORD_STACK_SEAM.x + WORD_STACK_SEAM.amplitude) * 100}%`],
  );
  const bodyY = useTransform(
    advance,
    [0, 1],
    ["110%", `${(WORD_STACK_SEAM.yMobile + WORD_STACK_SEAM.amplitude) * 100}%`],
  );
  // Owner: *"Keep the wave still there. Don't make it fade... the wave just
  // continues and then fills the whole screen with blue"*. The crest travels
  // along the edge as the water advances and SETTLES on the word stack's
  // seam — `WORD_STACK_SEAM.phase`, at `WORD_STACK_SEAM.x`, with its
  // amplitude — which is the exact shape the word stack draws as its blue
  // panel's left edge. Same helper, same numbers: the pin swap is invisible.
  const phase = useTransform(
    advance,
    (v) => WORD_STACK_SEAM.phase + (1 - v) * 0.85,
  );
  const edgeBody = useTransform(phase, (v) => floodEdgePath(v));
  const edgeLine = useTransform(phase, (v) => floodEdgeLine(v));
  const crest = (
    <>
      <motion.path
        d={edgeBody}
        fill={BLUE}
        opacity={0.22}
        style={{ filter: "blur(22px)", transform: "translateX(-1.6%)" }}
      />
      <motion.path d={edgeBody} fill={BLUE} />
      <motion.path
        d={edgeLine}
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </>
  );

  return (
    <section
      ref={trackRef}
      aria-labelledby="statement-heading"
      data-statement-progress="0"
      className="relative w-full"
      style={{ height: STATEMENT_TRACK_HEIGHT, background: PAPER, color: INK }}
    >
      <h2 id="statement-heading" className="sr-only">
        {t("statement.heading")}
      </h2>

      {/* The pinned frame. `overflow-hidden` on the FRAME, never the section:
          a scrollport on the section would swallow the sticky. */}
      <div
        className="sticky top-[var(--nav-height)] flex h-[calc(100vh-var(--nav-height))] supports-[height:1svh]:h-[calc(100svh-var(--nav-height))] w-full items-center justify-center overflow-hidden"
        style={{ background: PAPER }}
      >
        <motion.div
          className="absolute inset-0"
          style={{ opacity: copyOpacity, willChange: "opacity" }}
        >
          <Waves />
        </motion.div>

        {/* Owner: *"move the text to the center of the screen. Also you need
            to increase the width of the container"* — centred both ways, on
            the wide formula the feature cards used (1680 cap), so the lines
            run the width of the frame like the reference. */}
        <div
          className="relative w-full text-center"
          style={{ paddingInline: "max(var(--landing-gutter), calc((100vw - 1680px) / 2))" }}
        >
          {/* Four lines, lower case like the word stack: Inter 800, tight, with
              the accent word in the script face. Each sticker is inline in its
              line so it wraps with the words at every width. The copy fades as
              a layer; the phone sticker is OUTSIDE that fade so its box is
              stable for the 3D layer to match. */}
          <p
            aria-hidden="true"
            className="font-sans text-[clamp(2.6rem,9.4vw,12rem)] font-extrabold lowercase leading-[0.98] tracking-[-0.035em]"
          >
            {/* Owner: *"move the word 'we' onto the same line as 'filming'
                and then 'handle the' is on the same line"* — three explicit
                lines, never wrapping-dependent; one sticker on a letter per
                line, the cash sign moved off the "filming" line. */}
            <motion.span className="block" style={{ opacity: copyOpacity }}>
              {t("statement.l1")}
              <StickerImg sticker={STICKERS.coin} reduced={reduced} overlap="start" />
            </motion.span>
            <span className="block">
              <StickerImg
                sticker={STICKERS.phone}
                reduced={reduced}
                phone
                hidden={phoneHidden && phone3dLive}
                live={phone3dLive}
                overlap="end"
              />
              <motion.span style={{ opacity: copyOpacity }}>
                <span
                  className="font-script font-normal normal-case tracking-normal"
                  style={{ color: BLUE, fontSize: "1.08em", lineHeight: 1 }}
                >
                  {t("statement.accent")}
                </span>
                {t("statement.l2")}
              </motion.span>
            </span>
            <motion.span className="block" style={{ opacity: copyOpacity }}>
              <StickerImg sticker={STICKERS.dollar} reduced={reduced} overlap="end" />
              {t("statement.l3")}
              <StickerImg sticker={STICKERS.instagram} reduced={reduced} overlap="start" />
            </motion.span>
          </p>
        </div>

        {/* ── The blue wave. The SAME geometry as the word stack's flood at
            advance 0 (`WordStack.tsx`, "the seam is the flood's crest, held"):
            a full-frame layer translated to `(x + amplitude)`, the crest
            `2·amplitude` wide hanging off its leading edge, held at
            `WORD_STACK_SEAM.phase`. It enters from the end edge (from the
            bottom below `md`, where the word stack's blue is) and settles on
            that exact shape, so the pin swap is invisible. ── */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 hidden md:block"
          style={{ x: bodyX, opacity: ink, willChange: "transform" }}
        >
          <motion.svg
            className="absolute inset-y-0 h-full"
            style={{ right: "100%", width: `${WORD_STACK_SEAM.amplitude * 200}%` }}
            viewBox="0 0 120 1000"
            preserveAspectRatio="none"
          >
            {crest}
          </motion.svg>
          <div className="absolute inset-y-0 start-0 w-[200%]" style={{ background: BLUE }} />
        </motion.div>
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 md:hidden"
          style={{ y: bodyY, opacity: ink, willChange: "transform" }}
        >
          <motion.svg
            className="absolute inset-x-0 bottom-full w-full"
            style={{ height: `${WORD_STACK_SEAM.amplitude * 100}%` }}
            viewBox="0 0 1000 120"
            preserveAspectRatio="none"
          >
            <g transform="matrix(0 1 1 0 0 0)">{crest}</g>
          </motion.svg>
          <div className="absolute inset-x-0 top-0 h-[200%]" style={{ background: BLUE }} />
        </motion.div>
      </div>
    </section>
  );
}

export default StatementWaves;
