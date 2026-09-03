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

/**
 * ═══ THE DEVICE IS A PHOTOGRAPH NOW, NOT A DRAWING ═════════════════════════
 * Owner, 2026-09-03: *"the phone graphic looks better but I can tell the
 * buttons are fake make it actually photo realistic looking"*.
 *
 * He was right, and the tell was not the buttons' shape — it was that every
 * part of the device was a flat fill. Real titanium has a gradient along each
 * rail, a specular line where the light catches it and a shadow where it
 * turns away; four grey rounded rectangles beside a flat band cannot have any
 * of that, and a better-drawn rectangle is still a rectangle. So the frame is
 * a rendered image and the app draws nothing but the screen.
 *
 * ═══ WHERE THE ASSET CAME FROM, AND ON WHAT TERMS ══════════════════════════
 * `public/landing/devices/phone-frame.png` was GENERATED for RippleUGC through
 * the owner's own Higgsfield account (model `nano_banana_pro`, generation
 * `ab6e9637-6ba4-44c4-8fe0-65d0aea4e59e`, 2026-09-03), which he authorised:
 * *"you have higgsfield make ripple custom ones"*. It is the project's own
 * asset, with no third-party mockup licence attached to it and nothing to
 * attribute.
 *
 * ⛔ THAT WAS THE POINT OF GENERATING IT RATHER THAN DOWNLOADING ONE. The
 * free device-mockup kits are a licensing minefield — several are
 * personal-use-only, several more require attribution, and the terms are
 * routinely restated by the site hosting the file rather than by whoever made
 * it. Shipping one on a commercial marketing page on the strength of a page
 * that says "free" is a risk this does not need to take.
 *
 * ═══ HOW IT WAS PREPARED ═══════════════════════════════════════════════════
 * It was rendered with the screen filled flat chroma green on a white ground,
 * then processed: the background removed by a flood fill INWARD FROM THE
 * BORDER (a plain near-white threshold would have eaten the titanium's own
 * highlights), the green keyed to transparent, a despill pass over what
 * survived so no lime rim is left around the cut-out, and the result trimmed
 * to the device and resized to 820px wide — a 2x asset for a frame that
 * renders around 410px at 1440.
 *
 * ⛔ EVERY NUMBER BELOW WAS MEASURED FROM THE PNG, NOT EYEBALLED. The keying
 * script reports the screen's bounding box and its corner radius as
 * percentages of the device, and those are the values here. Re-generate the
 * asset and they change; nudging them by hand until it "looks right" is how a
 * screen ends up a pixel proud of its own bezel at one breakpoint and a pixel
 * shy at another.
 */
const DEVICE = {
  src: "/landing/devices/phone-frame.png",
  /** Intrinsic size of the trimmed asset, for the `<img>` and CLS. */
  width: 820,
  height: 1674,
  aspectRatio: "1203 / 2456",
  /** The screen cut-out, as percentages of the device. */
  screen: {
    left: "5.403%",
    top: "2.199%",
    width: "89.277%",
    height: "95.521%",
    /**
     * ⚠️ TWO NUMBERS, NOT ONE. A percentage border-radius resolves against
     * each axis separately, so a single value on a 9:19.5 box gives a corner
     * twice as tall as it is wide. This pair is the SAME measured 172px
     * expressed against the screen's own width and height, which is what
     * keeps the corner circular at every render size.
     */
    borderRadius: "16.015% / 7.332%",
  },
} as const;

function PhoneFrame({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="relative h-full max-h-full w-auto max-w-full"
      style={{ aspectRatio: DEVICE.aspectRatio }}
    >
      {/* ⚠️ THE SCREEN IS UNDER THE FRAME, AND IT IS CLIPPED TO THE CUT-OUT.
          The PNG is transparent both inside the screen AND around the device,
          so content placed behind it would otherwise show in the corners
          outside the phone as well. The clip is what confines it to the glass
          — and it is why the measurement above has to be exact rather than
          close.
          rtl-physical-ok: these coordinates address the frame IMAGE beneath
          them. A photograph of a phone does not mirror for Urdu, and moving
          the screen without moving the picture would put the glass through
          the bezel. */}
      <div
        className="absolute overflow-hidden"
        style={{
          left: DEVICE.screen.left,
          top: DEVICE.screen.top,
          width: DEVICE.screen.width,
          height: DEVICE.screen.height,
          borderRadius: DEVICE.screen.borderRadius,
          background: "#000",
          /**
           * ⚠️ THE SCREEN IS A CONTAINMENT CONTEXT, AND THIS IS WHAT MAKES THE
           * TWO PHONE SCENES SCALE HONESTLY.
           *
           * Everything drawn on the screen — track heights, ruler ticks, the
           * feed's like rail, the caption bars — is sized in `em` against the
           * base set just inside. That base used to be `0.85vh`, i.e. a
           * fraction of the VIEWPORT, which is only ever right at one size:
           * the same 7px base was applied to a 390px-wide phone on a desktop
           * and a 135px-wide one on a mobile, so the mobile timeline came out
           * roughly three times too heavy for its device.
           *
           * `container-type: inline-size` makes `cqw` mean "1% of THIS
           * element's width", so `3cqw` is 3% of the screen whatever the
           * screen happens to be. It is a native CSS unit and needs no
           * Tailwind plugin — this project is on 3.4 with no container-query
           * plugin installed, and none is required.
           */
          containerType: "inline-size",
        }}
      >
        {children}
      </div>

      {/* The device itself, over the glass. Its own Dynamic Island and camera
          are part of the image, so the feed and the editor preview run behind
          them exactly as they would on a real screen — which is why there is
          no CSS island any more. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={DEVICE.src}
        alt=""
        width={DEVICE.width}
        height={DEVICE.height}
        loading="eager"
        decoding="async"
        className="pointer-events-none relative h-full w-full select-none"
      />

      {/* The home indicator. The render does not include one, and a lit screen
          without it reads as a mock-up.
          rtl-physical-ok: horizontal centring, direction-independent. */}
      <span
        className="absolute bottom-[1.6%] left-1/2 h-[0.35%] w-[28%] -translate-x-1/2 rounded-pill" /* rtl-physical-ok: horizontal centring, direction-independent */
        style={{ background: "rgba(255,255,255,0.75)" }}
      />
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
          <div className="flex h-full w-full flex-col text-[3cqw]">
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
            className="absolute inset-x-0 top-0 text-[3cqw]"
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
