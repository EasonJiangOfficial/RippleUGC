"use client";

/**
 * Landing v3, Act 3 — the CONVERSION half (shots 31–33).
 *
 * Pure DOM. No WebGL, no scroll engine, no dependency on the cinematic above
 * it: this section is shippable on its own (see "Known hard constraints" in
 * docs/plans/landing-v3-cinematic-brief.md).
 *
 * Wire it into the page as a single element:
 *     <ConvertSection id="pricing" />
 * The nav's "Pricing" skip link should target that id.
 */
import { useState } from "react";
import { cn } from "@/lib/utils";
import {
  QUESTIONNAIRE_DEFAULTS,
  type QuestionnaireAnswers,
} from "@/lib/pricing-personalized";
import { Questionnaire } from "./Questionnaire";
import { MathReveal } from "./MathReveal";
import { PricingCards } from "./PricingCards";
import { OCEAN } from "./palette";

export interface ConvertSectionProps {
  /** Anchor id for the nav's "Pricing" jump. */
  id?: string;
  /** Where every CTA sends people. Defaults to the existing signup flow. */
  signupHref?: string;
  /** Skip the questionnaire and show everything at once (the skip-to-pricing path). */
  startRevealed?: boolean;
  className?: string;
}

export function ConvertSection({
  id = "pricing",
  signupHref = "/register",
  startRevealed = false,
  className,
}: ConvertSectionProps) {
  const [answers, setAnswers] = useState<QuestionnaireAnswers>({
    ...QUESTIONNAIRE_DEFAULTS,
  });
  const [revealed, setRevealed] = useState(startRevealed);

  return (
    <section
      id={id}
      className={cn("relative w-full px-5 py-24 sm:px-8 sm:py-32", className)}
      style={{ background: OCEAN.bg }}
    >
      <Questionnaire
        answers={answers}
        onChange={setAnswers}
        onComplete={() => setRevealed(true)}
      />

      {revealed ? (
        <>
          <MathReveal answers={answers} className="mt-20" />
          <PricingCards
            answers={answers}
            signupHref={signupHref}
            className="mt-24"
          />
        </>
      ) : (
        <div className="mx-auto mt-16 max-w-2xl text-center">
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="text-sm text-white/35 underline-offset-4 transition-colors hover:text-white/70 hover:underline"
          >
            Skip to pricing
          </button>
        </div>
      )}
    </section>
  );
}

export default ConvertSection;
