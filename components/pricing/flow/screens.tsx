/**
 * THE SIX QUESTION SCREENS, AND THE ONE GRAPHIC EACH.
 *
 * ═══ WHY SIX SCREENS FOR THREE QUESTIONS ═══════════════════════════════════
 * The owner's three questions are preserved exactly (`volume`, `pay`, `time`).
 * The third is presented as a CHAPTER OF FOUR SCREENS — one per leg — because
 * "one question per screen" is an explicit requirement and a screen holding
 * four number boxes is not one question, and because "a graphic per question"
 * is impossible for a screen holding four. No question is invented: the four
 * legs already existed as four separately labelled inputs with their own copy.
 * The parent sentence survives as the chapter eyebrow above all four.
 *
 * ⚠️ WHAT IS OWNER-APPROVED HERE AND WHAT IS NOT — stated, because a previous
 * draft of the plan called all of it "verbatim" and a reviewer was right to
 * object. APPROVED: the three question sentences, the `volume` and `pay`
 * hints, and the four leg labels. DERIVED: the four per-leg question screens
 * (and their added full stops), the four per-leg hints, and EVERY CHIP PRESET
 * below. Presets anchor answers, so they are a product decision rather than
 * styling, and no test in this repo may be titled "the six verbatim
 * questions".
 *
 * ═══ EVERY PRESET LIST CONTAINS ITS OWN `FLOW_DEFAULTS` VALUE ══════════════
 * That is what preserves the flow's "Next, Next, Next is a complete run"
 * property: the default chip is the one selected on entry, so a visitor can
 * cross the whole form without typing. A guard test pins it.
 */
import type { MessageKey } from "@/lib/i18n/catalogue";
import {
  FLOW_DEFAULTS,
  INPUT_LIMITS,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  NEED_DEFAULTS,
  NEED_LIMITS,
  type NeedKey,
  type PlanNeeds,
} from "./recommend";

export type ScreenId = "volume" | "pay" | VideoLeg | NeedKey;

/** Which field of the answer set a screen writes. */
export type ScreenField =
  | { kind: "videosPerDay" }
  | { kind: "basePayPerVideo" }
  | { kind: "leg"; leg: VideoLeg }
  | { kind: "need"; need: NeedKey };

/**
 * ONE ANSWER SET, TWO HALVES, AND EVERY SCREEN WRITES INTO IT.
 *
 * `earnings` is the owner's original three questions (what they make today).
 * `needs` is the four the recommender asks (what they want Ripple to do).
 * They are kept as separate objects rather than one flat bag because
 * `lib/landing/earnings-flow.ts` owns the first shape and computes money from
 * it; widening ITS type to carry plan questions would put pricing inputs
 * inside the earnings model, which is not what that module is.
 */
export interface FlowAnswers {
  earnings: EarningsFlowInput;
  needs: PlanNeeds;
}

/** Every control's opening value. "Next" all the way through is a valid run. */
export const FLOW_ANSWER_DEFAULTS: FlowAnswers = {
  earnings: FLOW_DEFAULTS,
  needs: NEED_DEFAULTS,
};

/**
 * The slider track's top end.
 *
 * OWNER, 2026-09-01: *"I don't think you understand the scale of how many
 * videos UGC creators post. Some posts like 300 videos a month."* So the track
 * has to REACH the heaviest real customer, or the biggest bill is the one the
 * form cannot express.
 *
 * IT IS A TRACK LENGTH, NOT A CEILING. `NEED_LIMITS` (which reaches
 * `MAX_VIDEOS_PER_MONTH`) is the real bound, and the typed number field beside
 * each slider is how anything past 300 is entered - the same split /credits
 * uses. A slider you cannot aim is worse than a slider that stops.
 */
export const NEED_SLIDER_MAX = 300;

export interface FlowScreen {
  id: ScreenId;
  field: ScreenField;
  /** `landing` catalogue key for the question sentence. TYPED, so a screen
   *  cannot point at a key nobody wrote — the catalogue is the contract. */
  questionKey: MessageKey<"landing">;
  /** `landing` catalogue key for the hint under it. */
  hintKey: MessageKey<"landing">;
  /**
   * Preset answers, as chips. See the docblock — these are DERIVED copy.
   * Empty on a slider screen, where the track IS the preset list.
   */
  chips: readonly number[];
  /**
   * `chips` (a small set of named answers) or `slider` (a range nobody has
   * four opinions about). 0-300 videos a month is not four chips, and four
   * chips would anchor the answer to whichever four somebody typed.
   */
  control: "chips" | "slider";
  /** Slider track end. See {@link NEED_SLIDER_MAX}. Absent on chip screens. */
  sliderMax?: number;
  min: number;
  max: number;
  /** `$` before the value (pay) or `min` after it (the four legs). */
  prefix?: "$";
  /**
   * The label beside the "Other" number field.
   *
   * ⚠️ IT DEFAULTS TO "Minutes", WHICH IS ONLY TRUE FOR THE FOUR LEG SCREENS.
   * The deal question shipped a box labelled "Minutes" in the first screenshot
   * pass — a unit from a different question, sitting beside a real answer. A
   * screen whose unit is not minutes must say what its unit IS.
   */
  otherLabelKey?: MessageKey<"landing">;
  suffixKey?: MessageKey<"landing">;
  /** Screens 3–6 carry the "How long does one video actually take you?" bar. */
  inTimeChapter: boolean;
  /** Screens 7–10 carry the "What do you want Ripple to do?" chapter bar. */
  inPlanChapter?: boolean;
}

const MIN = INPUT_LIMITS.minutesPerLeg;

export const FLOW_SCREENS: readonly FlowScreen[] = [
  {
    id: "volume",
    field: { kind: "videosPerDay" },
    questionKey: "flow.question.volume",
    hintKey: "flow.hint.volume",
    chips: [1, 3, 5, 10],
    control: "chips",
    min: INPUT_LIMITS.videosPerDay.min,
    max: INPUT_LIMITS.videosPerDay.max,
    inTimeChapter: false,
  },
  {
    id: "pay",
    field: { kind: "basePayPerVideo" },
    questionKey: "flow.question.pay",
    hintKey: "flow.hint.pay",
    chips: [15, 25, 50, 100],
    control: "chips",
    min: INPUT_LIMITS.basePayPerVideo.min,
    max: INPUT_LIMITS.basePayPerVideo.max,
    prefix: "$",
    inTimeChapter: false,
  },
  {
    id: "ideate",
    field: { kind: "leg", leg: "ideate" },
    questionKey: "flow.question.ideate",
    hintKey: "flow.hint.ideate",
    chips: [5, 10, 20, 30],
    control: "chips",
    min: MIN.min,
    max: MIN.max,
    suffixKey: "flow.field.minutes.suffix",
    inTimeChapter: true,
  },
  {
    id: "film",
    field: { kind: "leg", leg: "film" },
    questionKey: "flow.question.film",
    hintKey: "flow.hint.film",
    chips: [5, 10, 20, 45],
    control: "chips",
    min: MIN.min,
    max: MIN.max,
    suffixKey: "flow.field.minutes.suffix",
    inTimeChapter: true,
  },
  {
    id: "edit",
    field: { kind: "leg", leg: "edit" },
    questionKey: "flow.question.edit",
    hintKey: "flow.hint.edit",
    chips: [10, 15, 30, 60],
    control: "chips",
    min: MIN.min,
    max: MIN.max,
    suffixKey: "flow.field.minutes.suffix",
    inTimeChapter: true,
  },
  {
    id: "post",
    field: { kind: "leg", leg: "post" },
    questionKey: "flow.question.post",
    hintKey: "flow.hint.post",
    chips: [5, 10, 15, 30],
    control: "chips",
    min: MIN.min,
    max: MIN.max,
    suffixKey: "flow.field.minutes.suffix",
    inTimeChapter: true,
  },

  /* ══ THE PLAN CHAPTER — what they want RIPPLE to do ══════════════════════
     Owner: *"I want questions asking about how many videos these creators
     want edited for them and also posted and automatically warmed up for
     them."* Four screens, one question each, same rule as the chapter above.

     ⛔ THEY LEAK NO PRICE. Not a plan name, not a credit, not a dollar — the
     recommendation is the REVEAL's job and a hint that says "Pro covers this"
     would undo the whole flow. `EarningsFlow.test.tsx` asserts that on the
     rendered text of every pre-reveal screen.

     ⚠️ THREE SLIDERS, ONE CHIP SET, and the split is the question's shape:
     a monthly video count is a continuum from 0 to 300 and chips would anchor
     it, while a deal count is three or four real answers and a slider you
     have to aim at "5" is worse than a button that says 5. The deal chips are
     DERIVED from the tier caps themselves, so a cap change moves them. */
  {
    id: "posted",
    field: { kind: "need", need: "posted" },
    questionKey: "flow.question.posted",
    hintKey: "flow.hint.posted",
    chips: [],
    control: "slider",
    sliderMax: NEED_SLIDER_MAX,
    min: NEED_LIMITS.posted.min,
    max: NEED_LIMITS.posted.max,
    suffixKey: "flow.field.videos.suffix",
    inTimeChapter: false,
    inPlanChapter: true,
  },
  {
    id: "edited",
    field: { kind: "need", need: "edited" },
    questionKey: "flow.question.edited",
    hintKey: "flow.hint.edited",
    chips: [],
    control: "slider",
    sliderMax: NEED_SLIDER_MAX,
    min: NEED_LIMITS.edited.min,
    max: NEED_LIMITS.edited.max,
    suffixKey: "flow.field.videos.suffix",
    inTimeChapter: false,
    inPlanChapter: true,
  },
  {
    id: "boosted",
    field: { kind: "need", need: "boosted" },
    questionKey: "flow.question.boosted",
    hintKey: "flow.hint.boosted",
    chips: [],
    control: "slider",
    sliderMax: NEED_SLIDER_MAX,
    min: NEED_LIMITS.boosted.min,
    max: NEED_LIMITS.boosted.max,
    suffixKey: "flow.field.videos.suffix",
    inTimeChapter: false,
    inPlanChapter: true,
  },
  {
    id: "deals",
    field: { kind: "need", need: "deals" },
    questionKey: "flow.question.deals",
    hintKey: "flow.hint.deals",
    // ⛔ NOT [1, 3, 5, 10]. Every one of these is READ from the tier caps, so
    // the presets cannot advertise a shape the product no longer sells. The
    // top chip is the two capped tiers added together — the "more than any
    // capped tier" answer, expressed without typing a number of its own.
    chips: [
      NEED_LIMITS.deals.min,
      PLAN_LIMITS.lite.campaigns,
      PLAN_LIMITS.pro.campaigns,
      PLAN_LIMITS.lite.campaigns + PLAN_LIMITS.pro.campaigns,
    ],
    control: "chips",
    // ⛔ NOT "Minutes" — see `otherLabelKey`. Reuses the reveal's own label for
    // the same quantity rather than adding a fifth spelling of "UGC deals".
    otherLabelKey: "flow.plan.col.deals",
    min: NEED_LIMITS.deals.min,
    max: NEED_LIMITS.deals.max,
    inTimeChapter: false,
    inPlanChapter: true,
  },
];

/** The reveal is the screen after the last question. */
export const REVEAL_STEP = FLOW_SCREENS.length;
export const TOTAL_SCREENS = FLOW_SCREENS.length + 1;

/** Read one screen's current answer out of the answer set. */
export function readField(all: FlowAnswers, field: ScreenField): number {
  switch (field.kind) {
    case "videosPerDay":
      return all.earnings.videosPerDay;
    case "basePayPerVideo":
      return all.earnings.basePayPerVideo;
    case "leg":
      return all.earnings.minutesPerLeg[field.leg];
    case "need":
      return all.needs[field.need];
  }
}

/** Write one screen's answer, returning a new answer set. */
export function writeField(
  all: FlowAnswers,
  field: ScreenField,
  value: number,
): FlowAnswers {
  const e = all.earnings;
  switch (field.kind) {
    case "videosPerDay":
      return { ...all, earnings: { ...e, videosPerDay: value } };
    case "basePayPerVideo":
      return { ...all, earnings: { ...e, basePayPerVideo: value } };
    case "leg":
      return {
        ...all,
        earnings: {
          ...e,
          minutesPerLeg: { ...e.minutesPerLeg, [field.leg]: value },
        },
      };
    case "need":
      return { ...all, needs: { ...all.needs, [field.need]: value } };
  }
}

/** The default answer for a screen — the chip that is checked on entry. */
export function defaultFor(field: ScreenField): number {
  return readField(FLOW_ANSWER_DEFAULTS, field);
}

/* ══════════════════════════════════════════════════════════════════════════
   THE GRAPHICS — one per screen, all STATIC.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * Drawn from the design system's own motif, THE SIGNAL: an impulse decaying to
 * both sides, on the graticule. Not stock illustration, not a Lottie, no new
 * dependency, and nothing that loops — the spec is explicit that *"the signal
 * trace is static for everyone; it is a diagram, not an ambience."* The only
 * thing that moves is the redraw when an answer changes, which is a state
 * transition on `--duration-state` and not an animation.
 *
 * Colour comes from the `--loud-*` tokens because these sit on the display
 * surface in both themes. No raw palette classes, no invented tokens.
 *
 * The graphic is DECORATION and is never the only carrier of information: it
 * is `aria-hidden`, and it is hidden outright whenever the on-screen keyboard
 * is up (see the `--kb-inset` note in EarningsFlow.tsx).
 */
function Signal({ points, children }: { points: string; children?: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 240 120"
      role="presentation"
      aria-hidden="true"
      className="h-auto w-full max-w-[420px]"
    >
      <line
        x1="0"
        y1="100"
        x2="240"
        y2="100"
        stroke="var(--loud-hairline)"
        strokeWidth="1"
      />
      <polyline
        points={points}
        fill="none"
        stroke="var(--loud-link)"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        className="transition-[opacity] duration-state ease-state"
      />
      {children}
    </svg>
  );
}

/** N impulse spikes on one baseline, one per video a day. At 10 the trace is
 *  crowded, and that IS the message. Capped at 12 drawn spikes so a 50/day
 *  answer stays a diagram rather than a solid block of ink. */
function VolumeGraphic({ value }: { value: number }) {
  const spikes = Math.max(1, Math.min(12, value));
  const step = 240 / (spikes + 1);
  const points: string[] = ["0,100"];
  for (let i = 1; i <= spikes; i++) {
    const x = i * step;
    points.push(`${(x - step / 4).toFixed(1)},100`, `${x.toFixed(1)},24`, `${(x + step / 4).toFixed(1)},100`);
  }
  points.push("240,100");
  return <Signal points={points.join(" ")} />;
}

/** One spike, its amplitude scaled to the chosen fee, with a mono readout on
 *  the peak. The readout is the visitor's OWN number, which is the only dollar
 *  figure allowed anywhere before the reveal. */
function PayGraphic({ value, label }: { value: number; label: string }) {
  // Log-ish scale: $15 and $2,000 have to share one 120px box.
  const height = 20 + 60 / (1 + Math.log10(Math.max(1, value) / 15 + 1));
  const peak = Math.max(16, Math.min(84, height));
  return (
    <Signal points={`0,100 80,100 110,${peak.toFixed(0)} 140,100 240,100`}>
      <text
        x="118"
        y={(peak - 8).toFixed(0)}
        fill="var(--loud-text)"
        fontSize="13"
        fontFamily="var(--font-mono), ui-monospace, monospace"
        /* ⚠️ A NUMBER, NOT PROSE — it stays in the SVG and it stays
           left-to-right in every language. `$25` flipping to `25$` in Urdu is
           a defect this repo has already shipped once. React's
           `SVGTextElementAttributes` declares no `dir`, so the direction is
           set as the real CSS property instead of casting the attribute on. */
        style={{ direction: "ltr" }}
      >
        {label}
      </text>
    </Signal>
  );
}

/** The wave train BEFORE the impulse — the run-up. */
const IdeateGraphic = () => (
  <Signal points="0,100 24,92 40,100 62,84 80,100 104,72 120,100 148,44 168,100 240,100" />
);

/**
 * The impulse itself, drawn solid. It is the only leg that survives.
 *
 * ⚠️ ITS LABEL IS REAL HTML, NOT AN SVG `<text>`, AND THAT IS DELIBERATE.
 * "stays yours" is TRANSLATED PROSE, and this page mirrors in Urdu
 * (`dir="rtl" lang="ur"`). SVG `<text>` does not inherit the document's
 * direction the way a DOM node does, does not reflow, is not selectable and is
 * awkward for a screen reader. An HTML caption gets all four for free. The one
 * `<text>` left in this file is {@link PayGraphic}'s money readout, which is a
 * NUMBER that must stay left-to-right in every language.
 */
function FilmGraphic({ label }: { label: string }) {
  return (
    <figure className="m-0 w-full max-w-[420px]">
      <Signal points="0,100 96,100 120,20 144,100 240,100" />
      <figcaption className="mt-2 text-center font-mono text-micro uppercase text-[var(--loud-muted)]">
        {label}
      </figcaption>
    </figure>
  );
}

/** The largest decay lobe: the biggest single bite out of the video. */
const EditGraphic = () => (
  <Signal points="0,100 60,100 78,36 96,100 128,52 156,100 186,76 210,100 240,100" />
);

/** Four small lobes, one per platform. Same hue, four amplitudes: the brand
 *  colours are not tokens in this system and inventing four would be a palette
 *  the guard has never seen. */
const PostGraphic = () => (
  <Signal points="0,100 36,100 48,56 60,100 96,100 108,64 120,100 156,100 168,60 180,100 208,100 218,70 228,100 240,100" />
);

/** How many videos a month this screen's answer describes, as a 0-1 dial. */
function needIntensity(value: number): number {
  return Math.max(0, Math.min(1, value / NEED_SLIDER_MAX));
}

/**
 * The plan chapter's graphic: a BLOCK of impulses, one row per rail, whose
 * density follows the answer. It is the same SIGNAL motif as every screen
 * above it — the point of the chapter is that the same work is now being done
 * by somebody else, so it must not look like a different product.
 *
 * 24 columns is the ceiling on drawn marks, for the same reason
 * {@link VolumeGraphic} caps at 12: past that a diagram becomes a fill.
 */
function NeedGraphic({ value, filled }: { value: number; filled: boolean }) {
  const columns = 24;
  const lit = Math.round(needIntensity(value) * columns);
  const step = 240 / columns;
  return (
    <svg
      viewBox="0 0 240 120"
      role="presentation"
      aria-hidden="true"
      className="h-auto w-full max-w-[420px]"
    >
      <line
        x1="0"
        y1="100"
        x2="240"
        y2="100"
        stroke="var(--loud-hairline)"
        strokeWidth="1"
      />
      {Array.from({ length: columns }, (_, i) => {
        const on = i < lit;
        const x = (i + 0.5) * step;
        // A deterministic height ladder, not Math.random(): a graphic that
        // redraws differently on every keystroke reads as noise, and a random
        // value in render is also a hydration mismatch.
        const h = 20 + ((i * 37) % 56);
        return (
          <line
            key={i}
            x1={x.toFixed(1)}
            y1="100"
            x2={x.toFixed(1)}
            y2={(100 - (on ? h : 6)).toFixed(1)}
            stroke={on && filled ? "var(--loud-link)" : "var(--loud-hairline)"}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            className="transition-[opacity] duration-state ease-state"
          />
        );
      })}
    </svg>
  );
}

/** The one graphic for a screen, chosen by id. */
export function ScreenGraphic({
  screen,
  value,
  payLabel,
  filmLabel,
}: {
  screen: FlowScreen;
  value: number;
  payLabel: string;
  filmLabel: string;
}) {
  switch (screen.id) {
    case "volume":
      return <VolumeGraphic value={value} />;
    case "pay":
      return <PayGraphic value={value} label={payLabel} />;
    case "ideate":
      return <IdeateGraphic />;
    case "film":
      return <FilmGraphic label={filmLabel} />;
    case "edit":
      return <EditGraphic />;
    case "post":
      return <PostGraphic />;
    // The plan chapter. `deals` is drawn UNLIT because a deal count is not a
    // volume — lighting it on the same scale as 300 videos would say "you run
    // almost no deals" to somebody running five.
    case "posted":
    case "edited":
    case "boosted":
      return <NeedGraphic value={value} filled />;
    case "deals":
      return <NeedGraphic value={value} filled={false} />;
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   STATEMENT MOMENT 1 OF 3 — THE BACKGROUND THAT ANSWERS BACK
   ══════════════════════════════════════════════════════════════════════════
   Owner: *"There should be background animations, there should be cool
   graphical stuff that happens."* And the brief's rule: it must *"change
   shape/density/speed as the numbers go up"* — 300 videos a month has to LOOK
   busier than 10.

   THREE LAYERS, THREE RATES, one motif. Rates are 0.1 / 0.3 / 0.7 of a common
   period, expressed as multipliers on `--flow-bg-period` so the whole field
   can be retimed from one place — and so the `prefers-reduced-motion` block in
   app/globals.css can stop all three by stopping one.

   ⛔ TRANSFORM AND OPACITY ONLY. Every layer moves with `translate3d` inside a
   keyframe; nothing here animates a size, a position property or a colour.
   `will-change` is added by the CSS while the field is live and dropped under
   reduced motion, so it never outlives the animation.

   IT IS DECORATION AND IT SAYS NOTHING ON ITS OWN. `aria-hidden`, behind
   everything, and every fact it hints at is stated in real text beside it.
   Its ink is `--loud-hairline` (white 16%), which is the surface's own
   decorative hairline value and is deliberately BELOW text contrast — it must
   never be mistaken for something to read. */
export function FlowBackground({ intensity }: { intensity: number }) {
  // Clamped, because it is fed by user-typed numbers.
  const dial = Math.max(0, Math.min(1, intensity));
  // 8 columns at rest, 40 flat out. The density IS the message.
  const columns = Math.round(8 + dial * 32);
  const step = 100 / columns;
  const layers = [
    { rate: "0.1", opacity: 0.5, height: 34 },
    { rate: "0.3", opacity: 0.75, height: 58 },
    { rate: "0.7", opacity: 1, height: 82 },
  ] as const;

  return (
    <div
      data-flow-field=""
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {layers.map((layer, li) => (
        <svg
          key={layer.rate}
          data-flow-field-layer={layer.rate}
          viewBox="0 0 200 100"
          preserveAspectRatio="none"
          className="absolute inset-y-0 start-0 h-full w-[200%]"
          style={{ opacity: layer.opacity }}
        >
          {Array.from({ length: columns * 2 }, (_, i) => {
            const x = i * step;
            // Deterministic, and different per layer, so the three do not
            // stack into one thick comb.
            const h = (layer.height * (((i * 29 + li * 13) % 100) + 20)) / 120;
            return (
              <line
                key={i}
                x1={x.toFixed(2)}
                y1="100"
                x2={x.toFixed(2)}
                y2={(100 - h).toFixed(2)}
                stroke="var(--loud-hairline)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      ))}
    </div>
  );
}
