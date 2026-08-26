"use client";

/**
 * Shot 31 — "Is Ripple For You".
 *
 * ONE QUESTION AT A TIME (owner LOCKED DECISION). A question is revealed only
 * once the one before it is answered; answered questions collapse into compact
 * rows above that you can click to edit. Enter advances, Shift+Enter / the Back
 * link goes back.
 *
 * Every per-video time answer is shown converted to hours-per-day live, because
 * "15 minutes" does not feel like anything until it is "30 minutes a day".
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  formatHoursPerDay,
  type QuestionnaireAnswers,
} from "@/lib/pricing-personalized";
import { OCEAN } from "./palette";

type QuestionKey = keyof QuestionnaireAnswers;

interface Question {
  key: QuestionKey;
  prompt: string;
  /** Shown inside the input, before the number. */
  prefix?: string;
  /** Shown inside the input, after the number. */
  suffix: string;
  hint?: string;
  /** Per-video minutes questions get the live hours/day readout. */
  perVideoMinutes?: boolean;
  step?: number;
}

export const QUESTIONS: readonly Question[] = [
  {
    key: "videosPerDay",
    prompt: "How many videos a day are you making for UGC?",
    suffix: "videos / day",
    hint: "Everything below is per video, so this is the number it all multiplies by.",
    step: 1,
  },
  {
    key: "lowestBasePay",
    prompt: "How much is each base pay?",
    prefix: "$",
    suffix: "per video",
    hint: "Use your LOWEST rate. The math below stays deliberately conservative.",
    step: 5,
  },
  {
    key: "minutesIdeating",
    prompt: "How much time are you spending ideating?",
    suffix: "min / video",
    perVideoMinutes: true,
    hint: "Ripple takes this to zero.",
  },
  {
    key: "minutesFilming",
    prompt: "How much time are you spending filming?",
    suffix: "min / video",
    perVideoMinutes: true,
    hint: "This one stays yours. You still have to shoot it.",
  },
  {
    key: "minutesEditing",
    prompt: "How much time are you spending editing?",
    suffix: "min / video",
    perVideoMinutes: true,
    hint: "Ripple takes this to zero.",
  },
  {
    key: "minutesWarmupPosting",
    prompt:
      "How much time are you spending warming up + posting across your social media platforms?",
    suffix: "min / video",
    perVideoMinutes: true,
    hint: "Ripple takes this to zero.",
  },
] as const;

export interface QuestionnaireProps {
  answers: QuestionnaireAnswers;
  onChange: (next: QuestionnaireAnswers) => void;
  /** Fires once the last question is answered. */
  onComplete?: () => void;
  className?: string;
}

export function Questionnaire({
  answers,
  onChange,
  onComplete,
  className,
}: QuestionnaireProps) {
  // `revealed` = how many questions exist on screen. Starts at 1.
  const [revealed, setRevealed] = useState(1);
  const [active, setActive] = useState(0);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const mounted = useRef(false);

  useEffect(() => {
    // Don't steal focus on first paint — the section may be far below the fold.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    inputs.current[active]?.focus();
    inputs.current[active]?.select();
  }, [active]);

  const advance = useCallback(
    (index: number) => {
      if (index >= QUESTIONS.length - 1) {
        setRevealed(QUESTIONS.length);
        onComplete?.();
        return;
      }
      setRevealed((r) => Math.max(r, index + 2));
      setActive(index + 1);
    },
    [onComplete],
  );

  const set = (key: QuestionKey, raw: string) => {
    const value = raw === "" ? 0 : Number(raw);
    if (!Number.isFinite(value)) return;
    onChange({ ...answers, [key]: Math.max(0, value) });
  };

  const videosPerDay = answers.videosPerDay;

  return (
    <div className={cn("mx-auto w-full max-w-2xl", className)}>
      <h2 className="text-center text-4xl font-semibold tracking-tight text-white sm:text-5xl">
        Is Ripple For You
      </h2>
      <p
        className="mt-3 text-center text-sm sm:text-base"
        style={{ color: "rgba(255,255,255,0.55)" }}
      >
        Six questions. Real numbers, yours — not ours.
      </p>

      <ol className="mt-10 space-y-3">
        {QUESTIONS.slice(0, revealed).map((q, i) => {
          const isActive = i === active;
          const value = answers[q.key];
          const perDay = q.perVideoMinutes ? value * videosPerDay : 0;

          if (!isActive) {
            return (
              <li key={q.key}>
                <button
                  type="button"
                  onClick={() => setActive(i)}
                  className="flex w-full items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left transition-colors hover:border-white/25 hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2"
                  style={{ ["--tw-ring-color" as string]: OCEAN.accent }}
                >
                  <span className="min-w-0 truncate text-sm text-white/50">
                    <span className="mr-2 tabular-nums text-white/30">
                      {i + 1}
                    </span>
                    {q.prompt}
                  </span>
                  <span
                    className="shrink-0 text-sm font-semibold tabular-nums"
                    style={{ color: OCEAN.accent }}
                  >
                    {q.prefix}
                    {value}
                    <span className="ml-1 font-normal text-white/50">
                      {q.suffix}
                    </span>
                  </span>
                </button>
              </li>
            );
          }

          return (
            <li
              key={q.key}
              className="rounded-2xl border p-5 sm:p-7 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-500"
              style={{
                borderColor: "rgba(126,200,232,0.35)",
                background: OCEAN.surface,
                boxShadow: "0 0 0 1px rgba(126,200,232,0.06), 0 24px 60px -30px rgba(0,0,0,0.9)",
              }}
            >
              <div className="flex items-baseline gap-3">
                <span
                  className="text-xs font-semibold tabular-nums"
                  style={{ color: OCEAN.accent }}
                >
                  {String(i + 1).padStart(2, "0")}
                </span>
                <label
                  htmlFor={`q-${q.key}`}
                  className="text-lg font-medium leading-snug text-white sm:text-xl"
                >
                  {q.prompt}
                </label>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
                {q.prefix && (
                  <span className="text-2xl font-semibold text-white/50">
                    {q.prefix}
                  </span>
                )}
                <input
                  id={`q-${q.key}`}
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={q.step ?? 1}
                  value={String(value)}
                  onChange={(e) => set(q.key, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (e.shiftKey) setActive(Math.max(0, i - 1));
                    else advance(i);
                  }}
                  className="w-32 rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-2xl font-semibold tabular-nums text-white outline-none transition-colors focus:border-transparent focus:ring-2"
                  style={{ ["--tw-ring-color" as string]: OCEAN.accent }}
                />
                <span className="text-sm text-white/45">{q.suffix}</span>

                {q.perVideoMinutes && (
                  <span
                    className="ml-auto rounded-full px-3 py-1 text-xs font-medium tabular-nums"
                    style={{
                      color: OCEAN.accent,
                      background: "rgba(126,200,232,0.10)",
                    }}
                    aria-live="polite"
                  >
                    = {formatHoursPerDay(perDay)}
                  </span>
                )}
              </div>

              {q.hint && (
                <p className="mt-4 text-xs leading-relaxed text-white/50">
                  {q.hint}
                </p>
              )}

              <div className="mt-5 flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => advance(i)}
                  className="rounded-lg px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                  style={{
                    background: OCEAN.accent,
                    color: OCEAN.bg,
                    ["--tw-ring-color" as string]: OCEAN.accent,
                    ["--tw-ring-offset-color" as string]: OCEAN.bg,
                  }}
                >
                  {i === QUESTIONS.length - 1 ? "Show me the math" : "Next"}
                </button>
                <span className="text-xs text-white/30">
                  press <kbd className="font-sans text-white/50">Enter</kbd>
                </span>
                {i > 0 && (
                  <button
                    type="button"
                    onClick={() => setActive(i - 1)}
                    className="ml-auto text-xs text-white/50 underline-offset-4 transition-colors hover:text-white/70 hover:underline"
                  >
                    Back
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default Questionnaire;
