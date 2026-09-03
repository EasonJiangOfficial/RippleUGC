"use client";

/**
 * The four scenes that fill the LEFT HALF of the word-stack section.
 *
 * Owner, 2026-09-03: *"Have the words on the right side of the screen and then
 * on the left should be like a Cool animated graphic of the thing. For example
 * editing could Be like an editing software timeline open and then as you
 * scroll it changes to warm up, which is like scrolling. It could be like a
 * phone, an iPhone, and then it's like scrolling on the actual TikTok or
 * Instagram feed or something. And then as you scroll it turns into posting,
 * right, where maybe you can make a graphic of a video and then it is being
 * routed to Instagram, Tik Tok, YouTube, and Facebook."*
 *
 * …and then, after seeing the first build (*"I like the second section"*),
 * three corrections that this file is the answer to:
 *
 *   · *"change this to be on a phone"* — the EDITING scene was a desktop
 *     editor window with a 16:7 preview. It is a phone editing app now
 *     (CapCut-shaped): the same device frame the warm-up scene uses, a
 *     vertical 9:16 preview, and the tracks underneath it. The two scenes
 *     sharing a frame is the point: `editing` becomes `warmup` by the SCREEN
 *     changing inside a device that stays put, which is a far better
 *     transition than one object being swapped for another.
 *   · *"the scroll effect scrolls through the thumbnails too fast"* — the
 *     warm-up feed travelled seven cards across its window, continuously. It
 *     travels two now, in flicks with a rest between. See `FEED_FLICK`.
 *   · *"these effects just need to be scaled up this doesnt take up enough
 *     space"* — no scene carries a `max-width` any anymore. Every one is sized
 *     from the HEIGHT of the half-viewport box it is handed, and fills it.
 *
 * ⛔ EVERY SCENE IS CODE. No video, no Lottie, no generated art, no image
 * except the real scraped thumbnails already in `public/landing/inspiration/`
 * — the same 90 files the hero deals from, so the section costs the page no
 * new bytes and shows real creators rather than stock.
 *
 * ⛔ EVERY MOVING PART IS A TRANSFORM OR AN OPACITY. Each scene takes ONE
 * `MotionValue<number>` running 0..1 across its own slice of the scroll track
 * (see `word-stack-motion.ts`) and derives everything from it. Nothing here
 * animates a width, a height, an inset or a colour, and nothing runs on a
 * timer: the visitor's scroll is the clock, so a scene that is off screen
 * costs nothing and a scene that is on screen never fights the compositor.
 *
 * ═══ ⛔ EVERY SCENE SIZES TO ITS BOX, AND NONE OF THEM SIZES ITS BOX ════════
 * `WordStack` gives the scene half a DEFINITE height at every breakpoint. Each
 * scene is `h-full`/`max-h-full` and, where its natural shape is taller than
 * it is wide — both phones, the routing diagram, the moodboard — it is driven
 * by HEIGHT (`h-full w-auto` plus an `aspectRatio`) rather than by width.
 *
 * ⚠️ THIS IS A FIX, NOT A PRECAUTION. The first draft sized the moodboard by
 * WIDTH, so on a 375x812 phone its three rows of 9:14 tiles rendered about
 * 780px tall inside a 292px box and the word stack printed straight over the
 * top of it — caught in the 375 capture, and by no test. A scene that can
 * choose its own height can always push the words off the screen.
 *
 * ═══ THREE REPO-WIDE RULES THIS FILE BROKE ONCE, AND NOW OBEYS ═════════════
 *
 * 1. ⛔ NO TEXT. `__tests__/design/editor-surface-is-translated.test.ts`
 *    covers `components/landing`, and rightly: this page renders in five
 *    languages. The scenes are built from SHAPES, brand marks and the
 *    visitor's own scroll. Every one is `aria-hidden`, because they
 *    illustrate the four words beside them rather than saying anything of
 *    their own — an `aria-label` reading "Instagram, TikTok, YouTube,
 *    Facebook" was in the first draft, and it was both a hard-coded English
 *    string on a translated surface AND four brand names read aloud for no
 *    reason.
 *
 * 2. ⛔ NO RAW TAILWIND PALETTE CLASSES. `bg-white`, `text-white/95` and
 *    `fill-white` are all banned by `__tests__/design/no-hardcoded-palette.test.ts`
 *    — its `WHITE_BLACK` alternation exists because a whole family of
 *    invisible `bg-white/5` contrast bugs shipped once. The colours below are
 *    named constants applied through `style`, the way `HeroRivers` works.
 *
 * 3. ⛔ NO UNANNOTATED PHYSICAL UTILITIES.
 *    `__tests__/design/editor-logical-utilities.test.ts` requires `start-`/
 *    `end-` so the surface flips for Urdu, or an `rtl-physical-ok:` marker
 *    ON THE LINE saying why a side is fixed. Three sites here are genuinely
 *    physical and each carries its reason: horizontal centring, and the
 *    timeline's left-to-right TIME axis, which is not a reading direction and
 *    does not mirror.
 */

import { motion, useTransform, type MotionValue } from "framer-motion";
import { Heart, MessageCircle, Send, Scissors } from "lucide-react";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { RIVER_DIR, RIVER_FILES } from "./hero-rivers-data";

/** Ripple blue, and the ink it alternates with. Both clear 4.5:1 on white. */
export const WORD_STACK_BLUE = "#2563eb";
export const WORD_STACK_INK = "#0B1220";
/**
 * The pale side the word blocks are extruded in. ONE light source for the
 * whole section: every block is lit from the top left and throws the same
 * side, whatever colour its face is.
 */
export const WORD_STACK_EXTRUDE = "#C3CFE0";

const WHITE = "#FFFFFF";
/** Titanium, for the phone's outer band: a light edge, lit from the top. */
const BAND = "#C9CCD1";
const BAND_LIGHT = "#EEF0F3";
const BAND_DARK = "#8D9299";
/** A pale, honest chrome for the fake product surfaces. */
const CHROME = "#F1F5F9";
const HAIRLINE = "#DBE3EC";

/**
 * A stable slice of the thumbnail set per scene, so no still is shown twice
 * across the four and the hero's own deal is not disturbed. Offsets are
 * hand-picked, not random: a random pick would make every screenshot of this
 * section different and the visual regression meaningless.
 */
const thumbs = (from: number, count: number) =>
  RIVER_FILES.slice(from, from + count).map((f) => `${RIVER_DIR}/${f}`);

/**
 * Every scene sits in the same centred well.
 *
 * ⚠️ THE `h-[82%]` IS THE "MAKE IT SMALLER" FIX, AND IT IS NOT ARBITRARY.
 * Owner, on the round where the phone ran the full height of the white panel:
 * *"for the thing on the left side for second section make it smaller, for
 * some reason the unequal margin looks ass"*.
 *
 * What he was seeing is geometry, not a padding bug: the panel is roughly
 * 720x844 and the phone is 9:19.5, so a phone filling the panel's HEIGHT is
 * only 390 wide and leaves 165px down each side against 40px top and bottom.
 * Truly equal margins are unreachable for a portrait object in a landscape
 * box — the phone would have to shrink to about 106px wide — so the fix is to
 * close the gap rather than chase it: at 82% the vertical margin roughly
 * doubles and the two read as one inset. The panel's own padding is uniform
 * (`p-5 md:p-10` on `SceneLayer`); this is the size cap on top of it.
 */
function SceneWell({ children }: { children: React.ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="flex h-full w-full items-center justify-center"
    >
      <div className="flex h-[82%] max-h-full w-full items-center justify-center">
        {children}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   The device frame, shared by the two phone scenes
   ═══════════════════════════════════════════════════════════════════════════ */

function PhoneFrame({ children }: { children: React.ReactNode }) {
  /**
   * ═══ AN iPHONE 15, NOT "A DARK ROUNDED RECTANGLE" ═══════════════════════
   * Owner, 2026-09-03, with the reference in hand: *"for the phone make the
   * pill more thicker vertically and less wide — the phone should look like
   * this"*. What he was looking at was a wide flat black bar on a plain dark
   * slab. The device now has the four things that actually make one read as
   * an iPhone rather than as a rectangle:
   *
   *   1. a LIGHT METALLIC OUTER BAND with a highlight along its top, so the
   *      device has an edge that catches light instead of dissolving into a
   *      dark page;
   *   2. a THIN DARK INNER BEZEL inside that band — the two together are what
   *      the eye reads as "thin bezels", which one flat border cannot say;
   *   3. a DYNAMIC ISLAND at the real proportions: about a third of the screen
   *      wide and about a third as tall as it is wide (roughly 120x36 on a
   *      375-wide screen), fully rounded, with the camera as a slightly
   *      lighter dot at its trailing end;
   *   4. SIDE BUTTONS — action and two volume nubs on one edge, power on the
   *      other.
   *
   * ⚠️ EVERY DIMENSION HERE IS A PERCENTAGE, NOT A PIXEL, AND THAT IS THE
   * WHOLE REASON THIS RENDERS AT BOTH SIZES. The frame is height-driven, so
   * its width is whatever the scene box leaves: about 390px on a 1440 desktop
   * and about 135px on a 375 phone. A `14px` island offset is right at one of
   * those and absurd at the other.
   *
   * ⚠️ THE THREE RADII ARE `x% / y%` PAIRS FOR THE SAME REASON. A percentage
   * radius resolves against each axis separately, so a single `12%` on a 9:19.5
   * box gives a corner nearly twice as tall as it is wide. Each pair below is
   * that layer's own aspect ratio worked out so the corner comes out CIRCULAR
   * — and it stays circular at every width, which a `rem` cannot do.
   *
   * ⚠️ THE THREE RADIUS ESCAPES IN THIS FILE ARE THESE, AND THEY ARE
   * DELIBERATE. `__tests__/radius-vocabulary-guard.test.ts` allows this file
   * exactly these literals, keyed by value. The vocabulary's largest role
   * radius is `--radius-card` (0.75rem = 12px), which on a 390px-wide frame
   * reads as a cheap tablet and kills the one thing these scenes have to be
   * recognisable as.
   *
   * ⛔ ONE COMPONENT, BOTH PHONE SCENES. `editing` becomes `warmup` by the
   * SCREEN changing inside a device that stays put, which is a far better
   * transition than one object being swapped for another — and it is only
   * true while there is exactly one frame.
   */
  return (
    <div
      className="relative h-full max-h-full w-auto max-w-full shadow-2xl"
      style={{
        aspectRatio: "9 / 19.5",
        // The titanium band, with a highlight along the top edge.
        background: `linear-gradient(160deg, ${BAND_LIGHT} 0%, ${BAND} 14%, ${BAND} 86%, ${BAND_DARK} 100%)`,
        borderRadius: "12.5% / 5.77%",
        padding: "1.1%",
      }}
    >
      {/* ⬅️ THE CSS SIDE BUTTONS ARE GONE (2026-09-03). Owner: *"the phone
          graphic looks better but I can tell the buttons are fake make it
          actually photo realistic looking"*. Four flat grey rounded rectangles
          floating beside the band were exactly the tell, and a better-drawn
          rectangle is still a rectangle. A bezel with no buttons reads as a
          clean device; a bezel with fake ones reads as a drawing of a device.
          The photoreal frame that replaces this whole component is its own
          piece of work. */}

      {/* The dark inner bezel. */}
      <div
        className="relative h-full w-full"
        style={{
          background: "#05070B",
          borderRadius: "11.66% / 5.31%",
          padding: "2.2%",
        }}
      >
        {/* The screen. */}
        <div
          className="relative h-full w-full overflow-hidden"
          style={{ background: "#000", borderRadius: "9.9% / 4.4%" }}
        >
          {children}

          {/* ── The Dynamic Island, over the content ──
              Owner: *"make the pill more thicker vertically and less wide"*.
              A third of the screen wide; a third of THAT tall. It is rendered
              last so the feed and the editor preview run behind it, which is
              what a real screen does.
          */}
          <span
            className="absolute left-1/2 top-[1.7%] flex h-[4.9%] w-[33%] -translate-x-1/2 items-center justify-end rounded-pill pe-[8%]" /* rtl-physical-ok: left-1/2 + -translate-x-1/2 is horizontal centring, direction-independent */
            style={{ background: "#000" }}
          >
            {/* The camera, at the island's trailing end. */}
            <span
              className="block h-[52%] rounded-pill"
              style={{ aspectRatio: "1 / 1", background: "#131A26" }}
            />
          </span>

          {/* The home indicator. */}
          <span
            className="absolute bottom-[0.9%] left-1/2 h-[0.4%] w-1/3 -translate-x-1/2 rounded-pill" /* rtl-physical-ok: horizontal centring, direction-independent */
            style={{ background: "rgba(255,255,255,0.7)" }}
          />
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. EDITING — a phone editing app, mid-cut
   ═══════════════════════════════════════════════════════════════════════════
   Owner: *"an editing software timeline open"*, then *"change this to be on a
   phone"*. So: a CapCut-shaped screen. The vertical clip fills the top; the
   tracks, the playhead and the cut sit underneath it, where a phone editor
   puts them. The trim is the only part that makes this read as EDITING rather
   than as a picture of an editor, so it is what scroll drives hardest. */

/** Clip lanes. `x`/`w` are percentages of the track width. */
const LANES: ReadonlyArray<
  ReadonlyArray<{ x: number; w: number; tone: "blue" | "grey" }>
> = [
  [
    { x: 0, w: 30, tone: "grey" },
    { x: 32, w: 38, tone: "blue" },
    { x: 72, w: 28, tone: "grey" },
  ],
  [
    { x: 8, w: 26, tone: "grey" },
    { x: 38, w: 42, tone: "grey" },
    { x: 84, w: 16, tone: "blue" },
  ],
];

export function EditingScene({ progress }: { progress: MotionValue<number> }) {
  // The playhead crosses the timeline once, left to right, over the scene.
  const playheadX = useTransform(progress, [0.06, 0.94], ["1%", "99%"]);
  /**
   * THE TRIM. The blue clip on lane 1 is cut from its right edge as the
   * visitor scrolls: `scaleX` with a left origin, so it is a compositor
   * transform and not a width animation on every frame.
   */
  const trimScale = useTransform(progress, [0.3, 0.64], [1, 0.5]);
  const trimHandle = useTransform(
    progress,
    [0.24, 0.34, 0.68, 0.78],
    [0, 1, 1, 0],
  );
  // The handle rides the cut edge: 32% is the clip's left, 38% its full width.
  const trimHandleLeft = useTransform(
    trimScale,
    (s) => `calc(${32 + 38 * s}% - 0.6em)`,
  );
  // The preview reframes as the cut lands: an edit changes what you see.
  const previewScale = useTransform(progress, [0.3, 0.64], [1, 1.14]);
  const phoneY = useTransform(progress, [0, 0.18], [16, 0]);

  return (
    <SceneWell>
      <motion.div
        className="h-full max-h-full"
        style={{ y: phoneY, willChange: "transform" }}
      >
        <PhoneFrame>
          <div className="flex h-full w-full flex-col text-[0.85vh]">
            {/* ── The preview ── */}
            <div className="relative w-full flex-1 overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <motion.img
                src={thumbs(12, 1)[0]}
                alt=""
                width={360}
                height={640}
                loading="eager"
                decoding="async"
                className="h-full w-full object-cover"
                style={{ scale: previewScale, willChange: "transform" }}
              />
              {/* A crop frame, so the screen reads as a canvas, not a player. */}
              <span
                className="absolute inset-[7%] border-2 border-dashed"
                style={{ borderColor: "rgba(255,255,255,0.45)" }}
              />
            </div>

            {/* ── The tool rail ── */}
            <div
              className="flex items-center justify-between px-[7%] py-[3%]"
              style={{ background: "#11161F" }}
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <span
                  key={i}
                  className="block h-[1.6em] w-[1.6em] rounded-badge"
                  style={{
                    background:
                      i === 1 ? WORD_STACK_BLUE : "rgba(255,255,255,0.26)",
                  }}
                />
              ))}
            </div>

            {/* ── The timeline ── */}
            <div
              className="relative px-[5%] pb-[8%] pt-[4%]"
              style={{ background: "#0A0E15" }}
            >
              <div className="mb-[3%] flex items-end justify-between">
                {Array.from({ length: 18 }, (_, i) => (
                  <span
                    key={i}
                    className="block w-px"
                    style={{
                      height: i % 3 === 0 ? "1.4em" : "0.8em",
                      background: "rgba(255,255,255,0.3)",
                    }}
                  />
                ))}
              </div>

              <div className="flex flex-col gap-[3%]">
                {LANES.map((lane, laneIndex) => (
                  <div
                    key={laneIndex}
                    className="relative h-[3.6em] rounded-control"
                    style={{ background: "rgba(255,255,255,0.07)" }}
                  >
                    {lane.map((clip, clipIndex) => {
                      const isTrimmed = laneIndex === 0 && clipIndex === 1;
                      return (
                        <motion.span
                          key={clipIndex}
                          className="absolute inset-y-[8%] rounded-badge"
                          style={{
                            // rtl-physical-ok: a timeline's TIME axis runs
                            // left to right and is not a reading direction.
                            left: `${clip.x}%`,
                            width: `${clip.w}%`,
                            transformOrigin: "left center",
                            scaleX: isTrimmed ? trimScale : 1,
                            willChange: isTrimmed ? "transform" : undefined,
                            background:
                              clip.tone === "blue"
                                ? WORD_STACK_BLUE
                                : "#3D4A5C",
                          }}
                        />
                      );
                    })}
                  </div>
                ))}

                {/* The audio lane: a fixed pseudo-waveform, so it never
                    re-lays-out and every screenshot is identical. */}
                <div className="relative flex h-[2.6em] items-center justify-between overflow-hidden rounded-control px-[2%]">
                  {Array.from({ length: 40 }, (_, i) => (
                    <span
                      key={i}
                      // ⬅️ `flex-1` AND `rounded-pill` TOGETHER made these
                      // render as fat ovals rather than a waveform — caught in
                      // the 1440 capture. A waveform bar is a hairline.
                      className="block w-[2px] shrink-0 rounded-none"
                      style={{
                        height: `${20 + 64 * Math.abs(Math.sin(i * 1.37) * Math.cos(i * 0.41))}%`,
                        background: "rgba(96,165,250,0.8)",
                      }}
                    />
                  ))}
                </div>
              </div>

              {/* The trim handle, on the cut edge of the blue clip.
                  rtl-physical-ok: rides the timeline's fixed time axis. */}
              <motion.span
                className="pointer-events-none absolute flex h-[3.6em] items-center justify-center rounded-badge"
                style={{
                  top: "17%",
                  left: trimHandleLeft,
                  width: "1.2em",
                  opacity: trimHandle,
                  background: WORD_STACK_BLUE,
                  willChange: "transform, opacity",
                }}
              >
                <Scissors
                  className="h-[1.4em] w-[1.4em]"
                  style={{ color: WHITE }}
                />
              </motion.span>

              {/* The playhead, over everything.
                  rtl-physical-ok: same fixed time axis. */}
              <motion.span
                className="pointer-events-none absolute inset-y-[7%] w-px"
                style={{
                  left: playheadX,
                  background: WHITE,
                  willChange: "transform",
                }}
              >
                {/* rtl-physical-ok: centres the knob on its own hairline. */}
                <span
                  className="absolute -top-[0.4em] block h-[1.2em] w-[1.2em] rounded-pill"
                  style={{ left: "-0.55em", background: WHITE }}
                />
              </motion.span>
            </div>
          </div>
        </PhoneFrame>
      </motion.div>
    </SceneWell>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. WARMUP — the same phone, now scrolling a feed
   ═══════════════════════════════════════════════════════════════════════════
   Owner: *"which is like scrolling. It could be like a phone, an iPhone, and
   then it's like scrolling on the actual TikTok or Instagram feed"*. That is
   literally what warming an account up IS — a real device, watching real
   posts — so the honest graphic is the honest mechanic: the feed's scroll is
   the visitor's own scroll. */

const FEED = thumbs(30, 3);

/**
 * ⬅️ THE FEED MOVES IN FLICKS, WITH A REST BETWEEN THEM. Owner, on the first
 * build: *"the scroll effect scrolls through the thumbnails too fast"*.
 *
 * Two things were wrong and only one of them was speed. The feed ran SEVEN
 * cards across the word's window as one continuous ramp, so it was both a
 * blur and — worse — nothing like scrolling: a thumb does not pan a feed at a
 * constant rate, it flicks and then dwells while you watch what landed.
 *
 * Three cards now, and the ramp is a staircase: dwell, flick, dwell, flick,
 * dwell. Each card holds for about a third of the window and each flick takes
 * about an eighth, which lands near the one-card-per-40% the brief asked for
 * while reading like a hand rather than a conveyor.
 *
 * ⚠️ THE STOPS ARE FRACTIONS OF THE STRIP, NOT OF A CARD, and that distinction
 * blanked this scene once. A percentage translate is of the ELEMENT BEING
 * MOVED: the strip is three cards tall, so one card is `33.334%` of it. The
 * first draft moved `-(n - 1) * 100%` "of one card", which was -600% of seven
 * cards — about forty screens — and the 1440 capture showed the phone as a
 * plain black rectangle. No test could have caught it: jsdom has no layout.
 */
const FEED_FLICK = {
  input: [0.0, 0.3, 0.42, 0.68, 0.8, 1.0],
  output: ["0%", "0%", "-33.334%", "-33.334%", "-66.667%", "-66.667%"],
} as const;

export function WarmupScene({ progress }: { progress: MotionValue<number> }) {
  const feedY = useTransform(
    progress,
    [...FEED_FLICK.input],
    [...FEED_FLICK.output],
  );
  const phoneY = useTransform(progress, [0, 0.18], [18, 0]);

  return (
    <SceneWell>
      <motion.div
        className="h-full max-h-full"
        style={{ y: phoneY, willChange: "transform" }}
      >
        <PhoneFrame>
          <motion.div
            className="absolute inset-x-0 top-0 text-[0.85vh]"
            style={{ y: feedY, willChange: "transform" }}
          >
            {FEED.map((src) => (
              <div
                key={src}
                className="relative w-full overflow-hidden"
                style={{ aspectRatio: "9 / 19.5" }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt=""
                  width={360}
                  height={780}
                  loading="eager"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
                <span
                  className="absolute inset-x-0 bottom-0 h-1/3"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.62) 100%)",
                  }}
                />
                {/* The right rail: icons only. See the docblock — no invented
                    like counts under a real creator's face. */}
                <span
                  className="absolute bottom-[12%] end-[5%] flex flex-col items-center gap-[2.2em]"
                  style={{ color: "rgba(255,255,255,0.95)" }}
                >
                  <Heart className="h-[3em] w-[3em]" fill="currentColor" />
                  <MessageCircle className="h-[3em] w-[3em]" />
                  <Send className="h-[3em] w-[3em]" />
                </span>
                {/* The caption block, as bars. Real words here would be
                    fabricated captions in five languages. */}
                <span className="absolute bottom-[6%] start-[6%] flex w-1/2 flex-col gap-[0.9em]">
                  <span
                    className="block h-[1em] w-full rounded-pill"
                    style={{ background: "rgba(255,255,255,0.72)" }}
                  />
                  <span
                    className="block h-[1em] w-2/3 rounded-pill"
                    style={{ background: "rgba(255,255,255,0.45)" }}
                  />
                </span>
              </div>
            ))}
          </motion.div>
        </PhoneFrame>
      </motion.div>
    </SceneWell>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. POSTING — one video, routed to four platforms
   ═══════════════════════════════════════════════════════════════════════════
   Owner: *"maybe you can make a graphic of a video and then it is being routed
   to Instagram, Tik Tok, YouTube, and Facebook"*, and then *"these effects
   just need to be scaled up this doesnt take up enough space"*.

   ⛔ THE FOUR MARKS ARE THE APP'S OWN, imported from
   `components/ui/PlatformIcon.tsx` — the same components the accounts page,
   the reconnect banners and the post previews render. A hand-drawn fifth copy
   of the TikTok glyph on the marketing page is how a brand mark drifts. */

/** Where each platform sits, and the curve that reaches it, in a 100x150 box. */
const ROUTES = [
  {
    name: "Instagram",
    Icon: InstagramIcon,
    x: 76,
    y: 16,
    d: "M48,56 C64,40 70,28 74,19",
    tint: "#C13584",
  },
  {
    name: "TikTok",
    Icon: TikTokIcon,
    x: 88,
    y: 60,
    d: "M52,68 C68,64 78,62 86,61",
    tint: WORD_STACK_INK,
  },
  {
    name: "YouTube",
    Icon: YouTubeIcon,
    x: 86,
    y: 102,
    d: "M52,82 C68,88 78,95 84,101",
    tint: "#FF0000",
  },
  {
    name: "Facebook",
    Icon: FacebookIcon,
    x: 72,
    y: 136,
    d: "M48,94 C60,112 66,126 70,134",
    tint: "#1877F2",
  },
] as const;

export function PostingScene({ progress }: { progress: MotionValue<number> }) {
  /**
   * ONE dash offset drives all four routes. The dashes travel from the card
   * out to the badges continuously across the scene; a per-route offset would
   * be four MotionValues doing the same arithmetic.
   */
  const dashOffset = useTransform(progress, [0, 1], [0, -180]);
  const cardY = useTransform(progress, [0, 0.2], [16, 0]);

  return (
    <SceneWell>
      <motion.div
        className="relative h-full max-h-full w-auto max-w-full"
        style={{ aspectRatio: "100 / 150", y: cardY, willChange: "transform" }}
      >
        <svg viewBox="0 0 100 150" className="h-full w-full" aria-hidden="true">
          <defs>
            <clipPath id="wordstack-post-clip">
              <rect x={6} y={48} width={46} height={54} rx={4} />
            </clipPath>
          </defs>

          {/* The routes, under everything. */}
          {ROUTES.map((r) => (
            <g key={r.name}>
              {/* A static hairline, so the path reads even between dashes. */}
              <path
                d={r.d}
                fill="none"
                stroke={HAIRLINE}
                strokeWidth={1.1}
                strokeLinecap="round"
              />
              <motion.path
                d={r.d}
                fill="none"
                stroke={WORD_STACK_BLUE}
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeDasharray="4 9"
                style={{
                  strokeDashoffset: dashOffset,
                  willChange: "stroke-dashoffset",
                }}
              />
            </g>
          ))}

          {/* The video card: a real thumbnail behind a play mark. */}
          <rect x={6} y={48} width={46} height={54} rx={4} fill={WORD_STACK_INK} />
          <image
            href={thumbs(58, 1)[0]}
            x={6}
            y={38}
            width={46}
            height={74}
            preserveAspectRatio="xMidYMid slice"
            clipPath="url(#wordstack-post-clip)"
            opacity={0.9}
          />
          <circle cx={29} cy={75} r={7.5} fill="rgba(255,255,255,0.94)" />
          <path d="M26.2,70.8 L33,75 L26.2,79.2 Z" fill={WORD_STACK_INK} />
        </svg>

        {/* The four marks, over the SVG in real DOM so each keeps its own
            brand colours. */}
        {ROUTES.map((route, i) => (
          <RouteBadge
            key={route.name}
            route={route}
            index={i}
            progress={progress}
          />
        ))}
      </motion.div>
    </SceneWell>
  );
}

/**
 * ⚠️ ONE BADGE IS ONE COMPONENT, and that is not decoration. Each badge needs
 * two `useTransform` calls of its own, and a hook called inside a `.map()`
 * callback breaks the Rules of Hooks — `next build` runs
 * `react-hooks/rules-of-hooks` as an ERROR, so the inline version does not
 * ship, it fails the build. The same reason splits `BoardTile` out below.
 */
function RouteBadge({
  route,
  index,
  progress,
}: {
  route: (typeof ROUTES)[number];
  index: number;
  progress: MotionValue<number>;
}) {
  // Each badge pops as its own route completes, down the fan.
  const from = 0.16 + index * 0.16;
  const opacity = useTransform(progress, [from, from + 0.14], [0.22, 1]);
  const scale = useTransform(
    progress,
    [from, from + 0.1, from + 0.16],
    [0.8, 1.14, 1],
  );
  const { Icon } = route;

  return (
    <motion.span
      className="absolute flex items-center justify-center rounded-pill border shadow-md"
      style={{
        // rtl-physical-ok: these coordinates address the SVG diagram beneath
        // them, whose own geometry is physical. Mirroring the badges without
        // mirroring the routes would disconnect every line from its endpoint.
        left: `${route.x}%`,
        top: `${(route.y / 150) * 100}%`,
        width: "15%",
        aspectRatio: "1 / 1",
        marginLeft: "-7.5%",
        translateY: "-50%",
        borderColor: HAIRLINE,
        background: WHITE,
        color: route.tint,
        willChange: "transform, opacity",
        opacity,
        scale,
      }}
    >
      <Icon className="h-1/2 w-1/2" />
    </motion.span>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. INSPO — a board assembling itself
   ═══════════════════════════════════════════════════════════════════════════
   The brief left this one open. A moodboard, built from the SAME scraped
   thumbnails the hero and the phone feed use, because that is literally what
   the inspiration library is: real reels, saved to a board. Each tile arrives
   on its own beat, so the board assembles under the scroll instead of fading
   in as a block. */

const BOARD = thumbs(66, 9);
/**
 * Arrival order — not reading order, so the board fills in from its middle.
 * Typed as a plain number array, not `as const`: a readonly tuple narrows
 * `indexOf`'s parameter to its own literal members, which is a type error the
 * moment the caller passes an ordinary index.
 */
const BOARD_ORDER: readonly number[] = [4, 1, 3, 5, 7, 0, 2, 6, 8];

export function InspoScene({ progress }: { progress: MotionValue<number> }) {
  return (
    <SceneWell>
      <div
        // ⚠️ HEIGHT-DRIVEN, for the reason in this file's docblock: three rows
        // of 9:14 tiles are far taller than they are wide, so sizing by width
        // let the board overflow a phone viewport by 500px. 27:42 is the
        // grid's own ratio (3 columns of 9 by 3 rows of 14).
        className="grid h-full max-h-full w-auto max-w-full grid-cols-3 grid-rows-3 gap-[2%]"
        style={{ aspectRatio: "27 / 42" }}
      >
        {BOARD.map((src, i) => (
          <BoardTile
            key={src}
            src={src}
            // The board fills in from its middle outwards, so it assembles
            // rather than wiping across.
            beat={BOARD_ORDER.indexOf(i) / BOARD_ORDER.length}
            progress={progress}
          />
        ))}
      </div>
    </SceneWell>
  );
}

/** One moodboard tile. Split out for the same Rules-of-Hooks reason as
 *  `RouteBadge` — see the note there. */
function BoardTile({
  src,
  beat,
  progress,
}: {
  src: string;
  beat: number;
  progress: MotionValue<number>;
}) {
  const from = 0.05 + beat * 0.62;
  const opacity = useTransform(progress, [from, from + 0.12], [0, 1]);
  const scale = useTransform(
    progress,
    [from, from + 0.09, from + 0.16],
    [0.86, 1.04, 1],
  );
  const y = useTransform(progress, [from, from + 0.14], [24, 0]);

  return (
    <motion.div
      className="relative h-full w-full overflow-hidden rounded-control"
      style={{
        background: CHROME,
        willChange: "transform, opacity",
        opacity,
        scale,
        y,
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        width={220}
        height={340}
        loading="eager"
        decoding="async"
        className="h-full w-full object-cover"
      />
      {/* The saved marker: the board is a SAVE surface, not a gallery. */}
      <span
        className="absolute end-[6%] top-[4%] flex h-[14%] items-center justify-center rounded-pill"
        style={{ aspectRatio: "1 / 1", background: "rgba(255,255,255,0.94)" }}
      >
        <Heart
          className="h-1/2 w-1/2"
          style={{ color: WORD_STACK_BLUE }}
          fill={WORD_STACK_BLUE}
        />
      </span>
    </motion.div>
  );
}

/** The four scenes, in word order. Indexed by the same `i` everywhere. */
export const WORD_STACK_SCENES = [
  EditingScene,
  WarmupScene,
  PostingScene,
  InspoScene,
] as const;
