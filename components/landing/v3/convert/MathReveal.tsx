"use client";

/**
 * Shot 32 — the math, shown plainly.
 *
 * hours reclaimed -> extra videos/day -> x their lowest base pay -> x 30 days.
 *
 * The chain uses the UNCAPPED figure on purpose: this is what the creator's own
 * time is worth. Each pricing card below then applies its own postsPerDay cap,
 * which is the honest place for the constraint to appear.
 */
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/pricing-display";
import {
  computePersonalizedEarnings,
  DAYS_PER_MONTH,
  type QuestionnaireAnswers,
} from "@/lib/pricing-personalized";
import { OCEAN } from "./palette";

export interface MathRevealProps {
  answers: QuestionnaireAnswers;
  className?: string;
}

function round1(n: number): string {
  return (Math.round(n * 10) / 10).toLocaleString("en-US");
}

export function MathReveal({ answers, className }: MathRevealProps) {
  // "max" only to read a cap we then ignore — every displayed number below is
  // the uncapped one.
  const r = computePersonalizedEarnings("max", answers);
  const extra = r.uncappedExtraVideosPerDay;
  const perDayRevenue = extra * Math.max(0, answers.lowestBasePay);

  const rows: { label: string; value: string; note: string }[] = [
    {
      label: "Time Ripple hands back",
      value: `${round1(r.reclaimedHoursPerDay)} h / day`,
      note: `${answers.videosPerDay} videos x ${
        answers.minutesIdeating + answers.minutesEditing + answers.minutesWarmupPosting
      } min of ideating, editing, warmup + posting`,
    },
    {
      label: "Extra videos that buys",
      value: `${round1(extra)} / day`,
      note: `filming is the only cost left — ${answers.minutesFilming} min a video`,
    },
    {
      label: "x your lowest base pay",
      value: formatUSD(perDayRevenue),
      note: `${round1(extra)} videos x ${formatUSD(answers.lowestBasePay)}, every day`,
    },
    {
      label: `x ${DAYS_PER_MONTH} days`,
      value: formatUSD(perDayRevenue * DAYS_PER_MONTH),
      note: "extra revenue a month, on top of what you already make",
    },
  ];

  return (
    <div
      className={cn(
        "mx-auto w-full max-w-3xl motion-safe:animate-in motion-safe:fade-in motion-safe:duration-700",
        className,
      )}
    >
      <h3 className="text-center text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        Here is the arithmetic
      </h3>
      <p
        className="mt-2 text-center text-sm"
        style={{ color: "rgba(255,255,255,0.5)" }}
      >
        No projections. Just your numbers, multiplied.
      </p>

      <div className="mt-8 overflow-hidden rounded-2xl border border-white/10">
        {rows.map((row, i) => (
          <div
            key={row.label}
            className={cn(
              "flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-4 sm:px-7",
              i > 0 && "border-t border-white/10",
            )}
            style={{
              background: i === rows.length - 1 ? "rgba(126,200,232,0.08)" : OCEAN.surface,
            }}
          >
            <span className="w-full text-sm text-white/60 sm:w-auto sm:flex-1">
              {row.label}
            </span>
            <span
              className={cn(
                "font-semibold tabular-nums",
                i === rows.length - 1 ? "text-3xl sm:text-4xl" : "text-xl",
              )}
              style={{ color: i === rows.length - 1 ? OCEAN.accent : "#ffffff" }}
            >
              {row.value}
            </span>
            <span className="w-full text-xs text-white/45">{row.note}</span>
          </div>
        ))}
      </div>

      <p className="mt-4 text-center text-xs leading-relaxed text-white/45">
        Your plan&rsquo;s daily post limit is what actually caps this. Each card
        below shows the figure that plan can really reach.
      </p>
    </div>
  );
}

export default MathReveal;
