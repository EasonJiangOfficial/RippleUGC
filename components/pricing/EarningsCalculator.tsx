"use client";

/**
 * LANDING EARNINGS CALCULATOR — the framing device for the pricing section.
 *
 * Owner, verbatim: an earnings calculator on the landing pricing section, and
 * it "must NOT show prices straight up". This component is the answer to the
 * second half: it is rendered FIRST inside `#pricing` in app/page.tsx, so what
 * a visitor meets on arrival is what they can EARN, and the plan prices come
 * after. The prices are NOT hidden — the cards are unchanged, one scroll below,
 * with the billing toggle still on them. The change is ORDER, and
 * app/__tests__/landing-earnings-calculator-leads-pricing.test.ts pins that
 * order by source position so it cannot quietly revert.
 *
 * ── ZERO TYPING ────────────────────────────────────────────────────────────
 * Both controls open on {@link DEFAULT_MONTHLY_VIEWS} / {@link DEFAULT_CPM_RATE}
 * and the headline is already a real number on first paint. There is no empty
 * state, no "enter your views to begin", and no submit.
 *
 * ── NO LAYOUT SHIFT ON FIRST PAINT ─────────────────────────────────────────
 * Four deliberate constraints, because this sits above the fold of a section
 * people scroll to and a CLS jump here moves the pricing cards:
 *   1. State is seeded from module CONSTANTS, never from `window`,
 *      localStorage or a media query — so the server render and the first
 *      client render are byte-identical and hydration replaces nothing.
 *   2. No framer-motion entrance. Every other block in this section animates
 *      in on `whileInView`; this one does not, because an opacity/translate
 *      entrance on the element that OWNS the section's height is how the cards
 *      below get shoved.
 *   3. The headline reserves its height (`min-h-*`) and renders in `nums`
 *      (tabular figures), so "$100" -> "$5,000" changes no box and no baseline.
 *   4. The reset control is always in the DOM and merely `disabled` at the
 *      defaults, rather than mounting when the values change.
 *
 * ── EVERY NUMBER IS SOURCED ────────────────────────────────────────────────
 * The arithmetic, the defaults and the disclosure sentences all come from
 * lib/landing/earnings-calculator.ts, which cites its sources (the schema's
 * `cpmViewUnit @default(1000)`, the CPM-rate placeholder in
 * components/campaigns/PayStructureForm.tsx) and is pinned to the real pay
 * engine (lib/pay-cpm.ts) by a parity test. Nothing is written down twice.
 */
import { useMemo, useState } from "react";
import { TrendingUp, RotateCcw } from "lucide-react";

import {
  CPM_RATE_STEP,
  CPM_VIEW_UNIT,
  DEFAULT_CPM_RATE,
  DEFAULT_MONTHLY_VIEWS,
  EARNINGS_DISCLOSURES,
  MAX_CPM_RATE,
  MAX_MONTHLY_VIEWS,
  MIN_CPM_RATE,
  MONTHS_PER_YEAR,
  computeLandingEarnings,
  formatEarnings,
  formatViews,
} from "@/lib/landing/earnings-calculator";

/**
 * View slider step. 5,000 — coarse enough that a thumb-drag on a phone crosses
 * the whole range in one gesture, fine enough that {@link DEFAULT_MONTHLY_VIEWS}
 * (100,000) sits exactly ON the grid. An off-grid default is unreturnable with
 * arrow keys, which is the bug app/credits/page.tsx's slider comment records.
 */
const VIEW_STEP = 5_000;

const SLIDER = "w-full accent-[var(--loud-link)] cursor-pointer";

export function EarningsCalculator() {
  const [views, setViews] = useState(DEFAULT_MONTHLY_VIEWS);
  const [rate, setRate] = useState(DEFAULT_CPM_RATE);

  const result = useMemo(
    () => computeLandingEarnings({ monthlyViews: views, cpmRate: rate }),
    [views, rate],
  );

  const atDefaults =
    views === DEFAULT_MONTHLY_VIEWS && rate === DEFAULT_CPM_RATE;

  return (
    <section
      aria-labelledby="earnings-calculator-heading"
      className="mx-auto mb-14 max-w-4xl border border-[var(--border-strong)] bg-[var(--surface)]"
    >
      {/* ── The instrument panel ─────────────────────────────────────────
          On --loud, the display surface that is the same fill in both themes
          ("an instrument screen does not change with the room lights"), so the
          earned number reads as a readout rather than as marketing copy. */}
      <div className="bg-[var(--loud)] px-6 py-8 text-center md:px-10 md:py-10">
        <p className="font-mono text-micro uppercase text-[var(--loud-muted)]">
          Before the price — what you can earn
        </p>
        <h3
          id="earnings-calculator-heading"
          className="mt-2 text-heading-3 text-[var(--loud-text)]"
        >
          Creators are paid per {CPM_VIEW_UNIT.toLocaleString("en-US")} views.
        </h3>

        {/* Height reserved + tabular figures: the value changes on every drag
            and must not move anything. */}
        <p className="mt-5 flex min-h-[72px] items-center justify-center md:min-h-[92px]">
          <span className="nums text-5xl font-extrabold leading-none tracking-tight text-[var(--loud-text)] md:text-7xl">
            {formatEarnings(result.monthlyDollars)}
          </span>
          <span className="ml-2 self-end pb-1 text-lg font-semibold text-[var(--loud-muted)] md:text-xl">
            /mo
          </span>
        </p>

        <p className="mt-1 text-body-sm text-[var(--loud-muted)]">
          <span className="nums font-semibold text-[var(--loud-link)]">
            {formatEarnings(result.annualDollars)}
          </span>{" "}
          over {MONTHS_PER_YEAR} months at this pace
        </p>

        {/* THE ASSUMPTION, NEXT TO THE NUMBER — not in a footnote and not
            behind a tooltip. This line is the whole reason the figure above is
            allowed to be large. */}
        <p className="mx-auto mt-4 max-w-md border-t border-[var(--loud-hairline)] pt-4 font-mono text-micro uppercase leading-relaxed text-[var(--loud-muted)]">
          {formatViews(result.views)} views &times; ${result.rate.toFixed(2)} per{" "}
          {CPM_VIEW_UNIT.toLocaleString("en-US")}
        </p>
      </div>

      {/* ── The controls ─────────────────────────────────────────────────
          One column on a phone, two from md. Each control carries its own
          assumption immediately beneath it. */}
      <div className="grid grid-cols-1 gap-6 px-6 py-6 md:grid-cols-2 md:gap-8 md:px-10 md:py-8">
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label
              htmlFor="earnings-views"
              className="text-control text-themed"
            >
              Your monthly views
            </label>
            <span className="nums text-mono-data font-semibold text-themed">
              {formatViews(views)}
            </span>
          </div>
          <input
            id="earnings-views"
            type="range"
            min={0}
            max={MAX_MONTHLY_VIEWS}
            step={VIEW_STEP}
            value={views}
            onChange={(e) => setViews(Number(e.target.value))}
            className={`${SLIDER} mt-3`}
            aria-label="Your monthly views"
          />
          <p className="mt-2 text-body-sm text-themed-dim">
            {EARNINGS_DISCLOSURES.views}
          </p>
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="earnings-rate" className="text-control text-themed">
              Campaign rate per {CPM_VIEW_UNIT.toLocaleString("en-US")} views
            </label>
            <span className="nums text-mono-data font-semibold text-themed">
              ${rate.toFixed(2)}
            </span>
          </div>
          <input
            id="earnings-rate"
            type="range"
            min={MIN_CPM_RATE}
            max={MAX_CPM_RATE}
            step={CPM_RATE_STEP}
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
            className={`${SLIDER} mt-3`}
            aria-label={`Campaign rate per ${CPM_VIEW_UNIT} views`}
          />
          <p className="mt-2 text-body-sm text-themed-dim">
            {EARNINGS_DISCLOSURES.rate}
          </p>
        </div>
      </div>

      {/* ── What this model leaves out ───────────────────────────────────
          Stated in the visitor's words, on the page, not in a docblock. */}
      <div className="flex flex-col gap-3 border-t border-[var(--hairline)] bg-[var(--surface-secondary)] px-6 py-5 md:flex-row md:items-center md:justify-between md:px-10">
        <div className="flex items-start gap-2.5">
          <TrendingUp
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]"
            aria-hidden="true"
          />
          <p className="text-body-sm leading-relaxed text-themed-muted">
            {EARNINGS_DISCLOSURES.shape}{" "}
            <span className="text-themed-dim">
              {EARNINGS_DISCLOSURES.cadence}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setViews(DEFAULT_MONTHLY_VIEWS);
            setRate(DEFAULT_CPM_RATE);
          }}
          disabled={atDefaults}
          className="inline-flex shrink-0 items-center gap-1.5 self-start border border-[var(--border-strong)] px-2.5 py-1.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-themed-muted md:self-auto"
        >
          <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Reset
        </button>
      </div>
    </section>
  );
}
