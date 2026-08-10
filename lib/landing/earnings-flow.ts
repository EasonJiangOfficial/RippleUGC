/**
 * THE EARNINGS FLOW — base pay per video, time per video, and what Ripple
 * hands back. Pure arithmetic, no JSX, no class strings (Tailwind's content
 * globs are `./app/**` and `./components/**` only, so a class literal written
 * here would be silently purged).
 *
 * ═══ WHAT THIS REPLACES, AND WHY ═══════════════════════════════════════════
 * `lib/landing/earnings-calculator.ts` (commit 17a9aeef) priced a creator's
 * month as VIEWS x CPM. The owner rejected that model outright: *"This is just
 * wrong. Creators get a base pay."* Creators are paid PER VIDEO, and the
 * variable that matters is how much of each video is human labour.
 *
 * It also replaces `EARNINGS_ASSUMPTIONS` in lib/pricing-display.ts, whose
 * time model (15 min saved per video, 54 min to make one, $20 a video) was a
 * different set of numbers for the same claim. There is now ONE model; the
 * plan cards and the flow both compute from it, so the landing page cannot
 * contradict itself.
 *
 * ═══ THE INPUTS ARE THE OWNER'S, VERBATIM ══════════════════════════════════
 * Owner, 2026-08-10: *"The default should be 25 base pay … ask them about how
 * many videos they are doing a day. The default should be 5 … 15 minutes to
 * edit a video, 10 minutes to film a video, and 10 minutes to post a video …
 * Ideation is like 10 minutes."*
 *
 * ⚠️ THE OWNER REFERRED TO A DOCUMENT ("the calculations from the doc I gave
 * you") THAT IS NOT IN THIS REPOSITORY. `docs/`, `tmp/` and `tmp/plans/` were
 * searched for base pay / minutes-per-video / ideation and it is not there —
 * it was pasted into a chat session and never committed. Every constant below
 * is sourced from the owner's message quoted above and NOWHERE ELSE. Do not
 * cite a document to justify changing one.
 *
 * ═══ WHICH LEGS RIPPLE ACTUALLY AUTOMATES ══════════════════════════════════
 * Owner: *"auto-editing, auto-posting, auto-warm-up, and ideation"*. FILMING
 * IS NOT ON THAT LIST and never silently joins it — a human still points a
 * camera at something. So the honest saving is EDIT + POST + IDEATE, and FILM
 * survives into the "with Ripple" column. {@link AUTOMATED_CAPABILITIES}
 * names auto-warm-up alongside them because the product does it, but it
 * contributes ZERO saved minutes here: the visitor was never asked how long
 * they spend warming accounts up, because almost nobody does it manually.
 * Counting it would be inventing time to give back.
 */
import { PLAN_LIMITS } from "@/lib/plan-features";
// `import type` only — erased at compile time, so this does NOT create a
// runtime cycle with lib/pricing-display.ts, which imports this module's
// arithmetic. Do not turn it into a value import.
import type { SoldTier } from "@/lib/pricing-display";

/**
 * ═══ THE MONTH, AND THE WEEK — DECIDED ONCE, USED EVERYWHERE ═══════════════
 *
 * A month is **30 days**, and the week is **7 days long** — a creator posting
 * every day, not a Mon–Fri working week. Both halves of that are a choice and
 * both are stated on the page.
 *
 * Why 30 and not 365/12 = 30.44, and not 4.33 weeks: the flow asks "how many
 * videos A DAY", so the month has to be a whole number of days or the headline
 * lands on a fractional video. 30 is also what the previous model used
 * (`EARNINGS_ASSUMPTIONS.daysPerMonth`), so nothing silently moved when the
 * model was replaced. It is the conservative of the two — 30 < 30.44 — which
 * is the right direction for a number in a marketing headline.
 *
 * Why 7 days and not 5: content is not a weekday job, and the whole premise of
 * the product is a posting cadence that does not stop at the weekend. A 5-day
 * week would cut every figure here by 28.6% while describing a creator this
 * product is not for.
 *
 * ⚠️ THERE IS NO SECOND MONTH LENGTH ANYWHERE IN THIS MODULE. A calculator
 * that uses 30 in one place and 4.33 weeks in another is what makes the whole
 * thing feel dishonest; a guard test asserts the constant is used, not
 * re-typed.
 */
export const DAYS_PER_MONTH = 30;
/** @see DAYS_PER_MONTH — 7, i.e. every day, not a working week. */
export const DAYS_PER_WEEK = 7;

/**
 * The longest day the plan-ceiling model will credit a creator with: 8 hours.
 *
 * ⚠️ THIS IS THE ONE CONSTANT THE OWNER DID NOT SUPPLY, AND IT EXISTS TO STOP
 * THE ARITHMETIC LYING ON ITS OWN. The old model let MAX's modelled creator
 * make 30 videos a day; at the owner's 45 min a video that is a 22.5-HOUR DAY,
 * every day, for a month. An "up to" figure resting on a physically impossible
 * schedule is not an optimistic estimate, it is a false one.
 *
 * 8 hours is a full working day and is deliberately generous given
 * {@link DAYS_PER_WEEK} is 7 — 56 hours a week. It BINDS on MAX (see
 * {@link computePlanCeiling}) and that is the point of it.
 *
 * It bounds the PLAN CARDS only. The flow never applies it: there the visitor
 * states their own day by answering the questions, and the calculator's job is
 * to reflect their answer back, not to overrule it.
 */
export const WORKDAY_MINUTES = 8 * 60;

/**
 * The four legs of making one video, in the order they happen. The flow asks
 * about each one; `AUTOMATED_LEGS` says which of them Ripple takes over.
 */
export const VIDEO_LEGS = ["ideate", "film", "edit", "post"] as const;
export type VideoLeg = (typeof VIDEO_LEGS)[number];

/**
 * The legs Ripple removes from the creator's hands. FILM is absent by design —
 * see the module header. Ordered as the owner named them.
 */
export const AUTOMATED_LEGS: readonly VideoLeg[] = ["edit", "post", "ideate"];

/**
 * What the reveal is allowed to name as automated, in the owner's words.
 *
 * `auto-warm-up` is here and NOT in {@link AUTOMATED_LEGS}: it is a real
 * capability that saves the creator no time they told us about, so it earns a
 * name on the page but no minutes in the arithmetic. `savesTime` is what keeps
 * those two facts from drifting apart.
 */
export const AUTOMATED_CAPABILITIES: readonly {
  label: string;
  leg: VideoLeg | null;
}[] = [
  { label: "Auto-editing", leg: "edit" },
  { label: "Auto-posting", leg: "post" },
  { label: "Auto-warm-up", leg: null },
  { label: "Ideation", leg: "ideate" },
];

/** One answer set. Every field is a question the flow asks. */
export interface EarningsFlowInput {
  /** Videos the creator makes in a day. */
  videosPerDay: number;
  /** Base pay per video, in whole dollars. Creators are paid per VIDEO. */
  basePayPerVideo: number;
  /** Minutes spent on each leg of one video. */
  minutesPerLeg: Record<VideoLeg, number>;
}

/**
 * The owner's defaults, verbatim. Every control opens here so a visitor can
 * click straight through the flow without typing anything.
 */
export const FLOW_DEFAULTS: EarningsFlowInput = {
  videosPerDay: 5,
  basePayPerVideo: 25,
  minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
};

/**
 * Bounds for the number inputs. Wide enough not to argue with a real creator,
 * narrow enough that the arithmetic stays finite. {@link computeEarningsFlow}
 * clamps to these, so a pasted `1e9` cannot produce a headline.
 */
export const INPUT_LIMITS = {
  videosPerDay: { min: 1, max: 50 },
  basePayPerVideo: { min: 1, max: 2_000 },
  minutesPerLeg: { min: 0, max: 480 },
} as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export interface EarningsFlowResult {
  /** The inputs after clamping, so the UI can echo what was actually used. */
  input: EarningsFlowInput;
  /** Minutes of human work in one video today — every leg. */
  minutesPerVideoToday: number;
  /** Minutes of human work in one video on Ripple — the legs it does not do. */
  minutesPerVideoWithRipple: number;
  /** The difference. Edit + post + ideate at the defaults. */
  minutesSavedPerVideo: number;
  videosPerMonth: number;
  /** Base pay for the videos they already make. */
  monthlyBasePay: number;
  hoursPerMonthToday: number;
  hoursPerMonthWithRipple: number;
  hoursSavedPerMonth: number;
  /** Whole videos the reclaimed time buys — see the note in the function. */
  extraVideosPerMonth: number;
  extraMonthlyEarnings: number;
  totalMonthlyEarnings: number;
}

/** Exact minutes → hours. Not rounded: the reveal formats, the model doesn't. */
function toHours(minutes: number): number {
  return minutes / 60;
}

/**
 * The whole model, for one creator's answers.
 *
 * ═══ HOW THE RECLAIMED TIME IS VALUED — THE CONSERVATIVE CHOICE, STATED ════
 * `extraVideosPerMonth` divides the saved minutes by {@link
 * EarningsFlowResult.minutesPerVideoToday}, i.e. by what a video costs the
 * creator TODAY — NOT by the 10 minutes it costs on Ripple.
 *
 * That is deliberate and it is the difference between a credible number and an
 * absurd one. Dividing by the post-automation cost compounds the automation
 * into the videos the automation bought you: at the defaults it turns 87.5
 * reclaimed hours into 525 extra videos and $13,125 a month, on the unstated
 * assumption that there is brand demand waiting for 675 videos a month. There
 * is no demand model here and this file will not pretend to one. Valuing the
 * hours at the creator's OWN current productivity — 45 min a video — is the
 * floor, not the ceiling, and it is what the page claims.
 *
 * `Math.floor`, not round: a fractional video is not a video, and rounding up
 * would inflate the headline for free.
 */
export function computeEarningsFlow(
  raw: EarningsFlowInput,
): EarningsFlowResult {
  const L = INPUT_LIMITS;
  const input: EarningsFlowInput = {
    videosPerDay: clamp(raw.videosPerDay, L.videosPerDay.min, L.videosPerDay.max),
    basePayPerVideo: clamp(
      raw.basePayPerVideo,
      L.basePayPerVideo.min,
      L.basePayPerVideo.max,
    ),
    minutesPerLeg: VIDEO_LEGS.reduce(
      (acc, leg) => {
        acc[leg] = clamp(
          raw.minutesPerLeg[leg],
          L.minutesPerLeg.min,
          L.minutesPerLeg.max,
        );
        return acc;
      },
      {} as Record<VideoLeg, number>,
    ),
  };

  const minutesPerVideoToday = VIDEO_LEGS.reduce(
    (sum, leg) => sum + input.minutesPerLeg[leg],
    0,
  );
  const minutesSavedPerVideo = AUTOMATED_LEGS.reduce(
    (sum, leg) => sum + input.minutesPerLeg[leg],
    0,
  );
  const minutesPerVideoWithRipple = minutesPerVideoToday - minutesSavedPerVideo;

  const videosPerMonth = input.videosPerDay * DAYS_PER_MONTH;
  const monthlyBasePay = videosPerMonth * input.basePayPerVideo;

  const savedMinutesPerMonth = videosPerMonth * minutesSavedPerVideo;
  const extraVideosPerMonth =
    minutesPerVideoToday > 0
      ? Math.floor(savedMinutesPerMonth / minutesPerVideoToday)
      : 0;
  const extraMonthlyEarnings = extraVideosPerMonth * input.basePayPerVideo;

  return {
    input,
    minutesPerVideoToday,
    minutesPerVideoWithRipple,
    minutesSavedPerVideo,
    videosPerMonth,
    monthlyBasePay,
    hoursPerMonthToday: toHours(videosPerMonth * minutesPerVideoToday),
    hoursPerMonthWithRipple: toHours(
      videosPerMonth * minutesPerVideoWithRipple,
    ),
    hoursSavedPerMonth: toHours(savedMinutesPerMonth),
    extraVideosPerMonth,
    extraMonthlyEarnings,
    totalMonthlyEarnings: monthlyBasePay + extraMonthlyEarnings,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
   THE PLAN CARDS — the same model, bounded by what each plan permits.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⚠️ LITE AUTOMATES POSTING ONLY. This is not a marketing decision, it is the
 * product: owner in lib/plan-features.ts, verbatim — *"lite is only limited to
 * api posting without auto warmup or editing"* — and
 * `PLAN_LANDING_NOT_INCLUDED_LITE` (lib/pricing-display.ts) confirms LITE gets
 * neither the video inspiration scraper nor the research agent, which are what
 * "ideation" means in this product.
 *
 * So a LITE creator still ideates, films and edits by hand. That is the entire
 * reason its ceiling is a fraction of PRO's, and it is a truthful reason.
 */
export const PLAN_AUTOMATED_LEGS: Readonly<
  Record<"free" | SoldTier, readonly VideoLeg[]>
> = Object.freeze({
  free: [],
  lite: ["post"],
  pro: AUTOMATED_LEGS,
  max: AUTOMATED_LEGS,
});

/**
 * How many BRANDS the ceiling model assumes a tier's customer serves, times
 * {@link VIDEOS_PER_BRAND_PER_DAY}. Carried over unchanged from
 * `EARNINGS_MODELLED_BRANDS`, whose docblock is worth re-reading: campaign
 * slots went `Infinity` on every sold tier in 2026-08, so this is the ONLY
 * demand-side bound left in the codebase and it is a marketing judgement, not
 * a derived limit. It must not be re-derived from `PLAN_LIMITS`.
 *
 * `free` is here because it is a real internal state (a lapsed trial) that
 * reporting surfaces still compute against; it is never displayed for sale.
 */
export const MODELLED_BRANDS: Readonly<Record<"free" | SoldTier, number>> =
  Object.freeze({ free: 1, lite: 1, pro: 3, max: 10 });

/** Videos a modelled creator makes for one brand in a day. */
export const VIDEOS_PER_BRAND_PER_DAY = 3;

export interface PlanCeiling {
  brands: number;
  /** Videos a day after all three bounds — see {@link computePlanCeiling}. */
  videosPerDay: number;
  /** Which of the three bounds actually decided `videosPerDay`. */
  boundBy: "demand" | "plan-posting-cap" | "working-day";
  minutesSavedPerVideo: number;
  hoursSavedPerMonth: number;
  extraVideosPerMonth: number;
  /** The "make up to $X/mo" headline, in whole dollars. */
  monthlyEarnings: number;
}

/**
 * The "make up to $X/mo" figure for one plan.
 *
 * Modelled on a creator answering {@link FLOW_DEFAULTS} — same $25 a video,
 * same 15/10/10/10 minutes — so the cards and the flow cannot disagree about
 * what a video costs or pays.
 *
 * `videosPerDay` is the MINIMUM of three real bounds, and `boundBy` reports
 * which one won so a reader can check the claim:
 *   1. demand — {@link MODELLED_BRANDS} x {@link VIDEOS_PER_BRAND_PER_DAY};
 *   2. the plan's own posting cap — `PLAN_LIMITS[plan].postsPerDay`, the
 *      number this product markets AND enforces;
 *   3. {@link WORKDAY_MINUTES} divided by what one video costs today.
 *
 * At the defaults bound 3 is what stops MAX: 10 videos a day, not 30.
 */
export function computePlanCeiling(plan: "free" | SoldTier): PlanCeiling {
  const flow = computeEarningsFlow(FLOW_DEFAULTS);
  const brands = MODELLED_BRANDS[plan];
  const postsPerDay = PLAN_LIMITS[plan].postsPerDay;

  const byDemand = brands * VIDEOS_PER_BRAND_PER_DAY;
  const byWorkingDay = Math.floor(
    WORKDAY_MINUTES / flow.minutesPerVideoToday,
  );
  const videosPerDay = Math.min(byDemand, postsPerDay, byWorkingDay);
  const boundBy: PlanCeiling["boundBy"] =
    videosPerDay === byDemand
      ? "demand"
      : videosPerDay === postsPerDay
        ? "plan-posting-cap"
        : "working-day";

  const minutesSavedPerVideo = PLAN_AUTOMATED_LEGS[plan].reduce(
    (sum, leg) => sum + flow.input.minutesPerLeg[leg],
    0,
  );
  const savedMinutesPerMonth =
    videosPerDay * minutesSavedPerVideo * DAYS_PER_MONTH;

  // Same conservative valuation as the flow: reclaimed time buys videos at
  // TODAY's cost per video, never at the automated one.
  const uncappedExtra = Math.floor(
    savedMinutesPerMonth / flow.minutesPerVideoToday,
  );
  // ...and the total still cannot exceed what the plan lets you POST. This
  // does not bind at the defaults; it is here so that raising the modelled
  // brands can never advertise more videos than the plan permits.
  const postingHeadroom = Math.max(
    0,
    postsPerDay * DAYS_PER_MONTH - videosPerDay * DAYS_PER_MONTH,
  );
  const extraVideosPerMonth = Math.min(uncappedExtra, postingHeadroom);

  return {
    brands,
    videosPerDay,
    boundBy,
    minutesSavedPerVideo,
    hoursSavedPerMonth: toHours(savedMinutesPerMonth),
    extraVideosPerMonth,
    monthlyEarnings: extraVideosPerMonth * flow.input.basePayPerVideo,
  };
}

/** "$3,750" — whole dollars, US separators. */
export function formatMoney(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

/** "112.5" / "25" — one decimal, trailing `.0` trimmed. */
export function formatHours(hours: number): string {
  return (Math.round(hours * 10) / 10).toLocaleString("en-US");
}
