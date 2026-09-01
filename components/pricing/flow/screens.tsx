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

export type ScreenId = "volume" | "pay" | VideoLeg;

/** Which field of the answer set a screen writes. */
export type ScreenField =
  | { kind: "videosPerDay" }
  | { kind: "basePayPerVideo" }
  | { kind: "leg"; leg: VideoLeg };

export interface FlowScreen {
  id: ScreenId;
  field: ScreenField;
  /** `landing` catalogue key for the question sentence. TYPED, so a screen
   *  cannot point at a key nobody wrote — the catalogue is the contract. */
  questionKey: MessageKey<"landing">;
  /** `landing` catalogue key for the hint under it. */
  hintKey: MessageKey<"landing">;
  /** Preset answers, as chips. See the docblock — these are DERIVED copy. */
  chips: readonly number[];
  min: number;
  max: number;
  /** `$` before the value (pay) or `min` after it (the four legs). */
  prefix?: "$";
  suffixKey?: MessageKey<"landing">;
  /** Screens 3–6 carry the "How long does one video actually take you?" bar. */
  inTimeChapter: boolean;
}

const MIN = INPUT_LIMITS.minutesPerLeg;

export const FLOW_SCREENS: readonly FlowScreen[] = [
  {
    id: "volume",
    field: { kind: "videosPerDay" },
    questionKey: "flow.question.volume",
    hintKey: "flow.hint.volume",
    chips: [1, 3, 5, 10],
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
    min: MIN.min,
    max: MIN.max,
    suffixKey: "flow.field.minutes.suffix",
    inTimeChapter: true,
  },
];

/** The reveal is the screen after the last question. */
export const REVEAL_STEP = FLOW_SCREENS.length;
export const TOTAL_SCREENS = FLOW_SCREENS.length + 1;

/** Read one screen's current answer out of the answer set. */
export function readField(
  answers: EarningsFlowInput,
  field: ScreenField,
): number {
  switch (field.kind) {
    case "videosPerDay":
      return answers.videosPerDay;
    case "basePayPerVideo":
      return answers.basePayPerVideo;
    case "leg":
      return answers.minutesPerLeg[field.leg];
  }
}

/** Write one screen's answer, returning a new answer set. */
export function writeField(
  answers: EarningsFlowInput,
  field: ScreenField,
  value: number,
): EarningsFlowInput {
  switch (field.kind) {
    case "videosPerDay":
      return { ...answers, videosPerDay: value };
    case "basePayPerVideo":
      return { ...answers, basePayPerVideo: value };
    case "leg":
      return {
        ...answers,
        minutesPerLeg: { ...answers.minutesPerLeg, [field.leg]: value },
      };
  }
}

/** The default answer for a screen — the chip that is checked on entry. */
export function defaultFor(field: ScreenField): number {
  return readField(FLOW_DEFAULTS, field);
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
  }
}
