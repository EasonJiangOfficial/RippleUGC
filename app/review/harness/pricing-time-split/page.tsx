"use client";

import { notFound } from "next/navigation";
import { TimeSplit, GraphicHeading } from "@/components/pricing/flow/graphics";
import { translatorFor } from "@/lib/i18n/catalogue";
import {
  FLOW_DEFAULTS,
  computePlanVideoDay,
  VIDEO_LEGS,
  PLAN_AUTOMATED_LEGS,
} from "@/lib/landing/earnings-flow";
import {
  NEED_DEFAULTS,
  clampNeeds,
  derivePosted,
  planEditingBudget,
} from "@/components/pricing/flow/recommend";

/**
 * Visual-verification harness — the reveal beat's time bar, at the three
 * answer sets that separate "you asked for none" from "your credits cover N".
 * See `e2e/visual/README.md`. Dev-only, like every other harness route.
 *
 * ⛔ EVERY FIGURE HERE IS COMPUTED BY THE REAL FUNCTIONS. Nothing is typed:
 * the whole point of the capture is to see what a visitor sees.
 */
export default function TimeSplitHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  const t = translatorFor("en", "landing");
  const posted = derivePosted(FLOW_DEFAULTS);
  const legs = VIDEO_LEGS.map((leg) => ({
    leg,
    minutes: FLOW_DEFAULTS.minutesPerLeg[leg],
  }));

  const cases = (
    [
      { key: "max-ask-0", tier: "max", ask: 0, name: "Max" },
      { key: "pro-ask-50", tier: "pro", ask: 0.5, name: "Pro" },
      { key: "max-ask-50", tier: "max", ask: 0.5, name: "Max" },
      { key: "max-ask-100", tier: "max", ask: 1, name: "Max" },
    ] as const
  ).map((c) => {
    const needs = clampNeeds({
      ...NEED_DEFAULTS,
      posted,
      edited: Math.round(posted * c.ask),
    });
    const day = computePlanVideoDay(
      FLOW_DEFAULTS,
      c.tier,
      planEditingBudget(needs, c.tier),
    );
    return { ...c, day };
  });

  return (
    <div
      className="min-h-screen px-4 py-8 sm:px-6"
      style={{ background: "var(--loud)", color: "var(--loud-text)" }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-14">
        {cases.map(({ key, name, ask, day }) => (
          <section key={key} data-harness-case={key}>
            <p className="mb-2 text-body-sm text-[var(--loud-muted)]">
              {key} — asked {day.editsRequestedPerMonth} of {day.videosPerMonth}
              , covered {day.editedPerMonth} (edit coverage{" "}
              {(day.editCoverage * 100).toFixed(1)}%), ask={ask}
            </p>
            <div className="border-t border-[var(--loud-hairline)] pt-6">
              <GraphicHeading>{t("flow.jump.timeHeading")}</GraphicHeading>
              <TimeSplit
                t={t}
                legs={legs}
                coverage={day.coverage}
                planName={name}
                todayMinutes={day.minutesPerVideoToday}
                planMinutes={day.minutesPerVideoOnPlan}
                editRequestedShare={day.editedShare}
                askedLabel={
                  PLAN_AUTOMATED_LEGS[day.plan].includes("edit")
                    ? t("flow.jump.asked", {
                        count: day.editsRequestedPerMonth,
                      })
                    : null
                }
                editedLabel={
                  day.editsRequestedPerMonth > 0
                    ? t("flow.jump.editedOf", {
                        covered: day.editedPerMonth,
                        requested: day.editsRequestedPerMonth,
                      })
                    : PLAN_AUTOMATED_LEGS[day.plan].includes("edit")
                      ? t("flow.jump.editedNone", { plan: name })
                      : null
                }
              />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
