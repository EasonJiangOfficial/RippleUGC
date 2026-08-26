"use client";

/**
 * Shot 33 — the pricing cards.
 *
 * Every number comes from lib/pricing-display (PRICING, vidsForPrice,
 * PLAN_LANDING_INCLUDED, PLAN_CARD_TAGLINES) — nothing is re-typed here — and
 * the extra-earnings line is the creator's own answers through
 * computePersonalizedEarnings.
 *
 * ⚠️ NO FREE TRIAL. The offer is a 30-day, no-questions refund (owner, brief
 * LOCKED DECISIONS). The old landing page's 7-day trial copy is deliberately
 * not carried over.
 */
import { useState } from "react";
import Link from "next/link";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Toggle } from "@/components/ui/Toggle";
import {
  PRICING,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  formatUSD,
  vidsForPrice,
} from "@/lib/pricing-display";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  computePersonalizedEarnings,
  type QuestionnaireAnswers,
} from "@/lib/pricing-personalized";
import { OCEAN } from "./palette";

type Tier = "free" | "pro" | "max";

const TIER_NAME: Record<Tier, string> = { free: "Free", pro: "Pro", max: "Max" };

export interface PricingCardsProps {
  answers: QuestionnaireAnswers;
  /** Where the CTA sends people. Defaults to the existing signup flow. */
  signupHref?: string;
  className?: string;
}

export function PricingCards({
  answers,
  signupHref = "/register",
  className,
}: PricingCardsProps) {
  const [yearly, setYearly] = useState(false);

  return (
    <div className={cn("mx-auto w-full max-w-6xl", className)}>
      <h3 className="text-center text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        What it costs to get that back
      </h3>

      <div className="mt-6 flex items-center justify-center gap-3">
        <span
          className={cn(
            "text-sm transition-colors",
            yearly ? "text-white/50" : "text-white",
          )}
        >
          Monthly
        </span>
        <Toggle
          checked={yearly}
          onChange={setYearly}
          ariaLabel="Bill yearly"
          switchClassName={
            yearly
              ? "bg-[#7ec8e8] focus-visible:ring-offset-[#04141f]"
              : "bg-white/15 ring-1 ring-white/20 focus-visible:ring-offset-[#04141f]"
          }
        />
        <span
          className={cn(
            "text-sm transition-colors",
            yearly ? "text-white" : "text-white/50",
          )}
        >
          Yearly
        </span>
        <span
          className="rounded-full px-2.5 py-1 text-xs font-semibold"
          style={{ color: OCEAN.accent, background: "rgba(126,200,232,0.12)" }}
        >
          save ~29%
        </span>
      </div>

      <div className="mt-10 grid gap-5 lg:grid-cols-3">
        {(["free", "pro", "max"] as const).map((tier) => {
          const paid = tier === "free" ? null : PRICING[tier];
          const monthly = !paid ? 0 : yearly ? paid.yearlyMonthly : paid.monthly;
          const earnings = computePersonalizedEarnings(tier, answers);
          const featured = tier === "pro";

          return (
            <div
              key={tier}
              className={cn(
                "flex flex-col rounded-2xl border p-6 sm:p-7",
                featured && "lg:-mt-3 lg:mb-3",
              )}
              style={{
                background: OCEAN.surface,
                borderColor: featured
                  ? "rgba(126,200,232,0.45)"
                  : "rgba(255,255,255,0.10)",
                boxShadow: featured
                  ? "0 0 0 1px rgba(126,200,232,0.12), 0 30px 70px -40px rgba(0,0,0,1)"
                  : undefined,
              }}
            >
              <div className="flex items-center justify-between">
                <h4 className="text-lg font-semibold text-white">
                  {TIER_NAME[tier]}
                </h4>
                {featured && (
                  <span
                    className="rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide"
                    style={{ color: OCEAN.bg, background: OCEAN.accent }}
                  >
                    Most creators
                  </span>
                )}
              </div>
              <p className="mt-2 min-h-[2.5rem] text-sm text-white/45">
                {PLAN_CARD_TAGLINES[tier]}
              </p>

              <div className="mt-5 flex items-baseline gap-2">
                <span className="text-4xl font-semibold tabular-nums text-white">
                  {monthly === 0 ? "$0" : formatUSD(monthly)}
                </span>
                <span className="text-sm text-white/50">/ month</span>
              </div>
              <p className="mt-1.5 text-xs text-white/50">
                {!paid
                  ? "Free forever. No card."
                  : yearly
                    ? `${formatUSD(paid.yearlyTotal)} billed yearly — about ${vidsForPrice(monthly)} UGC ${vidsForPrice(monthly) === 1 ? "video" : "videos"} a month`
                    : `About ${vidsForPrice(monthly)} UGC ${vidsForPrice(monthly) === 1 ? "video" : "videos"} a month`}
              </p>

              {/* The personalised payoff — the whole point of the questionnaire. */}
              <div
                className="mt-5 rounded-xl px-4 py-3"
                style={{
                  background: featured
                    ? "rgba(126,200,232,0.12)"
                    : "rgba(255,255,255,0.04)",
                }}
              >
                <p className="text-[11px] uppercase tracking-wide text-white/50">
                  Your extra earnings
                </p>
                <p
                  className="mt-1 text-2xl font-semibold tabular-nums"
                  style={{ color: OCEAN.accent }}
                >
                  {formatUSD(earnings.monthlyEarnings)}
                  <span className="ml-1 text-sm font-normal text-white/50">
                    / month
                  </span>
                </p>
                <p className="mt-1 text-xs text-white/50">
                  +{earnings.extraVideosPerMonth} videos a month, inside this
                  plan&rsquo;s {PLAN_LIMITS[tier].postsPerDay} posts a day
                  {earnings.cappedByPlan ? " (capped here)" : ""}
                </p>
              </div>

              <ul className="mt-6 space-y-2.5 text-sm text-white/70">
                {PLAN_LANDING_INCLUDED[tier].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check
                      className="mt-0.5 h-4 w-4 shrink-0"
                      style={{ color: OCEAN.accent }}
                      aria-hidden
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-auto pt-7">
                <Link
                  href={signupHref}
                  className="block rounded-xl py-3 text-center text-sm font-semibold transition-opacity hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                  style={
                    featured
                      ? {
                          background: OCEAN.accent,
                          color: OCEAN.bg,
                          ["--tw-ring-color" as string]: OCEAN.accent,
                          ["--tw-ring-offset-color" as string]: OCEAN.bg,
                        }
                      : {
                          background: "rgba(255,255,255,0.06)",
                          color: "#ffffff",
                          boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.14)",
                          ["--tw-ring-color" as string]: OCEAN.accent,
                          ["--tw-ring-offset-color" as string]: OCEAN.bg,
                        }
                  }
                >
                  {tier === "free" ? "Start on Free" : `Get ${TIER_NAME[tier]}`}
                </Link>
              </div>
            </div>
          );
        })}
      </div>

      {/* NOT a trial. See the file header. */}
      <p className="mt-8 text-center text-sm text-white/50">
        <strong className="font-semibold text-white">
          30-day refund, no questions asked.
        </strong>{" "}
        Cancel any time.
      </p>
    </div>
  );
}

export default PricingCards;
