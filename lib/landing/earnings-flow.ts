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
 * survives into the "with Ripple" column.
 *
 * ═══ WARM-UP IS A FIFTH SAVING, AND IT IS NOT PER VIDEO ════════════════════
 * Owner, 2026-09-01: *"warmup is like 10 mins per account that itd usually
 * take"*. Until then this module asserted auto-warm-up "contributes ZERO saved
 * minutes ... nobody was doing it by hand", which the owner has now
 * contradicted with a figure. {@link WARMUP_MINUTES_PER_ACCOUNT} is that
 * figure and {@link warmupAccountsForPlan} is how many accounts a plan warms.
 *
 * ⚠️ IT IS DELIBERATELY OUTSIDE THE PER-VIDEO ARITHMETIC. Warm-up is spent on
 * ACCOUNTS, not on videos, so folding it into `minutesSavedPerVideo` would
 * multiply an account cost by a video count and inflate every headline on the
 * page. It is reported as its own monthly figure and it buys no extra videos.
 * ⛔ Do not roll it into `minutesSavedPerVideo`.
 */
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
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
 * `auto-warm-up` is here and NOT in {@link AUTOMATED_LEGS}, and that is now a
 * statement about UNITS rather than about value: it saves real time — about
 * {@link WARMUP_MINUTES_PER_ACCOUNT} minutes an ACCOUNT — and a per-video list
 * is the wrong place to spend it. `leg: null` is what marks the one entry the
 * reveal must label per-account instead of per-video.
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
  /**
   * The same reclaimed time, said in the unit a creator plans in.
   *
   * ⚠️ A FIELD AND NOT ARITHMETIC AT THE CALL SITE. The typeform's result
   * chapter states "{n} minutes back per video, {h} hours a week", and
   * `hoursSavedPerMonth / DAYS_PER_MONTH * DAYS_PER_WEEK` written in JSX is
   * exactly the second month length this module's header forbids.
   */
  hoursSavedPerWeek: number;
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
    hoursSavedPerWeek: toHours(
      (savedMinutesPerMonth / DAYS_PER_MONTH) * DAYS_PER_WEEK,
    ),
    extraVideosPerMonth,
    extraMonthlyEarnings,
    totalMonthlyEarnings: monthlyBasePay + extraMonthlyEarnings,
  };
}

/**
 * WHAT A MONTH IS WORTH AT A GIVEN DAILY VOLUME.
 *
 * The result chapter's realisation beat prints three money figures from ONE
 * pay rate: what they make today, and what the same rate pays at the low and
 * the high end of the volume Ripple gets them to. Only the volume moves.
 *
 * ⚠️ IT EXISTS SO THE BEAT DOES NO ARITHMETIC OF ITS OWN. `videosPerDay *
 * DAYS_PER_MONTH * basePayPerVideo` written three times in JSX is three places
 * for a second month length to appear, which is the failure this module's
 * header names outright.
 *
 * ⛔ NOT A PROJECTION. It applies no automation, no plan and no cap — it is
 * `computeEarningsFlow`'s own `monthlyBasePay` arithmetic at a volume the
 * caller supplies, and the caller is responsible for the volume being one a
 * plan can actually post.
 *
 * Negative or non-finite input floors at 0: a month cannot pay less than
 * nothing, and `$NaN` beside real money is the one output this file bans.
 */
export function monthlyEarningsAt(
  videosPerDay: number,
  basePayPerVideo: number,
): number {
  if (!Number.isFinite(videosPerDay) || !Number.isFinite(basePayPerVideo)) {
    return 0;
  }
  const perDay = Math.max(0, Math.round(videosPerDay));
  const pay = Math.max(0, Math.round(basePayPerVideo));
  return perDay * DAYS_PER_MONTH * pay;
}

/**
 * Owner, 2026-09-19: potential income is
 * `amount made per vid × vids per deal × potential future deals`.
 *
 * Videos a day they already make, divided by the deals they already run.
 * ⛔ `deals` floors at 1 so a zero-deal answer cannot divide by zero.
 */
export function videosPerDealPerDay(
  videosPerDay: number,
  deals: number,
): number {
  const perDay = Math.max(0, videosPerDay);
  const current = Math.max(1, Math.round(deals));
  return perDay / current;
}

/**
 * How many deals this plan can carry. Pro is the hard 5-deal cap. Max is
 * unlimited, so the number is the same 10-deal illustration
 * {@link computeDealCapacityProjection} already uses — or their own count
 * when they already run more than ten.
 */
export function potentialDealsForPlan(
  plan: SoldTier,
  currentDeals: number,
): number {
  const cap = PLAN_LIMITS[plan].campaigns;
  const current = Math.max(1, Math.round(currentDeals));
  if (Number.isFinite(cap)) return cap;
  return Math.max(current, MODELLED_BRANDS.max);
}

/**
 * Videos a day at their own per-deal rate, on this plan's future deals.
 * Capped at the plan's posting limit so the graphic cannot promise more
 * than the product posts.
 */
export function dealScaledVideosPerDay(
  videosPerDay: number,
  currentDeals: number,
  plan: SoldTier,
): number {
  const perDeal = videosPerDealPerDay(videosPerDay, currentDeals);
  const deals = potentialDealsForPlan(plan, currentDeals);
  const uncapped = perDeal * deals;
  const capped = Math.min(PLAN_LIMITS[plan].postsPerDay, uncapped);
  return Math.round(capped * 10) / 10;
}

/**
 * The potential month: pay × videos-per-deal × future deals × 30.
 * Uses the same videos figure the graphic prints, so the two cannot
 * disagree. Videos are not rounded to a whole day first.
 */
export function dealScaledMonthlyIncome(
  basePayPerVideo: number,
  videosPerDay: number,
  currentDeals: number,
  plan: SoldTier,
): number {
  const videos = dealScaledVideosPerDay(videosPerDay, currentDeals, plan);
  if (!Number.isFinite(videos) || !Number.isFinite(basePayPerVideo)) {
    return 0;
  }
  const pay = Math.max(0, Math.round(basePayPerVideo));
  // ⛔ Do not round videos first. 0.5/day on Pro and 1/day on Max both
  // became "1" in {@link monthlyEarningsAt} and printed the same month.
  return Math.round(Math.max(0, videos) * DAYS_PER_MONTH * pay);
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
 * Minutes it takes to warm ONE account up by hand.
 *
 * Owner, 2026-09-01, verbatim: *"warmup is like 10 mins per account that itd
 * usually take"*. That is the whole provenance. ⛔ Do not "refine" it from a
 * document; the same warning applies here as to every other constant in this
 * module (see the module header).
 */
export const WARMUP_MINUTES_PER_PLATFORM_PER_DAY = 10;
export const WARMUP_PLATFORMS_PER_ACCOUNT_SET = 4;

/**
 * How many accounts a plan's auto-warm-up covers in a month.
 *
 * ⚠️ DERIVED FROM THE ENTITLEMENT SOURCE OF TRUTH, NEVER TYPED HERE. "Warm-up"
 * in this product is the partner's phone farm, and it rides on BOOSTED UGC
 * Deals (lib/plan/boosted-campaigns.ts, and the tombstone on `warmupsPerDay`
 * in lib/plan-features.ts). So the count of account sets a plan warms for free
 * IS {@link INCLUDED_BOOSTED_CAMPAIGNS}: LITE 0, PRO 1, MAX 3. That is also
 * exactly the owner's *"lite doesnt have warmup or editing"* — LITE reaches
 * neither the credit system nor the premium rail, so its warm-up saving is
 * structurally zero rather than zero by assertion.
 *
 * `ponytail: one warmed account set per included Deal.` The repo has no
 * accounts-per-Deal constant (the boosted handles are admin-set per campaign),
 * so this models one. If that number is ever established, it multiplies here
 * and nowhere else.
 */
export function warmupAccountsForPlan(plan: "free" | SoldTier): number {
  const included =
    INCLUDED_BOOSTED_CAMPAIGNS[
      plan.toUpperCase() as keyof typeof INCLUDED_BOOSTED_CAMPAIGNS
    ];
  return Number.isFinite(included) ? included : 0;
}

/** Minutes of hand warm-up this plan removes in a month. Zero on LITE. */
export function warmupMinutesSavedPerMonth(
  plan: "free" | SoldTier,
  activeAccountSets = warmupAccountsForPlan(plan),
  boostedAccountSets = activeAccountSets,
): number {
  const handledSets = Math.min(
    Math.max(0, Math.round(activeAccountSets)),
    Math.max(0, Math.round(boostedAccountSets)),
    warmupAccountsForPlan(plan),
  );
  return (
    handledSets *
    WARMUP_PLATFORMS_PER_ACCOUNT_SET *
    WARMUP_MINUTES_PER_PLATFORM_PER_DAY *
    DAYS_PER_MONTH
  );
}

/**
 * Owner, 2026-09-18: a VA to warm up and post is "$2 per post per platform".
 * Ripple is "$2 total across all 4 platforms". The plan beat compares the
 * visitor's own videos-a-day, times {@link DAYS_PER_MONTH}, at the VA rate.
 *
 * ⚠️ 4 IS {@link WARMUP_PLATFORMS_PER_ACCOUNT_SET}, not a second platform
 * count. The same four accounts the warm-up model already names.
 * ⛔ THE FIRST ARGUMENT IS VIDEOS A DAY, not a monthly count. The 30-day
 * multiply lives here so JSX never does it.
 */
export const VA_WARM_POST_USD_PER_POST_PER_PLATFORM = 2;
export const RIPPLE_WARM_POST_USD_PER_POST = 2;

export function vaWarmPostMonthUsd(
  videosPerDay: number,
  platforms: number = WARMUP_PLATFORMS_PER_ACCOUNT_SET,
): number {
  const perDay = Math.max(0, Math.round(videosPerDay));
  const p = Math.max(0, Math.round(platforms));
  return perDay * DAYS_PER_MONTH * p * VA_WARM_POST_USD_PER_POST_PER_PLATFORM;
}

export interface DealCapacityProjection {
  /** The visitor's current-volume result. This is the primary estimate. */
  sameVolume: PlanProjection;
  /** Deals used by the illustrative capacity scenario. */
  scenarioDeals: number;
  /** Current videos/day scaled by videos per active deal, then safely clamped. */
  scenarioVideosPerDay: number;
  /** A scenario, not a promise: pay and videos per deal are held constant. */
  capacityScenario: PlanProjection;
  dealLimit: number;
  /** True when the input model's safety bound prevents a same-rate scenario. */
  capacityLimitedByInput: boolean;
}

/**
 * Compare today's volume with a transparent higher-deal-count scenario.
 * Pro stops at its enforced five-Deal limit. Max is unlimited, so a numeric
 * ceiling would be dishonest; ten active Deals is an explicit illustration,
 * reusing the modelled Max workload already used by the generic card.
 */
export function computeDealCapacityProjection(
  raw: EarningsFlowInput,
  plan: "pro" | "max",
  rawActiveDeals: number,
): DealCapacityProjection {
  const activeDeals = Math.max(1, Math.round(rawActiveDeals));
  const dealLimit = PLAN_LIMITS[plan].campaigns;
  const scenarioDeals = Number.isFinite(dealLimit)
    ? dealLimit
    : Math.max(activeDeals, MODELLED_BRANDS.max);
  const perDealVideosPerDay = raw.videosPerDay / activeDeals;
  const desiredScenarioVideosPerDay = perDealVideosPerDay * scenarioDeals;
  const requestedScenarioVideosPerDay = Math.min(
    INPUT_LIMITS.videosPerDay.max,
    Math.max(INPUT_LIMITS.videosPerDay.min, desiredScenarioVideosPerDay),
  );
  const capacityScenario = computePersonalizedPlanProjection(
    { ...raw, videosPerDay: requestedScenarioVideosPerDay },
    plan,
  );

  return {
    sameVolume: computePersonalizedPlanProjection(raw, plan),
    scenarioDeals,
    scenarioVideosPerDay: capacityScenario.input.videosPerDay,
    capacityScenario,
    dealLimit,
    capacityLimitedByInput:
      desiredScenarioVideosPerDay > INPUT_LIMITS.videosPerDay.max,
  };
}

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

/* ══════════════════════════════════════════════════════════════════════════
   THE PERSONALISED PER-PLAN PROJECTION — the visitor's own answers, bounded
   by what the plan they are looking at can actually do.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⚠️ THIS IS NOT {@link computePlanCeiling} WITH DIFFERENT NUMBERS, AND THE
 * DIFFERENCE IS THE WHOLE POINT.
 *
 * `computePlanCeiling` answers "what could a MODELLED creator make on this
 * plan" and its volume comes from {@link MODELLED_BRANDS} — a marketing
 * judgement about how many brands a tier's customer serves. Feeding a real
 * visitor's answers through it would silently substitute that modelled brand
 * count for the volume they just told us, which is the one number on the
 * screen that is theirs.
 *
 * So this function reuses the SHAPE and none of the demand model: the
 * visitor's stated `videosPerDay` is the volume, full stop.
 *
 * ═══ THE CAP IS ON THE UPLIFT. IT IS NEVER ON THE BASE PAY. ════════════════
 * Owner ruling: *"cap projections per plan based on plan posting"*. Read
 * literally against `basePay` that produces a projection BELOW the visitor's
 * current income — at 50 videos a day it showed LITE at $30,000 against a
 * stated $37,500 — because it implies a creator already posting 50 a day stops
 * posting 10 of them the moment they buy LITE. They don't; those videos stay
 * MANUAL. They still earn, they just get no uplift.
 *
 * `basePay` is therefore a statement of fact about today and is never capped.
 * Two posting-derived caps sit on the uplift instead:
 *   1. only the videos the plan will actually publish save any time, and
 *   2. the reclaimed hours cannot buy more videos than the plan has posting
 *      headroom left to publish.
 *
 * The invariant `total >= basePay`, and `Number.isFinite(total)`, hold for
 * EVERY input inside {@link INPUT_LIMITS}. Both are pinned by test.
 *
 * ⚠️ `minutesPerVideoToday === 0` IS A LEGAL ANSWER — every leg's
 * `INPUT_LIMITS.minutesPerLeg.min` is `0` — and `floor(0 / 0)` is `NaN`, which
 * would render `$NaN` on every card. It short-circuits to zero uplift, exactly
 * as {@link computeEarningsFlow} already does. That is NOT the same as
 * `film: 0` with the automated legs non-zero, which is a sensible answer and
 * keeps working.
 */
export interface PlanProjection {
  plan: "free" | SoldTier;
  /** The clamped answers this projection was computed from. */
  input: EarningsFlowInput;
  /** Human minutes in one video today, all four legs. Plan-free. */
  minutesPerVideoToday: number;
  /** Minutes THIS plan takes off one video — `PLAN_AUTOMATED_LEGS`. */
  minutesSavedPerVideo: number;
  /** What the plan will publish, per day: `min(stated, postsPerDay)`. */
  videosAutomatedPerDay: number;
  /** The remainder, per day. Still earns; simply gets no uplift. */
  videosManualPerDay: number;
  postsPerDay: number;
  hoursSavedPerMonth: number;
  /** Account sets this plan warms up for free. Zero on LITE. */
  warmupAccounts: number;
  /**
   * Minutes of hand warm-up this plan removes in a month.
   * ⛔ NOT in `hoursSavedPerMonth` and NOT in `extraVideosPerMonth` — warm-up
   * is spent per ACCOUNT, and multiplying it by a video count would inflate
   * every figure on the page. See the module header.
   */
  warmupMinutesSaved: number;
  /** Videos the reclaimed hours would buy if posting were unlimited. */
  uncappedExtraVideos: number;
  /** Videos a month the plan has left to publish after their own volume. */
  postingHeadroom: number;
  extraVideosPerMonth: number;
  /** ⛔ NEVER capped. What they already earn. */
  monthlyBasePay: number;
  extraMonthlyEarnings: number;
  /** `monthlyBasePay + extraMonthlyEarnings`. Always `>= monthlyBasePay`. */
  totalMonthlyEarnings: number;
  /**
   * Which constraint actually held the uplift down, with a STATED precedence
   * so the card's explanation is not decided by whichever `if` a builder wrote
   * first. The posting cap wins over headroom because it is the one the
   * visitor can act on, and both are true at once whenever the cap binds.
   */
  boundBy: "none" | "posting-cap" | "posting-headroom" | "missing-leg";
}

/** The most minutes any sold plan can take off one video, for these answers. */
function bestMinutesSaved(input: EarningsFlowInput): number {
  return Math.max(
    ...(Object.keys(PLAN_AUTOMATED_LEGS) as ("free" | SoldTier)[]).map((p) =>
      PLAN_AUTOMATED_LEGS[p].reduce((sum, leg) => sum + input.minutesPerLeg[leg], 0),
    ),
  );
}

export function computePersonalizedPlanProjection(
  raw: EarningsFlowInput,
  plan: "free" | SoldTier,
  boostedAccountSets = 0,
): PlanProjection {
  // Clamping, the month length and `minutesPerVideoToday` all come from the
  // one model. Nothing here re-derives an input.
  const flow = computeEarningsFlow(raw);
  const input = flow.input;
  const postsPerDay = PLAN_LIMITS[plan].postsPerDay;

  const minutesSavedPerVideo = PLAN_AUTOMATED_LEGS[plan].reduce(
    (sum, leg) => sum + input.minutesPerLeg[leg],
    0,
  );

  const videosAutomatedPerDay = Math.min(input.videosPerDay, postsPerDay);
  const videosManualPerDay = input.videosPerDay - videosAutomatedPerDay;

  const savedMinutesPerMonth =
    videosAutomatedPerDay * DAYS_PER_MONTH * minutesSavedPerVideo;

  // Same conservative valuation as the flow: reclaimed time buys videos at
  // TODAY's cost per video, never at the automated one. Guarded against the
  // all-zero-minutes answer, which is legal and divides by zero.
  const uncappedExtraVideos =
    flow.minutesPerVideoToday > 0
      ? Math.floor(savedMinutesPerMonth / flow.minutesPerVideoToday)
      : 0;

  const postingHeadroom = Math.max(
    0,
    (postsPerDay - videosAutomatedPerDay) * DAYS_PER_MONTH,
  );
  const extraVideosPerMonth = Math.min(uncappedExtraVideos, postingHeadroom);
  const extraMonthlyEarnings = extraVideosPerMonth * input.basePayPerVideo;

  const boundBy: PlanProjection["boundBy"] =
    videosManualPerDay > 0
      ? "posting-cap"
      : uncappedExtraVideos > postingHeadroom
        ? "posting-headroom"
        : // ⚠️ Generated from the MINUTES, never from the plan's name: when
          // `edit` and `ideate` are answered `0`, every plan saves the same
          // minutes and "this plan automates less" is simply false.
          minutesSavedPerVideo < bestMinutesSaved(input)
          ? "missing-leg"
          : "none";

  return {
    plan,
    input,
    minutesPerVideoToday: flow.minutesPerVideoToday,
    minutesSavedPerVideo,
    videosAutomatedPerDay,
    videosManualPerDay,
    postsPerDay,
    hoursSavedPerMonth: toHours(savedMinutesPerMonth),
    warmupAccounts: warmupAccountsForPlan(plan),
    warmupMinutesSaved: warmupMinutesSavedPerMonth(
      plan,
      boostedAccountSets,
      boostedAccountSets,
    ),
    uncappedExtraVideos,
    postingHeadroom,
    extraVideosPerMonth,
    monthlyBasePay: flow.monthlyBasePay,
    extraMonthlyEarnings,
    totalMonthlyEarnings: flow.monthlyBasePay + extraMonthlyEarnings,
    boundBy,
  };
}

/**
 * Which plan is the better BUY at these answers — decided NET of the
 * subscription price, never gross.
 *
 * PRO and MAX automate the identical legs (`PLAN_AUTOMATED_LEGS`); MAX buys
 * `postsPerDay` 100 against PRO's 60 and costs $200/month more. On a GROSS
 * comparison a low `basePayPerVideo` hands the visitor MAX for a $13/month
 * gain against a $200/month price rise, which is not a recommendation, it is a
 * mis-sale. The headline figure stays gross — it is what they would earn — but
 * the recommendation is net, because that is the decision being made.
 *
 * ⚠️ PRICES ARRIVE AS AN ARGUMENT AND ARE NOT IMPORTED. `lib/pricing-display`
 * imports this module's arithmetic as a VALUE; importing its prices back would
 * close a runtime cycle. The module header says so and this is the function
 * most likely to break it.
 *
 * Ties resolve to the plan listed first in `plans`, i.e. the cheaper one —
 * which is the correct default when two tiers earn the same money.
 */
export function pickBestPlanNetOfPrice<P extends string>(
  raw: EarningsFlowInput,
  plans: readonly P[],
  monthlyPrice: Readonly<Record<P, number>>,
): { plan: P; tiedWith: P[] } {
  const net = new Map<P, number>();
  for (const plan of plans) {
    const projection = computePersonalizedPlanProjection(
      raw,
      plan as unknown as "free" | SoldTier,
    );
    net.set(plan, projection.totalMonthlyEarnings - monthlyPrice[plan]);
  }
  let leader = plans[0];
  for (const plan of plans) {
    if (net.get(plan)! > net.get(leader)!) leader = plan;
  }
  return {
    plan: leader,
    tiedWith: plans.filter((p) => p !== leader && net.get(p) === net.get(leader)),
  };
}

/**
 * Do these answers describe a day that does not exist?
 *
 * `INPUT_LIMITS` deliberately permits 50 videos a day at 45 minutes each — a
 * 37.5-HOUR day — because the owner ruled the cap is POSTING, not an 8-hour
 * day, and the model reflects the visitor's own statement back rather than
 * overruling it. The arithmetic therefore stands. What must not happen is the
 * PAGE asserting that day as a fact about them: above 1,440 minutes the reveal
 * withholds the hours CLAIM and asks them to check their minutes. Nothing is
 * silently rewritten, and the money figures are still computed and shown.
 */
export function exceedsPhysicalDay(input: EarningsFlowInput): boolean {
  const flow = computeEarningsFlow(input);
  return flow.input.videosPerDay * flow.minutesPerVideoToday > 24 * 60;
}

/* ══════════════════════════════════════════════════════════════════════════
   THE DAY, RECOMPUTED — how many videos ONE plan's automation fits into the
   time budget the visitor already told us they spend.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⛳ WHY THIS EXISTS, AND WHAT IT REPLACES.
 *
 * Owner, 2026-09-04, reading the realisation beat's "make 10 to 20": *"is the
 * 10-20 number the calculation or is the amount you set as default? You
 * shouldnt use default numbers, use calculations from the quesitons"*, and
 * then, naming the calculation he wanted: *"for the typeform are you
 * calculating how many more posts they could make with pro and max by using
 * their recording time, and then subtracting their editing time, warmup time,
 * inspo time since ripple covers it?"*
 *
 * The band it replaces multiplied the stated day by a constant (a `GROWTH_
 * FLOOR` of 2 and a `GROWTH_CEILING` of 4, both deleted with this function's
 * arrival). That is a DEFAULT wearing a calculation's clothes: two creators
 * with the same output and completely different edit times got the same
 * promise. This function makes the promise out of their four answers.
 *
 * THE ARITHMETIC, IN ONE LINE PER STEP:
 *   1. `minutesPerVideoToday` = ideate + film + edit + post. Their real cost
 *      of one video, all four legs, exactly as answered.
 *   2. `minutesPerDayToday` = that, times the videos a day they stated. This
 *      is the TIME BUDGET, and it is the only thing carried forward: Ripple
 *      does not give anybody a longer day, it gives them a cheaper video.
 *   3. the cost of one video on this plan = the same video with the legs THIS
 *      plan automates removed (`PLAN_AUTOMATED_LEGS` — post everywhere, plus
 *      ideate on Pro and Max) — except EDITING, which is credit-metered and
 *      therefore covered only on as many videos as the credits pay for. See
 *      {@link PlanEditingBudget}. Filming is never removed.
 *   4. `uncappedVideosPerDay` = floor(budget / cost). The same hours, at the
 *      cheaper price.
 *   5. capped by `PLAN_LIMITS[plan].postsPerDay`, because a number the plan
 *      cannot publish is not an answer, it is a lie the checkout cannot honour.
 *
 * ⚠️ FILM IS THE DIVISOR AND IT MAY NOT BE ZERO. `film: 0` on Pro or Max makes
 * the cost of a video zero and the division infinite. The question now
 * REQUIRES a minute ({@link FILM_MIN_MINUTES}, which is the `min` on that
 * screen's input); an answer that still arrives at zero — a hand-edited
 * localStorage payload — sets {@link PlanVideoDay.filmMissing} and yields zero
 * videos, so the beat says "check your minutes" rather than printing Infinity.
 * ⛔ It is NOT silently defaulted to anything.
 */
export const FILM_MIN_MINUTES = 1;

/* ── AND THE SECOND HALF OF IT: EDITING IS BOUGHT, NOT GIVEN ───────────────
 *
 * Owner, 2026-09-04, reading a build where PRO and MAX both said 22 videos a
 * day: *"I swear pro and max are different, max has more features than pro
 * that reduce time more doesnt it?"*
 *
 * They are, and the first model missed WHY. It removed the whole EDIT leg from
 * every video on both tiers, because both tiers "include editing" — so the two
 * differed only once PRO's posting cap bound, and below that they were
 * identical by construction. But editing is CREDIT-METERED: an edit costs
 * credits, PRO includes 90 a month and MAX 190, and the boosted posts the
 * visitor asked for are spending from the same allotment. A plan therefore
 * edits only as many videos a month as its leftover credits pay for, and MAX
 * pays for more than twice as many.
 *
 * So `computePlanVideoDay` takes a BUDGET as well as a plan, and the caller
 * that knows the rates ({@link file://components/pricing/flow/recommend.ts})
 * is the one that fills it in. This module stays free of the rate table on
 * purpose: it does time, and a second copy of "an edit is 4 credits" here is
 * the exact defect `__tests__/flow-recommender-has-no-literals.guard.test.ts`
 * exists to prevent.
 */
export interface PlanEditingBudget {
  /**
   * 0..1 — the share of their videos they asked Ripple to EDIT for them.
   *
   * ⚠️ A SHARE AND NOT A COUNT, because the whole point of the beat is that
   * the month GROWS. Someone who wants half their videos edited wants half of
   * the bigger month edited too; carrying their stated absolute forward would
   * quietly shrink the ask every time the model made them more productive.
   */
  editedShare: number;
  /**
   * Videos a MONTH this plan's credits can pay to edit, AFTER the boosted
   * posts they asked for are paid for. 0 for a tier outside the credit system.
   */
  maxEditedPerMonth: number;
}

/**
 * The default: Ripple edits nothing. ⚠️ NOT "Ripple edits everything" — a
 * caller with no budget in hand does not know that any edit was bought, and
 * assuming the generous case is how the old model came to promise Lite-like
 * creators a Pro-sized day. Every product call site passes a real budget.
 */
export const NO_EDITING_BUDGET: PlanEditingBudget = Object.freeze({
  editedShare: 0,
  maxEditedPerMonth: 0,
});

/**
 * How far ahead of PRO's day MAX must be before MAX is the recommendation.
 *
 * ⛔ NOT A GROWTH MULTIPLIER — the thing the owner deleted on 2026-09-04 was a
 * constant that MADE UP a number ("your day, times four"). This makes up
 * nothing: both days either side of the comparison are computed from the
 * visitor's own answers, and this is only the margin at which the difference
 * between two computed figures is worth a bigger bill. Below it the two plans
 * are, for this creator, the same plan.
 *
 * ⛳ THE 10% IS THE OWNER'S OWN FIGURE, not a tuned one: the brief for this
 * chapter names it — *"Max when videos(Max) is at least 10% above
 * videos(Pro)"*. Written here so the next reader does not mistake a stated
 * threshold for an invented one and delete it the way `GROWTH_FLOOR` went.
 */
export const MAX_UPLIFT_SHARE = 0.1;

/**
 * ⛳ HOW MUCH OF THE **FIND IDEAS** LEG EACH PLAN REALLY TAKES OFF THEM.
 *
 * Owner, 2026-09-04: *"why is pro and max the same"* and *"is there a piece of
 * information you dont have thats making max and pro posting the same"*. There
 * is, and this is it. The ideation leg is served by two different products:
 * the INSPIRATION LIBRARY, which Pro and Max both get, and the AI RESEARCH
 * AGENT, which is `RESEARCH_AGENT_PLANS` in lib/plan-entitlement.ts and is MAX
 * ONLY. `PLAN_AUTOMATED_LEGS` cannot express that — it is a list, so a leg is
 * in or out — and while it was the only dial, Pro and Max removed the same
 * ideation minutes and the two tiers modelled identically whenever the credits
 * happened to tie.
 *
 * ⛳ THE OWNER GAVE THE NUMBERS, 2026-09-05, and these are his own words:
 * *"For the pro it probably saves this: instead of, let's say, 10 minutes
 * finding an idea, they could probably only spend 5 minutes. For max bring
 * that number down to 2.5 minutes."*
 *
 * He stated the time they STILL SPEND; this constant is the time Ripple TAKES,
 * so it is his figure read the other way round: half of 10 left on Pro is a
 * covered share of **0.5**, and a quarter of 10 left on Max is **0.75**. Read
 * it back and the arithmetic has to reproduce his sentence exactly — a
 * 10-minute find-ideas leg leaves 5 on Pro and 2.5 on Max. ⛔ NEITHER FIGURE
 * IS A DEFAULT. Both are the ruling, and the RATIO rather than the ten is what
 * generalises: their own number halved on Pro and quartered on Max.
 *
 * ⛔ LITE STAYS 0. Lite has neither the library nor the agent, and
 * `PLAN_AUTOMATED_LEGS.lite` is `["post"]`, so this entry is never even read
 * for it. It is written down so the record covers all four tiers.
 *
 * ⚠️ ONE SOURCE, THREE READERS. `computePlanVideoDay` subtracts it from the
 * cost of a video (so the hero and the videos-a-day columns are this constant
 * compounded), and the same number comes back out as `coverage.ideate`, which
 * is what the time bar draws the find-ideas segment's hollow half from. There
 * is no second copy of it to disagree with.
 */
export const IDEATION_COVERED_SHARE: Readonly<
  Record<"free" | SoldTier, number>
> = Object.freeze({ free: 0, lite: 0, pro: 0.5, max: 0.75 });

/*
 * ⬅️ `minutesPerVideoOnPlan(input, plan)` DELETED 2026-09-04, with the credit
 * metering above. It subtracted EVERY automated leg including the edit one, so
 * it answered "what a video costs if Ripple edits it" and was read as "what a
 * video costs" — a second, more generous model of the same fact living beside
 * the real one. `computePlanVideoDay(...).minutesPerVideoOnPlan` is the figure,
 * and it weights the edit leg by what the credits actually bought.
 */

export interface PlanVideoDay {
  plan: "free" | SoldTier;
  /** The clamped answers this was computed from. */
  input: EarningsFlowInput;
  /** Videos a day they stated. The number the beat jumps FROM. */
  videosPerDayToday: number;
  /** All four legs, in minutes. */
  minutesPerVideoToday: number;
  /** The legs this plan removes from ONE AVERAGE video, in minutes. */
  minutesSavedPerVideo: number;
  /**
   * What one average video still costs them on this plan. Filming, at least.
   *
   * ⚠️ ROUNDED TO A WHOLE MINUTE, and it has to be. Since editing became a
   * SHARE of the video rather than a whole leg (2026-09-04) this figure is
   * genuinely fractional — a real answer set produced 27.62962962962963 — and
   * the time bar prints it as "{minutes} min" beside four whole-minute legs
   * the visitor typed themselves. The bar's own widths come from
   * {@link PlanVideoDay.coverage}, which stays exact, so nothing is measured
   * from the rounded number.
   */
  minutesPerVideoOnPlan: number;
  /** Their whole day today, in minutes. The budget every figure divides. */
  minutesPerDayToday: number;
  /** Budget ÷ cost, before the plan's posting limit is applied. */
  uncappedVideosPerDay: number;
  /** `PLAN_LIMITS[plan].postsPerDay`. */
  postsPerDay: number;
  /** The answer: the same hours, at this plan's cost per video. */
  videosPerDay: number;
  /**
   * The same answer unrounded, for a bar's WIDTH.
   *
   * ⚠️ WIDTHS ONLY, NEVER A LABEL. Two figures for one fact is how a hero
   * saying "9 a day" ends up over a bar labelled "9.4"; the graphic draws this
   * and prints {@link PlanVideoDay.videosPerDay}.
   */
  videosPerDayExact: number;
  /** True when {@link PlanVideoDay.postsPerDay} is what held it down. */
  cappedByPlan: boolean;
  /** True when the plan's CREDITS, not the clock, held the editing down. */
  cappedByCredits: boolean;
  /** True when filming is zero and the division could not be made. */
  filmMissing: boolean;
  /** 0..1 — the share of their videos they asked Ripple to edit. */
  editedShare: number;
  /** Videos a month this plan's spare credits could edit. */
  maxEditedPerMonth: number;
  /** Videos a month this plan actually edits for them. */
  editedPerMonth: number;
  /**
   * ⛳ VIDEOS A MONTH THEY **ASKED** RIPPLE TO EDIT, against the month this
   * plan gets them to. The time bar labels the edit leg "{covered} of
   * {requested} edited for you" (owner, 2026-09-04: *"why is editing not
   * covered and chekced off when max campaign allwos auto editing"*), and a
   * label that quoted their stated ABSOLUTE against a bigger month would read
   * as a shortfall the plan did not cause.
   * ⛔ NOT the bar's geometry: the segment is drawn from
   * {@link PlanVideoDay.coverage}, which is the minutes Ripple really takes,
   * so the two halves still sum to `minutesPerVideoOnPlan`.
   */
  editsRequestedPerMonth: number;
  /**
   * 0..1 — `editedPerMonth / videosPerMonth`. The fraction of the EDIT leg
   * this plan really takes off them, which is what the time bar must draw.
   */
  editCoverage: number;
  /** Per leg, the fraction of it Ripple covers. The time bar's own input. */
  coverage: Readonly<Record<VideoLeg, number>>;
  /** Videos a month, at {@link PlanVideoDay.videosPerDay}. */
  videosPerMonth: number;
  /** Base pay times the month they make today. Never capped: it is a fact. */
  monthlyEarningsToday: number;
  /** Base pay times the month this plan gets them to. */
  monthlyEarningsOnPlan: number;
  /**
   * Hours a month they stop spending, at TODAY's volume.
   * ⛔ Not the hours freed by the extra videos — those hours are spent making
   * them. This is "the same month, minus the work Ripple took".
   */
  hoursSavedPerMonth: number;
}

/** 0..1, and never `NaN`. */
function share01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * One plan's day, out of the visitor's own four answers and its own credits.
 * PURE.
 *
 * THE EQUATION IT SOLVES. `N` is videos a MONTH; `B` is the time budget they
 * already spend; `h` is what one video costs their own hands once the legs
 * this plan always automates are gone; `e` is their edit minutes; `s` is the
 * share they want edited and `E` the videos a month the credits can edit:
 *
 *     N·h + (N − min(N·s, E))·e = B
 *
 * Two cases, and which one holds is decided rather than assumed:
 *   A  the credits are not binding (N·s ≤ E) → N = B / (h + e·(1 − s))
 *   B  the credits ran out (N·s > E)         → N = (B + E·e) / (h + e)
 *
 * ⚠️ CASE B IS WHERE PRO AND MAX SEPARATE, and it is the owner's *"max has
 * more features than pro that reduce time more"*. Same `h`, same `e`, same
 * `s` — a bigger `E`, so a bigger month. Below case B they genuinely tie, and
 * the screen says so rather than inventing a gap.
 */
export function computePlanVideoDay(
  raw: EarningsFlowInput,
  plan: "free" | SoldTier,
  editing: PlanEditingBudget = NO_EDITING_BUDGET,
): PlanVideoDay {
  const flow = computeEarningsFlow(raw);
  const input = flow.input;
  const automated = PLAN_AUTOMATED_LEGS[plan];
  const editMinutes = input.minutesPerLeg.edit;
  const editIsAutomated = automated.includes("edit");

  // Minutes this plan takes off EVERY video whatever they asked for: posting
  // on every sold tier, plus ideation on the tiers with the library. Editing
  // is deliberately absent — it is bought below, one video at a time.
  /**
   * ⚠️ IDEATION IS A SHARE NOW, NOT A WHOLE LEG. See
   * {@link IDEATION_COVERED_SHARE}: the research agent is MAX-only, so the two
   * credit-metered tiers do not necessarily take the same find-ideas minutes.
   * Posting stays whole — a post is posted or it is not.
   */
  const ideationCovered = automated.includes("ideate")
    ? share01(IDEATION_COVERED_SHARE[plan])
    : 0;
  const alwaysSaved = automated.reduce(
    (sum, leg) =>
      leg === "edit"
        ? sum
        : leg === "ideate"
          ? sum + input.minutesPerLeg.ideate * ideationCovered
          : sum + input.minutesPerLeg[leg],
    0,
  );
  /** `h` — one video, minus what the plan always covers, minus the edit leg. */
  const handsCost = flow.minutesPerVideoToday - alwaysSaved - editMinutes;
  /** `B` — the month they already work. The only thing carried forward. */
  const budget =
    input.videosPerDay * flow.minutesPerVideoToday * DAYS_PER_MONTH;
  const postsPerDay = PLAN_LIMITS[plan].postsPerDay;

  const editedShare = editIsAutomated ? share01(editing.editedShare) : 0;
  const maxEditedPerMonth = editIsAutomated
    ? Math.max(0, Math.floor(editing.maxEditedPerMonth))
    : 0;

  // ⚠️ FILMING IS THE DIVISOR. `handsCost` is filming PLUS the find-ideas
  // minutes the plan does not take (see {@link IDEATION_COVERED_SHARE}: Pro
  // leaves them half of it, Max a quarter), so a hand-edited `film: 0` now
  // collapses the division only when the leftover ideation is zero too. The
  // question requires a minute; an answer that still arrives at zero yields no
  // videos and the beat asks them to check it. ⛔ Never silently defaulted.
  const filmMissing = handsCost <= 0;

  let monthUncapped = 0;
  let cappedByCredits = false;
  if (!filmMissing) {
    const costIfCreditsCover = handsCost + editMinutes * (1 - editedShare);
    const caseA = budget / costIfCreditsCover;
    if (caseA * editedShare <= maxEditedPerMonth) {
      monthUncapped = caseA;
    } else {
      monthUncapped =
        (budget + maxEditedPerMonth * editMinutes) / (handsCost + editMinutes);
      cappedByCredits = true;
    }
  }

  const uncappedVideosPerDayExact = monthUncapped / DAYS_PER_MONTH;
  const uncappedVideosPerDay = Math.floor(uncappedVideosPerDayExact);
  const videosPerDay = Math.min(uncappedVideosPerDay, postsPerDay);
  const videosPerMonth = videosPerDay * DAYS_PER_MONTH;

  // What the plan really edits, against the month it really posts.
  const editedPerMonth = Math.min(
    maxEditedPerMonth,
    Math.floor(videosPerMonth * editedShare),
  );
  const editCoverage =
    videosPerMonth > 0 ? share01(editedPerMonth / videosPerMonth) : 0;

  const coverage = Object.fromEntries(
    VIDEO_LEGS.map((leg) => [
      leg,
      leg === "edit"
        ? editCoverage
        : leg === "ideate"
          ? ideationCovered
          : automated.includes(leg)
            ? 1
            : 0,
    ]),
  ) as Record<VideoLeg, number>;

  const minutesSavedPerVideo = alwaysSaved + editMinutes * editCoverage;

  return {
    plan,
    input,
    videosPerDayToday: input.videosPerDay,
    minutesPerVideoToday: flow.minutesPerVideoToday,
    minutesSavedPerVideo,
    minutesPerVideoOnPlan: Math.max(
      0,
      Math.round(flow.minutesPerVideoToday - minutesSavedPerVideo),
    ),
    minutesPerDayToday: input.videosPerDay * flow.minutesPerVideoToday,
    uncappedVideosPerDay,
    postsPerDay,
    videosPerDay,
    videosPerDayExact: Math.min(uncappedVideosPerDayExact, postsPerDay),
    cappedByPlan: !filmMissing && uncappedVideosPerDay > postsPerDay,
    cappedByCredits,
    filmMissing,
    editedShare,
    maxEditedPerMonth,
    editedPerMonth,
    editsRequestedPerMonth: Math.floor(videosPerMonth * editedShare),
    editCoverage,
    coverage,
    videosPerMonth,
    monthlyEarningsToday: flow.monthlyBasePay,
    monthlyEarningsOnPlan:
      videosPerDay * DAYS_PER_MONTH * input.basePayPerVideo,
    // The month they already work, minus the legs this plan takes off it. Same
    // volume on both sides, which is what makes it "hours back" rather than
    // "hours you now spend differently".
    hoursSavedPerMonth: toHours(
      input.videosPerDay * minutesSavedPerVideo * DAYS_PER_MONTH,
    ),
  };
}
