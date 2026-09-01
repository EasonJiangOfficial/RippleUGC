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
 *
 * ═══ EVERY SENTENCE COMES FROM THE `landing` CATALOGUE ═════════════════════
 * `app/page.tsx` mounts `EditorLocaleProvider persist={false}`, so this flow
 * renders in the visitor's language. `/pricing` mounts NO provider, and that
 * is deliberate: `useEditorT` falls back to English outside one, so that page
 * renders exactly as it did before this extraction.
 *
 * ⚠️ SENTENCES ARE WHOLE KEYS, NOT SPANS. The reveal used to split each
 * sentence across five JSX children so it could put `.nums` on the numbers;
 * that hands a translator "videos over" as its own string, which no language
 * but English can order. Each sentence is now one `{token}`-bearing key and
 * the whole paragraph carries `.nums`. That also keeps money upright in Urdu:
 * `translate()` bidi-isolates each substituted value, which a raw `$` sitting
 * beside a `{value}` in JSX would never get.
 */
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, RotateCcw } from "lucide-react";

import {
  AUTOMATED_CAPABILITIES,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  INPUT_LIMITS,
  VIDEO_LEGS,
  computeEarningsFlow,
  formatHours,
  formatMoney,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/**
 * The question steps, in order. The reveal is index `STEP_IDS.length`.
 *
 * ⬅️ THE QUESTION AND HINT TEXT LEFT THIS ARRAY. They are now
 * `flow.question.<id>` / `flow.hint.<id>` in the landing catalogue, so the id
 * is the only thing an English literal was ever needed for.
 */
const STEP_IDS = ["volume", "pay", "time"] as const;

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
  const t = useEditorT("landing");
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<EarningsFlowInput>(FLOW_DEFAULTS);

  const result = useMemo(() => computeEarningsFlow(answers), [answers]);
  const isReveal = step === STEP_IDS.length;
  const totalSteps = STEP_IDS.length + 1;

  /**
   * The four leg labels, by key.
   *
   * ⚠️ IT IS A FUNCTION, NOT `label={t(`flow.leg.${leg}`)}` INLINE. The
   * repo's extraction scanner walks the initializer of every copy-bearing JSX
   * attribute looking for string literals, and a TEMPLATE HEAD inside one
   * reads to it as hard-coded English even when it is only building a key.
   * Hoisting the call out of the attribute keeps the guard honest instead of
   * teaching it an exception.
   */
  const legLabel = (leg: VideoLeg) => t(`flow.leg.${leg}`);

  /**
   * The catalogue key for one AUTOMATED_CAPABILITIES chip. Keyed by the LEG it
   * removes, because the labels themselves live in lib/landing/earnings-flow.ts
   * (which this component does not own) and `leg` is the stable identity.
   *
   * ⚠️ `film` IS IN THIS MAP ONLY BECAUSE THE TYPE SAYS IT COULD BE. Filming
   * is the one leg Ripple never automates — that is the component's whole
   * argument — so `AUTOMATED_CAPABILITIES` never carries it and this branch is
   * unreachable with today's data. It points at the existing `flow.leg.film`
   * string rather than at an invented capability key, so nothing has to be
   * translated for a chip that does not exist.
   */
  const capabilityLabel = (leg: VideoLeg | null) =>
    leg === null
      ? t("flow.capability.warmup")
      : leg === "film"
        ? legLabel(leg)
        : t(`flow.capability.${leg}`);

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
          {t("flow.step", { n: step + 1, total: totalSteps })}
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
              {t(`flow.question.${STEP_IDS[step]}`)}
            </h3>
            <p className="mt-2 text-body-sm text-themed-dim">
              {t(`flow.hint.${STEP_IDS[step]}`)}
            </p>

            <div className="mt-7">
              {STEP_IDS[step] === "volume" && (
                <NumberField
                  id="flow-videos-per-day"
                  label={t("flow.field.videosPerDay")}
                  suffix={t("flow.field.videosPerDay.suffix", {
                    count: result.videosPerMonth,
                  })}
                  value={answers.videosPerDay}
                  min={INPUT_LIMITS.videosPerDay.min}
                  max={INPUT_LIMITS.videosPerDay.max}
                  onChange={(n) =>
                    setAnswers((a) => ({ ...a, videosPerDay: n }))
                  }
                />
              )}

              {/* i18n-exempt: `prefix="$"` below is a bare currency symbol —
                  the same glyph in every language this page ships, and the
                  field it marks holds the visitor's OWN number. */}
              {STEP_IDS[step] === "pay" && (
                <NumberField
                  id="flow-base-pay"
                  label={t("flow.field.basePay")}
                  prefix="$"
                  value={answers.basePayPerVideo}
                  min={INPUT_LIMITS.basePayPerVideo.min}
                  max={INPUT_LIMITS.basePayPerVideo.max}
                  onChange={(n) =>
                    setAnswers((a) => ({ ...a, basePayPerVideo: n }))
                  }
                />
              )}

              {STEP_IDS[step] === "time" && (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                  {VIDEO_LEGS.map((leg) => (
                    <NumberField
                      key={leg}
                      id={`flow-minutes-${leg}`}
                      label={legLabel(leg)}
                      suffix={t("flow.field.minutes.suffix")}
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
              {t("flow.reveal.heading")}
            </h3>
            <p className="nums mt-2 text-body-sm text-themed-dim">
              {t("flow.reveal.summary", {
                videos: result.videosPerMonth,
                days: DAYS_PER_MONTH,
                pay: formatMoney(result.input.basePayPerVideo),
              })}
            </p>

            {/* ── The instrument panel: the number the flow was for. On
                --loud, the display surface that holds its fill in both
                themes. ── */}
            <div className="mt-6 bg-[var(--loud)] px-5 py-7 text-center md:px-8">
              <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
                {t("flow.earn.label")}
              </p>
              <p className="nums mt-2 text-5xl font-extrabold leading-none tracking-tight text-[var(--loud-text)] md:text-6xl">
                {formatMoney(result.monthlyBasePay)}
              </p>
              <p className="nums mt-3 border-t border-[var(--loud-hairline)] pt-3 font-mono text-micro uppercase leading-relaxed text-[var(--loud-muted)]">
                {t("flow.earn.footnote", {
                  hours: formatHours(result.hoursPerMonthToday),
                  minutes: result.minutesPerVideoToday,
                })}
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
                  {capabilityLabel(cap.leg)}
                  <span className="nums text-themed-dim">
                    {cap.leg
                      ? t("flow.capability.saved", {
                          minutes: result.input.minutesPerLeg[cap.leg],
                        })
                      : t("flow.capability.included")}
                  </span>
                </li>
              ))}
            </ul>
            <p className="nums mt-3 text-body-sm text-themed-dim">
              {t("flow.filming", {
                minutes: result.minutesPerVideoWithRipple,
              })}
            </p>

            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className={STAT_CELL}>
                <p className="nums text-heading-2 leading-none text-themed">
                  {formatHours(result.hoursSavedPerMonth)}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  {t("flow.stat.hoursBack")}
                </p>
              </div>
              <div className={STAT_CELL}>
                <p className="nums text-heading-2 leading-none text-themed">
                  {result.extraVideosPerMonth}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  {t("flow.stat.moreVideos")}
                </p>
              </div>
              <div className={STAT_CELL}>
                <p className="nums text-heading-2 leading-none text-[var(--color-success)]">
                  {formatMoney(result.totalMonthlyEarnings)}
                </p>
                <p className="mt-1.5 text-body-sm text-themed-muted">
                  {t("flow.stat.allIn")}
                </p>
              </div>
            </div>

            <p className="nums mt-4 border-t border-[var(--hairline)] pt-4 font-mono text-micro uppercase leading-relaxed text-themed-dim">
              {t("flow.reconciliation", {
                today: formatHours(result.hoursPerMonthToday),
                withRipple: formatHours(result.hoursPerMonthWithRipple),
                saved: formatHours(result.hoursSavedPerMonth),
                minutesToday: result.minutesPerVideoToday,
                minutesWithRipple: result.minutesPerVideoWithRipple,
              })}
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
          {t("flow.back")}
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
            {t("flow.startOver")}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(STEP_IDS.length, s + 1))}
            className={PRIMARY_BUTTON}
          >
            {step === STEP_IDS.length - 1
              ? t("flow.seeResult")
              : t("flow.next")}
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
