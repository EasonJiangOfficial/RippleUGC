import {
  computePlanEarnings,
  formatUSD,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  formatHours,
} from "@/lib/pricing-display";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { DepthNumeral, type NumeralFormat } from "./DepthNumeral";

/**
 * S5 - DEPTH: the honest numbers. Three numerals computed at render time
 * from the SAME constants the live pricing page uses. No invented stats.
 * Each numeral counts up on first in-view (DepthNumeral, spring motion
 * value); reduced motion and no-JS get the final values immediately.
 */
export function DepthSection() {
  const max = computePlanEarnings("max");

  const figures: Array<{
    value: number;
    text: string;
    format: NumeralFormat;
    caption: string;
    indent: string;
  }> = [
    {
      value: max.hoursSavedPerMonth,
      text: formatHours(max.hoursSavedPerMonth),
      format: "int",
      caption: `hours handed back each month on Max: ${max.videosPerDay} videos/day x ${max.minutesSavedPerVideo} min automated x ${DAYS_PER_MONTH} days`,
      indent: "",
    },
    {
      value: max.monthlyEarnings,
      text: formatUSD(max.monthlyEarnings),
      format: "usd",
      caption: `potential extra income: ~${max.extraVideosPerMonth} more videos made in the reclaimed time, at ${formatUSD(FLOW_DEFAULTS.basePayPerVideo)} base pay each`,
      indent: "md:pl-[18%]",
    },
    {
      value: PLAN_LIMITS.max.postsPerDay,
      text: String(PLAN_LIMITS.max.postsPerDay),
      format: "int",
      caption: "posts per day on Max. the number we market is the number we enforce",
      indent: "md:pl-[36%]",
    },
  ];

  return (
    <section aria-label="The numbers behind the pitch" className="py-32 md:py-48">
      <div className="mx-auto w-full max-w-[1240px] px-5 md:px-10">
        <h2 className="fable-display text-3xl font-bold tracking-tight text-[#EEF2F7] md:text-4xl">
          The math, not the pitch.
        </h2>

        <div className="mt-20 space-y-20 md:mt-28 md:space-y-28">
          {figures.map((f) => (
            <div key={f.text} className={f.indent}>
              <p className="fable-display text-[clamp(4rem,10.5vw,9.5rem)] font-extrabold leading-none tracking-tight text-[#EEF2F7] [font-variant-numeric:tabular-nums]">
                <DepthNumeral value={f.value} text={f.text} format={f.format} />
              </p>
              <p className="fable-mono mt-4 max-w-[52ch] text-xs leading-relaxed text-[#8A94A8] md:text-sm">
                {f.caption}
              </p>
            </div>
          ))}
        </div>

        <p className="fable-mono mt-24 text-[11px] text-[#8A94A8]">
          computed from lib/pricing-display.ts, the same constants the live
          pricing page renders
        </p>
      </div>
    </section>
  );
}
