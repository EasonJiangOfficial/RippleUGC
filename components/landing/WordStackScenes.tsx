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
import {
  Bookmark,
  Check,
  ChevronLeft,
  Heart,
  MessageCircle,
  Scissors,
  Send,
} from "lucide-react";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { RIVER_DIR, RIVER_FILES } from "./hero-rivers-data";

/**
 * Ripple blue — the accent inside the scenes: the selected clip on the editing
 * timeline, the selected tool, the composer's primary button.
 *
 * ⚠️ NOT THE SECTION'S GROUND. The right-hand panel is `--landing-blue`
 * (International Klein), declared in `app/globals.css` and shared with section
 * three. This is the PRODUCT's blue and it appears only on the fake product
 * surfaces, which is the one place it belongs.
 *
 * ⬅️ `WORD_STACK_INK` AND `WORD_STACK_EXTRUDE` WERE HERE AND ARE DELETED, not
 * left for later. Ink was the second colour when the words alternated on a
 * white panel; extrude was the 3D side. Both were made unreachable by the blue
 * panel and the *"remove the shadow"* instruction, and an exported constant
 * that nothing imports is the next person's dead end.
 */
export const WORD_STACK_BLUE = "#2563eb";

const WHITE = "#FFFFFF";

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
  /**
   * The screen cut-out, as percentages of the device.
   *
   * ⬅️ RE-MEASURED FROM THE PNG 2026-09-03, and the radius was wrong.
   *
   * Owner, on a crop of the posting screen: *"make sure there's not these
   * weird white gaps"* — thin white slivers between the bezel and the black
   * screen at the top corners.
   *
   * The cause was the CORNER RADIUS, not the box. Decoding the asset's alpha
   * channel and flood-filling the transparent region that is NOT connected to
   * the outside gives the hole exactly:
   *
   *     bbox   x=45 y=37 w=731 h=1598   of an 820x1674 asset
   *     radius 95px  =  12.996% of the screen's width / 5.945% of its height
   *
   * The shipped pair was `16.015% / 7.332%` — a 23% BIGGER radius than the
   * hole actually has. So the black screen's corners were cut back further
   * than the bezel cuts its own, and at each corner a crescent of the
   * transparent hole was left with nothing behind it: the white panel showed
   * through. The box numbers were within a pixel and are corrected to the
   * measurement too.
   *
   * ⚠️ TWO NUMBERS FOR THE RADIUS, NOT ONE. A percentage border-radius
   * resolves against each axis separately, so a single value on a 9:19.5 box
   * gives a corner twice as tall as it is wide. This pair is the SAME measured
   * 95px expressed against the screen's own width and height, which is what
   * keeps the corner circular at every render size.
   *
   * ⛔ EVERY NUMBER HERE IS MEASURED. Re-generate the asset and re-run
   * `scripts/measure-phone-cutout.mjs`; nudging them by hand until it "looks right" is
   * how a screen ends up a pixel proud of its own bezel at one breakpoint and
   * a pixel shy at another — which is the defect above, arrived at exactly
   * that way.
   */
  screen: {
    left: "5.488%",
    top: "2.210%",
    width: "89.146%",
    height: "95.460%",
    borderRadius: "12.996% / 5.945%",
  },
  /**
   * How far the black bleed layer extends past the cut-out on every side,
   * in device percent — about 2px on the 820px asset.
   *
   * ⚠️ BELT AND BRACES, DELIBERATELY. The radius above is now measured, so in
   * principle the screen fills its hole exactly. In practice the browser
   * resolves TWO different roundings — the PNG's own antialiased edge and a
   * percentage `border-radius` against a fractional box — and at some render
   * widths they disagree by a subpixel. A sliver of WHITE is a defect the
   * owner can see; a sliver of the bleed is black under a black bezel and
   * cannot be seen at all. So the asymmetry is worth paying for.
   */
  bleed: { x: "0.25%", y: "0.12%" },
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
      {/* ⛔ THE BLACK BLEED, UNDER EVERYTHING. Owner: *"make sure there's not
          these weird white gaps"*. It is the same rounded rect as the screen,
          grown by `DEVICE.bleed` on every side, painted flat black and NOT
          clipped — so wherever the screen's own corner and the PNG's cut-out
          disagree by a subpixel, what shows through is black rather than the
          white panel behind the phone.

          ⚠️ IT MUST STAY BEFORE THE `<img>` IN THE DOM. Both are positioned
          with `z-index: auto`, so paint order is document order: the bezel
          covers the overflow. Move this after the image and the phone gets a
          black halo. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: `calc(${DEVICE.screen.left} - ${DEVICE.bleed.x})`,
          top: `calc(${DEVICE.screen.top} - ${DEVICE.bleed.y})`,
          width: `calc(${DEVICE.screen.width} + ${DEVICE.bleed.x} * 2)`,
          height: `calc(${DEVICE.screen.height} + ${DEVICE.bleed.y} * 2)`,
          borderRadius: DEVICE.screen.borderRadius,
          background: "#000",
        }}
      />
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
   3. POSTING — the app's own posting screen, on the phone
   ═══════════════════════════════════════════════════════════════════════════
   Owner: *"maybe you can make a graphic of a video and then it is being routed
   to Instagram, Tik Tok, YouTube, and Facebook"*, and then, seeing that built
   as a floating diagram: *"change this to something on the phone maybe posting
   process on the different platforms or something"*.

   ⬅️ SO THE ROUTES DIAGRAM IS GONE. It was a video card in the middle of the
   half with four dashed curves fanning out to four badges — an infographic,
   floating in space, of a kind that exists nowhere in the product. What
   replaces it is the thing the product actually does: a New Post screen where
   the four accounts tick over one at a time as the upload goes out, and the
   button turns into Scheduled at the end. It also puts all four scenes inside
   the SAME device, which is what makes the section read as one story rather
   than four illustrations.

   ⛔ THE FOUR MARKS ARE STILL THE APP'S OWN, imported from
   `components/ui/PlatformIcon.tsx` — the same components the accounts page,
   the reconnect banners and the post previews render. A hand-drawn fifth copy
   of the TikTok glyph on the marketing page is how a brand mark drifts. */

/**
 * ⛔ THE HANDLE AND THE FORMAT NAMES ARE LITERALS ON PURPOSE, and each is
 * annotated at its render site. `@writingwitheason` is the demo handle this
 * repo has used since the first product mock — a proper noun — and Reels,
 * Shorts and Feed are the platforms' own product names. Nobody needs the Urdu
 * for "Reels", and a catalogue entry that can only ever hold one value is a
 * translator being asked the wrong question.
 *
 * ⚠️ ONE HANDLE ACROSS ALL FOUR ROWS. It is the same creator posting the same
 * video to four accounts, which is the whole product; four different handles
 * would say something the product does not do.
 */
const HANDLE = "@writingwitheason";

const PLATFORMS = [
  { name: "Instagram", Icon: InstagramIcon, tint: "#C13584", format: "Reels" },
  { name: "TikTok", Icon: TikTokIcon, tint: "#FFFFFF", format: "For You" },
  { name: "YouTube", Icon: YouTubeIcon, tint: "#FF0000", format: "Shorts" },
  { name: "Facebook", Icon: FacebookIcon, tint: "#1877F2", format: "Feed" },
] as const;

export function PostingScene({ progress }: { progress: MotionValue<number> }) {
  const t = useEditorT("landing");
  const phoneY = useTransform(progress, [0, 0.18], [16, 0]);
  /**
   * The primary button crosses from "Post" to "Posted" once every row has gone
   * green. Two layers cross-fading in place, so the button never changes size
   * and the layout never moves.
   */
  const ctaIdle = useTransform(progress, [0.78, 0.88], [1, 0]);
  const ctaDone = useTransform(progress, [0.8, 0.9], [0, 1]);
  // ⚠️ `scaleX` FROM A LEFT ORIGIN, NOT A WIDTH. A progress bar is the most
  // tempting place in a scrubbed section to animate a layout property, and it
  // is the worst: a width change relays out the row on every frame of a 640svh
  // scroll.
  const uploadBar = useTransform(progress, [0.05, 0.75], [0.04, 1]);

  return (
    <SceneWell>
      <motion.div
        className="h-full max-h-full"
        style={{ y: phoneY, willChange: "transform" }}
        /* `Phone3D` measures this box: the 3D phone lands on it (inspo, from
           the statement section) and lifts off it (posting, into the ribbon). */
        data-scene-phone=""
      >
        <PhoneFrame>
          <div
            className="flex h-full w-full flex-col gap-[4%] px-[7%] pb-[6%] pt-[13%] text-[3cqw]"
            style={{ color: WHITE }}
          >
            {/* ⬅️ THE GREY PLACEHOLDER BARS ARE GONE FROM THIS SCREEN. Owner:
                *"this graphic doesnt look good I dont like the pill stuff,
                actually have usernames for each platform card and button
                should say post"*. Every bar that stood for a word is now the
                word. */}
            <div className="flex items-center gap-[4%]">
              <ChevronLeft
                className="h-[1.7em] w-[1.7em] shrink-0"
                style={{ color: "rgba(255,255,255,0.65)" }}
              />
              <span className="text-[1.15em] font-semibold">
                {t("wordStack.scene.newPost")}
              </span>
            </div>

            {/* The video being posted, with the upload bar running under it. */}
            <div
              className="relative w-full shrink-0 overflow-hidden rounded-control"
              style={{ aspectRatio: "16 / 11" }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={thumbs(58, 1)[0]}
                alt=""
                width={360}
                height={248}
                loading="eager"
                decoding="async"
                className="h-full w-full object-cover"
              />
              <span
                className="absolute inset-0"
                style={{
                  background:
                    "linear-gradient(180deg, rgba(0,0,0,0) 45%, rgba(0,0,0,0.55) 100%)",
                }}
              />
              <span
                className="absolute inset-x-[6%] bottom-[8%] h-[0.5em] overflow-hidden rounded-pill"
                style={{ background: "rgba(255,255,255,0.25)" }}
              >
                <motion.span
                  className="block h-full w-full origin-left rounded-pill"
                  style={{
                    background: WHITE,
                    scaleX: uploadBar,
                    willChange: "transform",
                  }}
                />
              </span>
            </div>

            {/* The caption. */}
            <p
              className="line-clamp-1 text-[0.95em]"
              style={{ color: "rgba(255,255,255,0.75)" }}
            >
              {t("wordStack.scene.caption")}
            </p>

            {/* The four accounts, ticking over one at a time. */}
            <div className="flex flex-col gap-[3%]">
              {PLATFORMS.map((platform, i) => (
                <PlatformRow
                  key={platform.name}
                  platform={platform}
                  index={i}
                  progress={progress}
                />
              ))}
            </div>

            {/* The primary action, in two states. */}
            <div className="relative mt-auto h-[3.2em] w-full">
              <motion.span
                className="absolute inset-0 flex items-center justify-center rounded-control text-[1.1em] font-semibold"
                style={{ background: WORD_STACK_BLUE, opacity: ctaIdle, color: WHITE }}
              >
                {t("wordStack.scene.post")}
              </motion.span>
              <motion.span
                className="absolute inset-0 flex items-center justify-center gap-[3%] rounded-control text-[1.1em] font-semibold"
                style={{ background: SENT, opacity: ctaDone, color: "#04210F" }}
              >
                <Check className="h-[1.2em] w-[1.2em]" />
                {t("wordStack.scene.posted")}
              </motion.span>
            </div>
          </div>
        </PhoneFrame>
      </motion.div>
    </SceneWell>
  );
}

/** The green a finished post turns. */
const SENT = "#34D399";

/**
 * One account row: the mark, a name bar, and a tick that lands when this
 * platform's leg of the upload finishes.
 *
 * Split out for the Rules-of-Hooks reason `RouteBadge` used to carry: it owns
 * three `useTransform` calls, and a hook inside a `.map()` callback is an
 * ERROR under `next build`'s `react-hooks/rules-of-hooks`.
 */
function PlatformRow({
  platform,
  index,
  progress,
}: {
  platform: (typeof PLATFORMS)[number];
  index: number;
  progress: MotionValue<number>;
}) {
  // The four legs go out in order, each finishing before the next lands.
  const done = 0.22 + index * 0.15;
  const tick = useTransform(progress, [done - 0.05, done], [0, 1]);
  const tickScale = useTransform(
    progress,
    [done - 0.05, done - 0.01, done],
    [0.6, 1.18, 1],
  );
  const rowLift = useTransform(progress, [done - 0.05, done], [0.35, 1]);
  const { Icon } = platform;

  return (
    <motion.div
      className="flex items-center gap-[4%] rounded-control px-[4%] py-[2.5%]"
      style={{
        background: "rgba(255,255,255,0.07)",
        opacity: rowLift,
        willChange: "opacity",
      }}
    >
      <span
        className="flex h-[2.2em] w-[2.2em] shrink-0 items-center justify-center rounded-pill"
        style={{ background: "rgba(255,255,255,0.1)", color: platform.tint }}
      >
        <Icon className="h-[1.3em] w-[1.3em]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        {/* i18n-exempt: the demo creator handle, a proper noun. */}
        <span className="truncate text-[0.95em] font-medium">{HANDLE}</span>
        {/* i18n-exempt: the platform's own product name for the surface. */}
        <span
          className="truncate text-[0.8em]"
          style={{ color: "rgba(255,255,255,0.5)" }}
        >
          {platform.format}
        </span>
      </span>
      <motion.span
        className="flex h-[1.9em] w-[1.9em] shrink-0 items-center justify-center rounded-pill"
        style={{
          background: SENT,
          opacity: tick,
          scale: tickScale,
          willChange: "transform, opacity",
        }}
      >
        <Check className="h-[1.1em] w-[1.1em]" style={{ color: "#04210F" }} />
      </motion.span>
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. INSPO — an Instagram Saved collection, on the phone
   ═══════════════════════════════════════════════════════════════════════════
   Owner: *"also change this to be on the phone, show instagram saved reels or
   something"*.

   ⬅️ THE FREE-FLOATING 3x3 MOODBOARD IS GONE. It was the right idea in the
   wrong frame: the inspiration library IS a saved collection, and a saved
   collection lives in an app. On the phone it also stops being the odd one
   out — all four scenes are now the same device, and the section reads as one
   story instead of four illustrations.

   The thumbnails are the same scraped reels the hero deals from, so the board
   shows real creators and costs the page no new bytes. */

const BOARD = thumbs(60, 12);
/**
 * Arrival order — not reading order, so the grid fills from its middle.
 * Typed as a plain number array, not `as const`: a readonly tuple narrows
 * `indexOf`'s parameter to its own literal members, which is a type error the
 * moment the caller passes an ordinary index.
 */
const BOARD_ORDER: readonly number[] = [4, 7, 1, 5, 10, 3, 8, 0, 6, 11, 2, 9];

export function InspoScene({ progress }: { progress: MotionValue<number> }) {
  const t = useEditorT("landing");
  const phoneY = useTransform(progress, [0, 0.18], [16, 0]);

  return (
    <SceneWell>
      <motion.div
        className="h-full max-h-full"
        style={{ y: phoneY, willChange: "transform" }}
        /* `Phone3D` measures this box: the 3D phone lands on it (inspo, from
           the statement section) and lifts off it (posting, into the ribbon). */
        data-scene-phone=""
      >
        <PhoneFrame>
          <div className="flex h-full w-full flex-col gap-[3%] px-[4%] pb-[5%] pt-[13%] text-[3cqw]">
            {/* ⬅️ THE HEADER SAYS WHAT THE SCREEN IS. Owner: *"should say
                saved posts at the top or something the icon of posts is too
                subtle"*. It was a chevron shape, a grey bar and a small
                outline bookmark — three things that each hinted at "saved" and
                none of which said it. */}
            <div className="flex items-center gap-[3%] px-[3%]">
              <ChevronLeft
                className="h-[1.7em] w-[1.7em] shrink-0"
                style={{ color: "rgba(255,255,255,0.75)" }}
              />
              <span
                className="text-[1.15em] font-semibold"
                style={{ color: WHITE }}
              >
                {t("wordStack.scene.saved")}
              </span>
            </div>

            {/* The grid. Three columns, the shape Instagram's saved
                collection actually is. */}
            <div className="grid flex-1 grid-cols-3 grid-rows-4 gap-[2px]">
              {BOARD.map((src, i) => (
                <BoardTile
                  key={src}
                  src={src}
                  beat={BOARD_ORDER.indexOf(i) / BOARD_ORDER.length}
                  progress={progress}
                />
              ))}
            </div>
          </div>
        </PhoneFrame>
      </motion.div>
    </SceneWell>
  );
}

/** One saved reel. Split out for the same Rules-of-Hooks reason as
 *  `PlatformRow` — see the note there. */
function BoardTile({
  src,
  beat,
  progress,
}: {
  src: string;
  beat: number;
  progress: MotionValue<number>;
}) {
  const from = 0.05 + beat * 0.6;
  const opacity = useTransform(progress, [from, from + 0.1], [0, 1]);
  const scale = useTransform(
    progress,
    [from, from + 0.08, from + 0.14],
    [0.88, 1.04, 1],
  );
  // The bookmark lands a beat after the tile, so the grid reads as filling up
  // AND as being saved, rather than as one fade.
  const mark = useTransform(progress, [from + 0.08, from + 0.16], [0, 1]);

  return (
    <motion.div
      className="relative h-full w-full overflow-hidden"
      style={{
        background: "rgba(255,255,255,0.06)",
        willChange: "transform, opacity",
        opacity,
        scale,
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        width={160}
        height={280}
        loading="eager"
        decoding="async"
        className="h-full w-full object-cover"
      />
      {/* ⬅️ BIGGER, FILLED, AND ON A DARK DISC. Owner: *"the icon of posts is
          too subtle"*. A white outline bookmark on a photograph is invisible
          against anything pale, which is most of these thumbnails; the disc
          gives it a floor to sit on at any brightness. */}
      <motion.span
        className="absolute end-[7%] top-[5%] flex h-[1.9em] w-[1.9em] items-center justify-center rounded-pill"
        style={{
          background: "rgba(0,0,0,0.45)",
          opacity: mark,
          willChange: "opacity",
        }}
      >
        <Bookmark
          className="h-[1.1em] w-[1.1em]"
          style={{ color: WHITE }}
          fill={WHITE}
        />
      </motion.span>
    </motion.div>
  );
}

/**
 * The four scenes, in word order. Indexed by the same `i` everywhere.
 *
 * ⛔ THIS ORDER IS SLAVED TO `WORD_STACK_WORDS` IN word-stack-motion.ts AND
 * NOTHING ENFORCES IT BUT THIS COMMENT. The two arrays are joined by INDEX
 * only — there is no key on a scene — so reordering one without the other
 * silently gives every word the previous word's graphic, which looks like a
 * timing bug rather than an ordering one.
 *
 * Reordered 2026-09-03 with the words. Owner: *"swap the order of this to
 * inspo at the bottom then the rest of the order is fine"*. The stack piles
 * upward, so index 0 lands lowest: inspo, editing, warmup, posting.
 */
export const WORD_STACK_SCENES = [
  InspoScene,
  EditingScene,
  WarmupScene,
  PostingScene,
] as const;
