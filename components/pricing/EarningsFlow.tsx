"use client";

/**
 * THE EARNINGS FLOW — a step-by-step questionnaire, not a slider panel.
 *
 * Owner, rejecting the slider widget this replaces: *"I told you to build out a
 * flow where people answer questions and stuff about how much time they're
 * spending per video … I don't like how you have it like a two-section thing
 * here. This makes no sense. I told you to build a flow not to build another
 * section that doesn't make sense."*
 *
 * ═══ THREE RULES THIS COMPONENT EXISTS TO KEEP ═════════════════════════════
 * 1. IT IS A FLOW. One question per step, a progress rail, Back/Next. The
 *    outcome exists only on the last step; there is no live headline updating
 *    beside the controls, because that turns a flow back into a widget.
 * 2. NO PRICE, ANYWHERE, BEFORE THE REVEAL. Not a plan name, not a dollar
 *    figure for RippleUGC, not the word "credits". The owner asked for the
 *    price to come AFTER the flow and this is the requirement that is easiest
 *    to regress; a test asserts every pre-reveal step's rendered text against
 *    it. The only dollars on a question step are the visitor's OWN base pay.
 * 3. EVERY NUMBER COMES FROM lib/landing/earnings-flow.ts. No arithmetic in
 *    JSX, no magic minutes, no second month length.
 *
 * Defaults are pre-filled, so "Next, Next, Next" is a complete run.
 */
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, RotateCcw } from "lucide-react";

import {
  AUTOMATED_CAPABILITIES,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  INPUT_LIMITS,
  computeEarningsFlow,
  formatHours,
  formatMoney,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";

/** The question steps, in order. The reveal is index `STEPS.length`. */
const STEPS = [
  {
    id: "volume",
    question: "How many videos do you make in a day?",
    hint: "Across every brand you work with.",
  },
  {
    id: "pay",
    question: "What's your base pay per video?",
    hint: "The flat fee a brand pays you for one video, before any bonuses.",
  },
  {
    id: "time",
    question: "How long does one video actually take you?",
    hint: "Minutes on each step, start to finish.",
  },
] as const;

const LEG_LABELS: Record<VideoLeg, string> = {
  ideate: "Ideating it",
  film: "Filming it",
  edit: "Editing it",
  post: "Posting it",
};

const FIELD =
  "w-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-3 text-mono-data nums text-themed outline-none transition-colors duration-state ease-state focus:border-[var(--color-primary)]";
const NAV_BUTTON =
  "inline-flex items-center gap-2 border border-[var(--border-strong)] px-4 py-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-themed-muted";
const PRIMARY_BUTTON =
  "inline-flex items-center gap-2 bg-[var(--accent-fill)] px-5 py-2.5 text-control text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]";
const STAT_CELL =
  "border border-[var(--hairline)] bg-[var(--surface)] px-4 py-4 text-center";

function NumberField({
  id,
  label,
  suffix,
  prefix,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  suffix?: string;
  prefix?: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-control text-themed-muted">
        {label}
      </label>
      {/* max-w capped: a single number field stretched to a 1440px container
          reads as a textarea and puts the value miles from its own label. */}
      <div className="mt-2 flex max-w-[16rem] items-center gap-2">
        {prefix ? (
          <span className="text-mono-data text-themed-dim">{prefix}</span>
        ) : null}
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className={FIELD}
        />
        {suffix ? (
          <span className="shrink-0 text-body-sm text-themed-dim">
            {suffix}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function EarningsFlow() {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<EarningsFlowInput>(FLOW_DEFAULTS);

  const result = useMemo(() => computeEarningsFlow(answers), [answers]);
  const isReveal = step === STEPS.length;
  const totalSteps = STEPS.length + 1;

  const setLeg = (leg: VideoLeg, minutes: number) =>
    setAnswers((a) => ({
      ...a,
      minutesPerLeg: { ...a.minutesPerLeg, [leg]: minutes },
    }));

  return (
    <section
      aria-labelledby="earnings-flow-heading"
      className="mx-auto max-w-3xl border border-[var(--border-strong)] bg-[var(--surface)]"
    >
      {/* ── Progress rail. A flow has to LOOK like a flow before it reads as
          one, and this is the only thing on screen that says how far in you
          are. Segments, not a percentage bar: the steps are discrete. ── */}
      <div className="flex items-center gap-3 border-b border-[var(--hairline)] px-5 py-3 md:px-8">
        <p
          className="nums shrink-0 font-mono text-micro uppercase text-themed-dim"
          aria-live="polite"
        >
          Step {step + 1} of {totalSteps}
        </p>
        <div className="flex flex-1 gap-1" aria-hidden="true">
          {Array.from({ length: totalSteps }, (_, i) => (
            <div
              key={i}
              className={`h-0.5 flex-1 ${
                i <= step
                  ? "bg-[var(--color-primary)]"
                  : "bg-[var(--hairline)]"
              }`}
            />
          ))}
        </div>
      </div>

      <div className="px-5 py-7 md:px-8 md:py-9">
        {!isReveal && (
          <>
            <h3
              id="earnings-flow-heading"
              className="text-heading-2 text-themed [text-wrap:balance]"
            >
              {STEPS[step].question}
            </h3>
            <p className="mt-2 text-body-sm text-themed-dim">
              {STEPS[step].hint}
            </p>

            <div className="mt-7">
              {STEPS[step].id === "volume" && (
                <NumberField
                  id="flow-videos-per-day"
                  label="Videos per day"
                  suffix={`= ${result.videosPerMonth} a month`}
                  value={answers.videosPerDay}
                  min={INPUT_LIMITS.videosPerDay.min}
                  max={INPUT_LIMITS.videosPerDay.max}
                  onChange={(n) =>
                    setAnswers((a) => ({ ...a, videosPerDay: n }))
                  }
                />
              )}

              {STEPS[step].id === "pay" && (
                <NumberField
                  id="flow-base-pay"
                  label="Base pay per video"
                  prefix="$"
                  value={answers.basePayPerVideo}
                  min={INPUT_LIMITS.basePayPerVideo.min}
                  max={INPUT_LIMITS.basePayPerVideo.max}
                  onChange={(n) =>
                    setAnswers((a) => ({ ...a, basePayPerVideo: n }))
                  }
                />
              )}

              {STEPS[step].id === "time" && (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                  {(Object.keys(LEG_LABELS) as VideoLeg[]).map((leg) => (
                    <NumberField
                      key={leg}
                      id={`flow-minutes-${leg}`}
                      label={LEG_LABELS[leg]}
                      suffix="min"
                      value={answers.minutesPerLeg[leg]}
                      min={INPUT_LIMITS.minutesPerLeg.min}
                      max={INPUT_LIMITS.minutesPerLeg.max}
                      onChange={(n) => setLeg(leg, n)}
                    />
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {isReveal && (
          <div>
            <h3
              id="earnings-flow-heading"
              className="text-heading-2 text-themed [text-wrap:balance]"
            >
              Here&apos;s your month.
            </h3>
            <p className="mt-2 text-body-sm text-themed-dim">
              <span className="nums">{result.videosPerMonth}</span> videos over{" "}
              <span className="nums">{DAYS_PER_MONTH}</span> days, at{" "}
              <span className="nums">
                {formatMoney(result.input.basePayPerVideo)}
              </span>{" "}
              base pay each.
            </p>

            {/* ── The instrument panel: the number the flow was for. On
                --loud, the display surface that holds its fill in both
                themes. ── */}
            <div className="mt-6 bg-[var(--loud)] px-5 py-7 text-center md:px-8">
              <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
                You earn today
              </p>
              <p className="nums mt-2 text-5xl font-extrabold leading-none tracking-tight text-[var(--loud-text)] md:text-6xl">
                {formatMoney(result.monthlyBasePay)}
              </p>
              <p className="mt-3 border-t border-[var(--loud-hairline)] pt-3 font-mono text-micro uppercase leading-relaxed text-[var(--loud-muted)]">
                for{" "}
                <span className="nums">
                  {formatHours(result.hoursPerMonthToday)}
                </span>{" "}
                hours of work &mdash;{" "}
                <span className="nums">{result.minutesPerVideoToday}</span> min
                a video
              </p>
            </div>

            {/* ── What Ripple takes off the pile, named leg by leg so the
                number below is traceable to the thing that produced it. ── */}
            <ul className="mt-6 flex flex-wrap gap-2">
              {AUTOMATED_CAPABILITIES.map((cap) => (
                <li
                  key={cap.label}
                  className="inline-flex items-center gap-1.5 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-2.5 py-1.5 text-body-sm text-themed-muted"
                >
                  <Check
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
                    aria-hidden="true"
                  />
                  {cap.label}
                  <span className="nums text-themed-dim">
                    {cap.leg
                      ? `−${result.input.minutesPerLeg[cap.leg]} min`
                      : "included"}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-body-sm text-themed-dim">
              Filming stays yours &mdash;{" "}
              <span className="nums">{result.minutesPerVideoWithRipple}</span>{" "}
              minutes a video. Auto-warm-up saves you no time because nobody
              was doing it by hand; it&apos;s a thing you get, not a thing you
              stop doing.
            </p>

            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className={STAT_CELL}>
                <p className="nums text-3xl font-bold leading-none text-themed">
                  {formatHours(result.hoursSavedPerMonth)}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  hours back / month
                </p>
              </div>
              <div className={STAT_CELL}>
                <p className="nums text-3xl font-bold leading-none text-themed">
                  {result.extraVideosPerMonth}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  more videos you could make
                </p>
              </div>
              <div className={STAT_CELL}>
                <p className="nums text-3xl font-bold leading-none text-[var(--color-success)]">
                  {formatMoney(result.totalMonthlyEarnings)}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  a month, all in
                </p>
              </div>
            </div>

            <p className="mt-4 border-t border-[var(--hairline)] pt-4 font-mono text-micro uppercase leading-relaxed text-themed-dim">
              {formatHours(result.hoursPerMonthToday)} hrs &rarr;{" "}
              {formatHours(result.hoursPerMonthWithRipple)} hrs. The reclaimed{" "}
              {formatHours(result.hoursSavedPerMonth)} hrs are valued at your
              own pace today &mdash; {result.minutesPerVideoToday} min a video,
              not the {result.minutesPerVideoWithRipple} Ripple leaves you. You
              still need the campaigns to fill them.
            </p>
          </div>
        )}
      </div>

      {/* ── Navigation ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--hairline)] bg-[var(--surface-secondary)] px-5 py-4 md:px-8">
        <button
          type="button"
          onClick={() => setStep((s) => Math.max(0, s - 1))}
          disabled={step === 0}
          className={NAV_BUTTON}
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Back
        </button>

        {isReveal ? (
          <button
            type="button"
            onClick={() => {
              setAnswers(FLOW_DEFAULTS);
              setStep(0);
            }}
            className={NAV_BUTTON}
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Start over
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(STEPS.length, s + 1))}
            className={PRIMARY_BUTTON}
          >
            {step === STEPS.length - 1 ? "See what you'd make" : "Next"}
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
