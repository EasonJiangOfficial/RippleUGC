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
  /* ⬅️ THE "posted" SCREEN IS DELETED (2026-09-04), AND IT IS THE SAME FIX AS
     THE ONE ABOVE. Owner, on the two needs questions: *"why are there 2 steps
     with this when it's suppoesd to be just 1, boosting postina and warmup come
     hand and hand"*, and, reading his own result: *"initially in the form I
     said I can make 10 but its saying 5 without ripple? this is a bug"*.

     It asked the volume a SECOND time, nine screens after screen one asked it,
     and it opened on `NEED_DEFAULTS.posted` (5 a day x 30). Leaving that slider
     alone — which is the whole "Next, Next, Next is a complete run" property —
     told the recommender 150 a month while screen one had been told 300. The
     answer is `derivePosted` in ./recommend: one volume, theirs.

     ⚠️ `NeedKey` STILL CARRIES "posted" and `parseNeeds` still reads it, so an
     answer set stored before today parses unchanged; `recommendPlan` simply
     overwrites the field from the earnings half. ⛔ Do not delete it from the
     shape — that would make every stored payload corrupt and re-run the form. */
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

/** The result chapter starts on the screen after the last question. */
export const REVEAL_STEP = FLOW_SCREENS.length;

/**
 * ⛳ THE RESULT IS THREE BEATS, NOT ONE SCREEN (2026-09-04).
 *
 * Owner, on the reveal's top-right "See what each plan gets you" button:
 * *"Why is there a button to go to the prices of the plans when, legit, the
 * pricing cards are right under the thing? Either make it a separate page or a
 * separate step after the conclusion where the pricing cards reveal
 * themselves, or just remove these buttons or replace them somewhere else"*.
 *
 * The second option was taken, and it settles the button by making it
 * unnecessary: the cards ARE the step after the conclusion, so there is
 * nothing left to shortcut to. The chapter reads
 *
 *   jump   the realisation — how many more videos, in their own numbers
 *   plan   the one plan that covers it, its price, and what boosting and
 *          credits actually mean
 *   cards  all three plans, with the billing toggle
 *
 * and each is reached with the same water move as every question
 * (./water.ts), so the result is paced like the rest of the form instead of
 * arriving as one long page.
 *
 * ⚠️ THE THIRD BEAT IS SURFACE-DEPENDENT AND `EarningsFlow` DECIDES, NOT THIS
 * CONSTANT. `/pricing/decide` owns its own card view and passes `onExit`; it
 * stops at `plan` and hands over. The landing passes its cards in and gets all
 * three. See `EarningsFlow`'s `resultBeats`.
 */
export const RESULT_BEATS = ["jump", "plan", "cards"] as const;
export type ResultBeat = (typeof RESULT_BEATS)[number];

/** Every screen the LANDING shows: ten questions and the three result beats. */
export const TOTAL_SCREENS = FLOW_SCREENS.length + RESULT_BEATS.length;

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
   ⬅️ THE GRAPHICS ARE GONE (2026-09-04), AND SO IS THE AMBIENT FIELD
   ══════════════════════════════════════════════════════════════════════════
   Owner, on the typeform: *"For this typeform can you get rid of these weird
   graphs? Also have cool transition animations once you continue to the next
   question. You could have big water droplets coming down, ripple effects, or
   any wave effects."*

   WHAT WENT, in one pass, because they were one idea:
     · `Signal` and the eight per-screen traces built on it (`VolumeGraphic`,
       `PayGraphic`, `IdeateGraphic`, `FilmGraphic`, `EditGraphic`,
       `PostGraphic`, `NeedGraphic`) and the `ScreenGraphic` switch over them —
       the "weird graphs" themselves, drawn in the right-hand five columns of
       every question screen.
     · `FlowBackground`, the static comb-line field. It existed ONLY as the
       no-canvas fallback for the three ambience directions
       (components/pricing/flow/directions/), which went in the same commit, so
       it had no caller left.

   ⛔ NOTHING REPLACED THEM IN THE COLUMN. The transition IS the graphic now: it
   plays on the whole stage between questions rather than sitting beside one.
   See ./water.ts and ./WaterTransition.tsx.

   ⚠️ THE QUESTION SCREENS LOST NO INFORMATION. Every graphic was `aria-hidden`
   decoration, and each was hidden outright whenever the on-screen keyboard was
   up — so a phone visitor with the keyboard open has been seeing the screens in
   exactly the shape they now take everywhere.
   ══════════════════════════════════════════════════════════════════════════ */
