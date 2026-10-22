"use client";

import { useEffect, useRef, useState } from "react";
import { Info, TrendingUp } from "lucide-react";
import {
  computePlanEarnings,
  formatUSD,
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  formatHours,
  SOLD_TIERS,
  type SoldTier,
} from "@/lib/pricing-display";
import {
  computePersonalizedPlanProjection,
  computeDealCapacityProjection,
  formatMoney,
  type PlanProjection,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface PlanEarningsBadgeProps {
  plan: SoldTier;
  className?: string;
  /**
   * THIS VISITOR'S OWN capped projection for THIS plan, once they have
   * completed the typeform. Absent — for anyone who never ran it, and before
   * they do — the badge shows exactly what it always showed.
   *
   * ⚠️ THE TWO ARE NOT THE SAME CLAIM AND ARE NEVER SHOWN UNDER THE SAME
   * WORDS. The generic figure is "up to, for a modelled creator serving 1/3/10
   * brands"; this one is "for you, at the volume you just told us". So the
   * LABEL changes with the state — `Make up to $5,250+/mo` before, `You'd make
   * $6,650/mo on Pro` after — and a visitor never sees one number silently
   * replaced by a different number under an unchanged sentence.
   *
   * Nothing is hidden behind the flow: every price and every earnings claim is
   * on the card whether or not the visitor ever answers a question. The flow
   * only makes the number personal.
   */
  projection?: PlanProjection;
  /** Active Deals stated in the pricing questionnaire. */
  activeDeals?: number;
}

/**
 * i18n-exempt: plan tier names. "Creator Pro" and "Ripple Max" are PRODUCT
 * names — what the buyer sees on the card, on the Stripe receipt and in the
 * app, in every language. Keyed by the tier names the model knows (Lite stays
 * a key because existing Lite subscribers keep their plan), so it holds
 * whether or not Lite is on sale.
 */
const PLAN_LABEL: Readonly<Record<"lite" | SoldTier, string>> = {
  lite: "Ripple Lite",
  pro: "Creator Pro",
  max: "Ripple Max",
};

/** The short name, for a sentence that has to read as a sentence. */
const TIER_NAME: Readonly<Record<"lite" | SoldTier, string>> = {
  lite: "Lite",
  pro: "Pro",
  max: "Max",
};

/** "1,166". Whole-video counts, with separators, like every other figure on
 *  the card. A raw `1166` sitting beside `$37,500` reads as a typo. */
const n = (value: number) => value.toLocaleString("en-US");

/** Ascending. The order the cards are in, and the order an upgrade goes. */
const TIERS: readonly SoldTier[] = SOLD_TIERS;

/**
 * "Make up to $X+/mo" line with a hover/tap popover that breaks down the
 * estimate: time saved per video → reinvested into more videos → money.
 * Numbers come from computePlanEarnings so cards + landing always agree.
 *
 * Once the visitor has run the typeform, the same badge shows THEIR number for
 * this plan, computed by `computePersonalizedPlanProjection` — see
 * {@link PlanEarningsBadgeProps.projection}.
 *
 * RIPPLE x LINEAR redesign: the `variant="light" | "themed"` prop is GONE.
 * It existed only because the landing page was hardcoded to the light theme
 * and needed its own `text-gray-400` / `bg-white` copy of every colour here;
 * the landing now flips with the rest of the app, so one token-driven set
 * serves both and the two palettes cannot drift apart.
 *
 * The figure keeps `--color-success`: it is a claim about money going UP,
 * which is exactly the semantic that token is for (spec §2). The popover
 * genuinely floats above the page, so it is one of the few places allowed the
 * single real drop shadow in the system (`.overlay-shadow`, spec §5).
 *
 * ═══ COPY LIVES IN THE `landing` CATALOGUE ════════════════════════════════
 * `app/page.tsx` mounts `EditorLocaleProvider persist={false}`, so this badge
 * renders in the visitor's language there. `/pricing` mounts no provider and
 * `useEditorT` falls back to English outside one, so that page is unchanged.
 *
 * ⚠️ THE MONEY IS A `{token}`, WHICH IS WHAT KEEPS `$266` UPRIGHT IN URDU.
 * `translate()` bidi-isolates every substituted value; a `$` typed as a raw
 * literal beside `{formatUSD(...)}` in JSX gets no isolate and flips to the
 * wrong side of the figure. `formatUSD` already emits the symbol, so the
 * whole money string arrives as one isolated value.
 */
export function PlanEarningsBadge({
  plan,
  className = "",
  projection,
  activeDeals,
}: PlanEarningsBadgeProps) {
  const t = useEditorT("landing");
  /**
   * ⚠️ TWO STATES, NOT ONE, AND THE ONE-STATE VERSION WAS BROKEN ON DESKTOP.
   * With a single `open` toggled by both hover and click, a mouse click always
   * arrives AFTER a `mouseenter` has already opened the panel, so the click
   * closed it and the panel could never be opened by clicking. Splitting them
   * gives the behaviour everybody expects: hover reveals it, a click PINS it
   * so it survives the pointer leaving, and a second click unpins.
   *
   * On touch there is no hover at all, so the click is the only opener — which
   * is exactly why the popover must respond to click and not hover alone.
   */
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const e = computePlanEarnings(plan);

  /**
   * WCAG 1.4.13, all three behaviours, and all three are mandatory because the
   * trigger is hover-capable:
   *   dismissible — Esc closes it without moving the pointer;
   *   hoverable   — it stays open while the pointer is over the panel OR the
   *                 trigger, which is why the listeners sit on the wrapper;
   *   persistent  — it stays until dismissed or focus leaves.
   *
   * ⚠️ Esc STOPS PROPAGATING here. The typeform stage above also owns Escape
   * (it means "skip to pricing"), and a key with two owners and no stated
   * precedence is how one of them silently stops working. The innermost open
   * thing wins, which is the behaviour everybody expects.
   */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setPinned(false);
      setHovered(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  /**
   * THE ASSUMPTION, IN ONE LINE, SO A READER CAN FALSIFY IT. Every figure in
   * it is interpolated from the same call that produced the headline — there
   * is no sentence here that can be true of a number the card is not showing.
   */
  const assumption = t("badge.assumption", {
    plan: PLAN_LABEL[plan],
    videosPerDay: e.videosPerDay,
    minutesSaved: e.minutesSavedPerVideo,
    days: DAYS_PER_MONTH,
    hoursBack: formatHours(e.hoursSavedPerMonth),
    minutesPerVideo:
      FLOW_DEFAULTS.minutesPerLeg.ideate +
      FLOW_DEFAULTS.minutesPerLeg.film +
      FLOW_DEFAULTS.minutesPerLeg.edit +
      FLOW_DEFAULTS.minutesPerLeg.post,
    basePay: formatUSD(FLOW_DEFAULTS.basePayPerVideo),
  });

  /**
   * Three WHOLE sentences, not one sentence with a clause dropped into it.
   * "Bound by {x}." reads fine in English and is unbuildable in a language
   * that puts the bound before the verb, so the branch picks a key.
   */
  //
  // ⛔ UI-1 (2026-10-22): the posting HEADROOM can bind the headline without
  // binding `videosPerDay` (restored PRO: 9 a day of its 10). The assumption
  // line's arithmetic is then the UNCAPPED one, so the panel says what was
  // capped, with the same sentence the personal panel uses, and names the
  // posting cap as the bound. Never "Bound by the brands modelled" under a
  // number the brands did not set.
  const headroomCapped = e.extraVideosPerMonth < e.uncappedExtraVideosPerMonth;
  const boundKey =
    headroomCapped || e.boundBy === "plan-posting-cap"
      ? "badge.bound.postingCap"
      : e.boundBy === "working-day"
        ? "badge.bound.workingDay"
        : "badge.bound.brands";

  const personal = projection ?? null;
  const dealCapacity =
    personal && activeDeals && (plan === "pro" || plan === "max")
      ? computeDealCapacityProjection(personal.input, plan, activeDeals)
      : null;
  const headline = personal
    ? t("badge.personal.cta", {
        amount: formatMoney(personal.totalMonthlyEarnings),
        plan: TIER_NAME[plan],
      })
    : t("badge.cta", { amount: formatUSD(e.monthlyEarnings) });

  return (
    <div
      ref={rootRef}
      className={`relative inline-flex flex-col items-start ${className}`}
      /* On the WRAPPER, not the button: WCAG 1.4.13 "hoverable" requires the
         panel to stay open while the pointer is over the panel OR the
         trigger, so a magnification user can travel to it. */
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        onClick={() => setPinned((p) => !p)}
        onFocus={() => setPinned(true)}
        onBlur={() => setPinned(false)}
        aria-expanded={open}
        className="inline-flex cursor-help items-center gap-1.5 text-start text-[13px] font-medium text-[var(--color-success)]"
      >
        <TrendingUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {headline}
        <Info className="w-3 h-3 text-[var(--text-faint)]" aria-hidden="true" />
      </button>

      {personal ? <ClipLines t={t} projection={personal} /> : null}
      {dealCapacity &&
      !dealCapacity.capacityLimitedByInput &&
      dealCapacity.capacityScenario.totalMonthlyEarnings >
        dealCapacity.sameVolume.totalMonthlyEarnings ? (
        <p className="mt-1.5 max-w-xs text-[12px] leading-relaxed text-[var(--text-muted)]">
          {t("flow.capacity.scenario", {
            deals: dealCapacity.scenarioDeals,
            videos: dealCapacity.scenarioVideosPerDay.toLocaleString("en-US", { maximumFractionDigits: 1 }),
            scenario: formatMoney(dealCapacity.capacityScenario.totalMonthlyEarnings),
            // UI-2: past the plan's daily posting cap the extra videos are
            // still counted (they earn), but they are posted by hand. Say so.
            limit:
              t("flow.capacity.limit", { plan: TIER_NAME[plan] }) +
              (dealCapacity.capacityScenario.videosManualPerDay > 0
                ? ` ${t("flow.capacity.manual", {
                    plan: TIER_NAME[plan],
                    manual: dealCapacity.capacityScenario.videosManualPerDay.toLocaleString("en-US", { maximumFractionDigits: 1 }),
                  })}`
                : ""),
          })}
        </p>
      ) : null}

      {open && (
        <div className="overlay-shadow absolute start-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-start">
          {personal ? (
            <PersonalPanel t={t} projection={personal} />
          ) : (
            <>
              <p className="mb-2 text-[13px] font-medium text-[var(--text-primary)]">
                {t("badge.why", { amount: formatUSD(e.monthlyEarnings) })}
              </p>
              <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                {assumption}
              </p>
              {headroomCapped ? (
                <p
                  data-testid="badge-headroom-cap"
                  className="nums mt-2 text-[12px] leading-relaxed text-[var(--color-warning)]"
                >
                  {t("badge.cap.headroom", {
                    plan: TIER_NAME[plan],
                    postsPerDay: PLAN_LIMITS[plan].postsPerDay,
                    used: e.videosPerDay,
                    allowed: n(e.extraVideosPerMonth),
                    wanted: n(e.uncappedExtraVideosPerMonth),
                  })}
                </p>
              ) : null}
              <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
                {t(boundKey)}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The cheapest plan that clears one specific constraint, or `null` when there
 * is no such plan.
 *
 * ⚠️ RULE 2 OF §7.10 POINTS AT EXACTLY ONE CARD. On mobile the cards stack, so
 * *"Pro posts 60. Max posts 100."* with no `href` is two suggestions and no
 * action. And when nothing clears it — MAX is the ceiling — the card says so
 * and stops. It must never invent a fourth plan that does not exist.
 */
function cheapestPlanThatClears(
  projection: PlanProjection,
): SoldTier | null {
  const current = TIERS.indexOf(projection.plan as SoldTier);
  for (const candidate of TIERS.slice(current + 1)) {
    const other = computePersonalizedPlanProjection(projection.input, candidate);
    if (projection.boundBy === "posting-cap" && other.videosManualPerDay === 0) {
      return candidate;
    }
    if (
      projection.boundBy === "posting-headroom" &&
      other.extraVideosPerMonth > projection.extraVideosPerMonth
    ) {
      return candidate;
    }
    if (
      projection.boundBy === "missing-leg" &&
      other.minutesSavedPerVideo > projection.minutesSavedPerVideo
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * THE CLIP LINE, in `--color-warning`, directly under the projection.
 *
 * A silently shrunken number reads as the product being weak. The ceiling has
 * to be legible and the next plan has to be the obvious answer, so the card
 * states the clip in its own words and names the plan that clears it.
 *
 * ⚠️ ONE LINE PER BINDING CONSTRAINT, AND THE PRECEDENCE IS STATED, not left
 * to whichever `if` a builder wrote first. `videosPerDay > postsPerDay` forces
 * `postingHeadroom = 0`, so the cap and headroom states are simultaneously
 * true; THE POSTING CAP WINS, because it is the one the visitor can act on.
 * The precedence lives in `PlanProjection.boundBy`, not here.
 *
 * ⚠️ THE MISSING-LEG LINE IS NOT CONDITIONAL ON A CAP. A LITE card can show a
 * small number with nothing clipped at all, purely because edit and ideate are
 * not automated — and reusing the "already full" sentence for that would be a
 * lie: nothing is full, the plan simply does less. It is also suppressed
 * automatically when `edit` and `ideate` are answered `0`, because `boundBy` is
 * computed from the MINUTES and every plan then saves the same.
 *
 * `--color-warning` here is a FACT, not an error: no danger crimson and no
 * icon that reads as a failure. The visitor has not done anything wrong.
 */
function ClipLines({
  t,
  projection,
}: {
  t: ReturnType<typeof useEditorT<"landing">>;
  projection: PlanProjection;
}) {
  if (projection.boundBy === "none") {
    // PRO and MAX automate identically, so at most volumes they land on the
    // same number. The page SAYS SO rather than manufacturing a gap.
    const cheaper =
      projection.plan === "max" &&
      computePersonalizedPlanProjection(projection.input, "pro")
        .totalMonthlyEarnings === projection.totalMonthlyEarnings;
    /*
     * ⚠️ THE TIE IS STATED, AND SO IS WHAT MAX BUYS INSTEAD. Owner,
     * 2026-09-01: *"also how is pro and max the same earnings"*. They really
     * are equal here — PRO and MAX automate the identical legs — and ⛔
     * manufacturing a gap on a pricing card would be worse than the tie. But
     * this is also the card that now carries the free trial, so a line that
     * only concedes the tie argues against the tier it is selling.
     *
     * The posting headroom is DERIVED from `PLAN_LIMITS`, never typed here.
     */
    return cheaper ? (
      <p className="mt-1.5 text-[12px] text-[var(--text-muted)]">
        {t("plan.sameAsPro", {
          extraPosts: PLAN_LIMITS.max.postsPerDay - PLAN_LIMITS.pro.postsPerDay,
        })}
      </p>
    ) : null;
  }

  const name = TIER_NAME[projection.plan as SoldTier];
  const clears = cheapestPlanThatClears(projection);
  const lines: string[] = [];

  if (projection.boundBy === "posting-cap") {
    lines.push(
      t("plan.clip.postingCap", {
        plan: name,
        postsPerDay: projection.postsPerDay,
        videosPerDay: projection.input.videosPerDay,
        manual: projection.videosManualPerDay,
      }),
    );
    // Rule 3: a plan clipped to ZERO uplift says so plainly. A bare `$0`
    // beside a `$49/mo` price with no sentence is the version that looks
    // broken rather than the version that looks honest.
    if (projection.extraVideosPerMonth === 0) {
      lines.push(
        t("plan.clip.full", {
          plan: name,
          videosPerDay: projection.input.videosPerDay,
        }),
      );
    }
  } else if (projection.boundBy === "posting-headroom") {
    lines.push(
      t("plan.clip.headroom", {
        plan: name,
        postsPerDay: projection.postsPerDay,
        used: projection.videosAutomatedPerDay,
        allowed: n(projection.extraVideosPerMonth),
        wanted: n(projection.uncappedExtraVideos),
      }),
    );
  } else {
    lines.push(
      t("plan.clip.missingLeg", {
        plan: name,
        saved: projection.minutesSavedPerVideo,
        minutes: projection.minutesPerVideoToday,
      }),
    );
  }

  return (
    <>
      {lines.map((line) => (
        <p
          key={line}
          className="nums mt-1.5 text-[12px] leading-relaxed text-[var(--color-warning)]"
        >
          {line}
        </p>
      ))}
      {clears ? (
        <a
          href={`#plan-${clears}`}
          className="nums mt-1 text-[12px] text-[var(--link)] underline-offset-2 hover:underline"
        >
          {t("plan.clip.upgrade", {
            plan: TIER_NAME[clears],
            postsPerDay: computePersonalizedPlanProjection(
              projection.input,
              clears,
            ).postsPerDay,
          })}
        </a>
      ) : (
        // MAX is the ceiling. There is no fourth plan, so rule 2 has no target
        // and the card stops rather than inventing one.
        <p className="nums mt-1 text-[12px] text-[var(--text-faint)]">
          {t("plan.clip.ceiling", { postsPerDay: projection.postsPerDay })}
        </p>
      )}
    </>
  );
}

/**
 * THE INFO PANEL, for the visitor's own number.
 *
 * Every figure is interpolated from the same call that produced the headline
 * beside it, so no sentence here can be true of a number the card is not
 * showing. ⚠️ That rule was broken twice in draft: a panel cited 1,166 videos
 * on a card showing 300, and at LITE 50/day its causal chain read "200 hours
 * back → 0 more videos", the panel insulting its own number. Hence the order
 * below: the CAP DISCLOSURE COMES BEFORE the reinvestment sentence whenever
 * the uplift is clipped, so the reader learns why before they read the number.
 *
 * ⚠️ THE CAP PARAGRAPH IS MANDATORY AND HAS NO "OMIT" BRANCH. The owner asked
 * that this icon explain *"how we got to that projected income"*, and after the
 * capping ruling the cap is part of how. Removing it, or the caveat, to
 * make the number look bigger would make the number a lie.
 */
function PersonalPanel({
  t,
  projection: p,
}: {
  t: ReturnType<typeof useEditorT<"landing">>;
  projection: PlanProjection;
}) {
  const name = TIER_NAME[p.plan as SoldTier];
  const clipped = p.boundBy !== "none";

  const capSentence =
    p.boundBy === "posting-cap"
      ? t("badge.cap.clipped", {
          plan: name,
          postsPerDay: p.postsPerDay,
          videosPerDay: p.input.videosPerDay,
        })
      : p.boundBy === "posting-headroom"
        ? t("badge.cap.headroom", {
            plan: name,
            postsPerDay: p.postsPerDay,
            used: p.videosAutomatedPerDay,
            allowed: n(p.extraVideosPerMonth),
            wanted: n(p.uncappedExtraVideos),
          })
        : p.boundBy === "missing-leg"
          ? t("badge.cap.missingLeg", {
              plan: name,
              saved: p.minutesSavedPerVideo,
              minutes: p.minutesPerVideoToday,
            })
          : t("badge.cap.none", {
              plan: name,
              postsPerDay: p.postsPerDay,
              postsPerMonth: n(p.postsPerDay * DAYS_PER_MONTH),
              used: n(p.input.videosPerDay * DAYS_PER_MONTH),
            });

  const reinvest =
    p.extraVideosPerMonth > 0
      ? t("badge.personal.reinvest", {
          minutes: p.minutesPerVideoToday,
          withRipple: p.minutesPerVideoToday - p.minutesSavedPerVideo,
          extraVideos: n(p.extraVideosPerMonth),
          extraEarnings: formatMoney(p.extraMonthlyEarnings),
        })
      : t("badge.personal.noUplift");

  return (
    <div className="nums">
      <p className="mb-2 text-[13px] font-medium text-[var(--text-primary)]">
        {t("badge.personal.why", {
          amount: formatMoney(p.extraMonthlyEarnings),
          plan: name,
        })}
      </p>
      <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
        {t("badge.personal.today", {
          videosPerDay: p.input.videosPerDay,
          videosPerMonth: n(p.input.videosPerDay * DAYS_PER_MONTH),
          days: DAYS_PER_MONTH,
          basePay: formatMoney(p.input.basePayPerVideo),
          monthlyBasePay: formatMoney(p.monthlyBasePay),
          hours: formatHours(
            (p.input.videosPerDay * DAYS_PER_MONTH * p.minutesPerVideoToday) / 60,
          ),
          minutes: p.minutesPerVideoToday,
        })}
      </p>
      <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
        {t("badge.personal.automates", {
          plan: name,
          saved: p.minutesSavedPerVideo,
          minutes: p.minutesPerVideoToday,
          hoursBack: formatHours(p.hoursSavedPerMonth),
        })}
      </p>
      {/* Clipped → the cap comes FIRST, so the number is explained before it
          is read. Not clipped → the ordinary causal order reads better. */}
      {clipped ? (
        <>
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--color-warning)]">
            {capSentence}
          </p>
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            {reinvest}
          </p>
        </>
      ) : (
        <>
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            {reinvest}
          </p>
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            {capSentence}
          </p>
        </>
      )}
      <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
        {t("badge.personal.caveat")}
      </p>
    </div>
  );
}
