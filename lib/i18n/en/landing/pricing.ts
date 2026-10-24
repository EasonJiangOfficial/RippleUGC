/**
 * lib/i18n/en/landing/pricing.ts — THE PRICING FLOW'S ENGLISH STRINGS.
 *
 * Owner, 2026-08-31: *"also have it on the landing page nav bar too to
 * translate the landing page"*. This fragment covers the money half of that
 * page: `components/pricing/PlanEarningsBadge.tsx` (`badge.*`, `flow.capacity.*`),
 * the Monthly / Yearly toggle on the landing cards (`flow.cards.*`), and the
 * shared pricing prose the landing cards render (`plan.*`, `trial.*`).
 *
 * ⛔ THE EARNINGS TYPEFORM IS GONE (owner, 2026-10-23: *"get rid of the
 * typeform thing and just show the pricing cards"*). Its screens and the
 * `flow.*` keys only they read were deleted from all five catalogues. Do not
 * re-add a `flow.*` key without a reader.
 *
 * ═══ FOUR PREFIXES, AND ONLY FOUR ═════════════════════════════════════════
 * `flow.` `badge.` `plan.` `trial.`. The sibling fragments (`./page`,
 * `./demo`) own every other prefix; the spread in `./index` makes a collision
 * a TYPE error rather than a silent last-one-wins.
 *
 * ═══ WHOLE SENTENCES, NEVER FRAGMENTS ═════════════════════════════════════
 * A translator handed "videos over" and "base pay each." as separate strings
 * cannot put them in Hindi word order — the sentence is unorderable. So each
 * sentence is ONE key with `{token}`s, and the component interpolates. That also fixes Urdu money: `translate()` wraps
 * every substituted value in FSI…PDI, so `$266.50` cannot be reordered to
 * `266.50$` — but only if the `$` arrives INSIDE the value (it does; the
 * formatters produce it) or inside the catalogue string beside its token.
 * A raw `$` literal glued beside `{value}` in JSX would still flip.
 *
 * ═══ WHAT IS DELIBERATELY ABSENT ══════════════════════════════════════════
 * Brand names (RippleUGC, Ripple, Instagram, TikTok, YouTube, Facebook,
 * Google Drive) and plan tier names (Ripple Lite, Creator Pro, Ripple Max)
 * are the same in every language. They are annotated `i18n-exempt` at the
 * call site instead of translated here.
 *
 * ═══ `plan.*` AND `trial.*` ARE A COPY, AND A TEST KEEPS THEM HONEST ══════
 * Those two prefixes MIRROR strings that `lib/pricing-display.ts`,
 * `lib/plan-features.ts` and `app/trial-copy.ts` already export and that
 * `/pricing` and `/pricing/decide` also render. The shared modules stay the
 * SOURCE OF TRUTH; this file is a translation of them. Copying prose is how
 * two surfaces drift apart silently, so
 * `lib/i18n/__tests__/landing-pricing-copy-matches-source.test.ts` asserts
 * every English value here is byte-identical to what the module exports once
 * the `{token}`s are resolved against the same constants.
 *
 * ⚠️ `/pricing` DOES NOT MOUNT `EditorLocaleProvider`, and that is fine.
 * `useEditorT` falls back to English outside a provider, so `/pricing` and
 * `/pricing/decide` render exactly as they do today. Only the landing page
 * translates.
 */
import { TRIAL_GRANT_EDITS } from "@/lib/credits/trial-grant";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import type { Translator, Vars } from "@/lib/i18n/catalogue";

export const landingPricing = {
  "flow.capacity.scenario": "At {deals} active Deals ({videos} videos/day), keeping your videos per Deal, pay, and time per video the same: {scenario}/mo scenario. {limit}",
  "flow.capacity.limit": "That is {plan}'s UGC Deal limit.",
  // UI-2 (2026-10-22): the scenario can run past the plan's daily posting cap
  // (Pro 3 Deals at 5 a Deal is 15 a day on a 10-a-day plan). Said, not hidden.
  // No cap figure here: the card's own list already prints posts a day, and a
  // figure gets one home (owner 2026-10-20).
  "flow.capacity.manual": "Past {plan}'s daily posting limit, {manual} a day would stay manual.",

  // ── The Monthly / Yearly toggle over the landing cards ──────────────────
  // The yearly view's sub-line. ⚠️ A SECOND KEY RATHER THAN A REUSE OF
  // `pricing.yearlyBilling`: that one starts "or ${monthly}/mo billed
  // yearly...", which is what you say when the MONTHLY price is the big
  // number. On the yearly view the per-month figure above it is already the
  // yearly one, and "or $124/mo billed yearly" under $124/mo is nonsense.
  "flow.cards.billedYearly": "Billed yearly, ${total} a year, {percent}% off",
  "flow.cards.monthly": "Monthly",
  "flow.cards.yearly": "Yearly",
  "flow.cards.intervalAria": "Show yearly prices instead of monthly",

  // ── PlanEarningsBadge ───────────────────────────────────────────────────
  "badge.cta": "Make up to {amount}+/mo",
  "badge.why": "Why {amount}+/mo?",
  // The plan name is a TOKEN, not a prefix concatenated in JSX: a translator
  // has to be free to put it somewhere other than the front.
  "badge.assumption":
    "{plan}: {videosPerDay} videos/day × {minutesSaved} min automated × {days} days = {hoursBack} hrs back, reinvested at {minutesPerVideo} min a video and {basePay} base pay.",
  // Three whole sentences rather than one sentence with a swapped-in clause.
  // The clause ("an 8-hour day") is not orderable inside a translated
  // sentence, and English grammar is not a contract other languages signed.
  "badge.bound.postingCap":
    "Bound by this plan's posting cap. Rough estimate; you still need the campaigns.",
  "badge.bound.workingDay":
    "Bound by an 8-hour day. Rough estimate; you still need the campaigns.",
  "badge.bound.brands":
    "Bound by the brands modelled. Rough estimate; you still need the campaigns.",

  // ── The PERSONALISED badge, once the visitor has run the typeform ──────
  // ⚠️ A DIFFERENT SENTENCE FROM `badge.cta`, ON PURPOSE. The generic figure
  // is "up to, for a modelled creator"; this one is "for you, at the volume
  // you just told us". Two different claims may not share one set of words.
  "badge.personal.cta": "You'd make {amount}/mo on {plan}",
  "badge.personal.why": "How we got to {amount} more on {plan}",
  "badge.personal.today":
    "You make {videosPerDay} videos a day, so {videosPerMonth} a month over the {days} days we model. At {basePay} each, that is the {monthlyBasePay} you already earn, for {hours} hours of work at {minutes} minutes a video.",
  "badge.personal.automates":
    "{plan} takes {saved} of those {minutes} minutes. Filming stays yours. That is {hoursBack} hours a month back.",
  "badge.personal.reinvest":
    "We value those hours at your own pace today, {minutes} minutes a video, not the {withRipple} Ripple leaves you. That is {extraVideos} more videos, or {extraEarnings}.",
  // Shown INSTEAD of the reinvestment sentence when the uplift is zero. Saying
  // "200 hours back, so 0 more videos" is the panel insulting its own number.
  "badge.personal.noUplift":
    "The hours it saves you have nowhere to go on this plan, so we count no extra videos and no extra income.",
  // ⚠️ THE CAP DISCLOSURE IS MANDATORY AND HAS NO "OMIT" BRANCH. It has four
  // forms and the component picks by which constraint actually bound.
  "badge.cap.none":
    "{plan} posts up to {postsPerDay} a day, {postsPerMonth} a month, and you'd be using {used}, so nothing here is capped by the plan.",
  "badge.cap.headroom":
    "{plan} posts up to {postsPerDay} a day. You'd already be using {used} of them, so the reclaimed hours can only buy {allowed} more videos, not the {wanted} you'd have time for.",
  "badge.cap.clipped":
    "{plan} posts {postsPerDay} a day and you make {videosPerDay}. We only counted the ones it would actually publish, and it leaves no room to post anything the saved time buys.",
  "badge.cap.missingLeg":
    "{plan} automates {saved} of your {minutes} minutes. The rest stays with you, and the plans above take editing and ideating too.",
  // ⬅️ 2026-09-01: this used to say auto-warm-up "saves you no time here,
  // because almost nobody was doing it by hand". The owner supplied a figure
  // (*"warmup is like 10 mins per account that itd usually take"*) and that
  // sentence became false on every surface that carried it. `{minutes}` is
  // this plan's own `warmupMinutesSaved`, so LITE — which gets no warm-up at
  // all — never sees this half of the sentence.
  "badge.personal.caveat":
    "A rough estimate: you still need the campaigns to fill the hours.",

  // ── The clip lines on a card whose ceiling binds ────────────────────────
  // A silently shrunken number reads as the product being weak, so the ceiling
  // is stated in the card's own words and the plan that clears it is named.
  // This is a FACT in --color-warning, not an error: the visitor has not done
  // anything wrong.
  "plan.clip.postingCap":
    "{plan} posts {postsPerDay} a day. You said {videosPerDay}, so {manual} a day would stay manual.",
  "plan.clip.headroom":
    "{plan}'s {postsPerDay} a day is full at {used}. There is room for {allowed} more, not the {wanted} you'd have time for.",
  "plan.clip.missingLeg":
    "{plan} automates {saved} of your {minutes} minutes. Editing and ideating stay with you.",
  "plan.clip.full":
    "At {videosPerDay} a day, {plan} is already full. The time it saves you has nowhere to go.",
  "plan.clip.upgrade": "{plan} posts {postsPerDay} a day.",
  "plan.clip.ceiling": "Max is our ceiling, {postsPerDay} a day.",
  // ⬅️ WAS a bare "Same as Pro at this volume." (2026-09-01). Owner: *"also
  // how is pro and max the same earnings"*. The tie is REAL — PRO and MAX
  // automate the identical legs, so nothing but posting capacity separates
  // them until you exceed PRO's cap — and ⛔ inventing a gap on a pricing page
  // would be worse than the tie. But a card that only admits the tie argues
  // AGAINST itself on the tier it is trying to sell, and this is now also the
  // card carrying the free trial. So it states the tie AND what MAX actually
  // buys: posting headroom, derived from `PLAN_LIMITS`, never typed.
  "plan.sameAsPro": "The same as Pro at this volume. Max buys {extraPosts} more posts a day for when you outgrow it.",

  // ⬅️ `plan.bridge` DELETED 2026-09-01 ("You'd post {count} a day. Here's
  // what each plan actually gets you."). Owner: *"get rid of this sectoin
  // since the teypform is covering it"*. See the tombstone in app/page.tsx for
  // why deleting it does not leave the per-card figures without a stated
  // premise.

  // ── The plan cards: Lite, Pro and Max (owner, 2026-10-23: *"make sure lite
  // plan is still a thing and shows up on landing page"*). At most five short
  // noun lines a card, every number a token read from `PLAN_LIMITS`, never
  // typed. ⛔ NO LINE NAMES A CREDIT COUNT (owner, 2026-10-23: *"Just offer
  // editing services for Pro and Max. Don't offer any credits."*).
  // ⛔ NO "Boosted phone posting" ROW under Lite: boosted posting has ended.
  "plan.line.lite.0": "{posts} uploads a day",
  // Singular: Lite holds one UGC deal (owner, 2026-10-23).
  "plan.line.lite.1": "{deals} UGC deal",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "{refreshes} view refresh a day",
  "plan.line.lite.4": "Google Drive batch import",
  "plan.line.pro.0": "{posts} posts a day",
  "plan.line.pro.1": "{deals} UGC deals",
  "plan.line.pro.2": "Video editing done for you",
  "plan.line.pro.3": "Inspiration library",
  "plan.line.max.0": "{posts} posts a day",
  "plan.line.max.1": "{deals} UGC deals",
  "plan.line.max.2": "Video editing done for you",
  "plan.line.max.3": "AI research agent",
  "plan.not.lite.0": "Video editing",
  "plan.not.pro.0": "AI research agent",
  "plan.getHeading": "What you get",
  "plan.notHeading": "Not included",

  "trial.limitSentence": "Your trial ends after {days} days.",
  "trial.shortLabel": "{days}-day free trial",
  "trial.includesSentence": "Full Max access, no card required.",
} as const;

/**
 * ═══ THE HELPERS app/LandingClient.tsx CALLS ═══════════════════════════════
 *
 * The landing cards are Lite, Pro and Max. Each card's lines are the
 * `plan.line.<tier>.<n>` / `plan.not.<tier>.<n>` keys above, in order,
 * resolved through `t` so every locale renders the same rows. They take the
 * translator as their first argument because they are not hooks.
 */
export type LandingT = Translator<"landing">;

/** The tiers the landing cards show, in card order. */
export const CARD_TIERS = ["lite", "pro", "max"] as const;
export type CardTier = (typeof CARD_TIERS)[number];

type LandingKey = keyof typeof landingPricing;

function cardKeys(prefix: "plan.line" | "plan.not", plan: CardTier): LandingKey[] {
  const stem = `${prefix}.${plan}.`;
  return (Object.keys(landingPricing) as LandingKey[]).filter((k) =>
    k.startsWith(stem),
  );
}

/** Every number the plan.line.* strings can interpolate, for one tier. */
function planLineVars(plan: CardTier): Vars {
  const limits = PLAN_LIMITS[plan];
  return {
    posts: limits.postsPerDay,
    deals: limits.campaigns,
    refreshes: limits.refreshesPerDay,
  };
}

/** The card's "What you get" lines, translated, in card order. */
export function planLines(t: LandingT, plan: CardTier): string[] {
  const vars = planLineVars(plan);
  return cardKeys("plan.line", plan).map((k) => t(k, vars));
}

/** The card's "Not included" lines, translated. Empty on Max. */
export function planNotLines(t: LandingT, plan: CardTier): string[] {
  return cardKeys("plan.not", plan).map((k) => t(k));
}

/**
 * The one variable every `trial.*` string interpolates.
 *
 * ⚠️ THE DIGIT IS NEVER WRITTEN INTO A CATALOGUE STRING. `app/trial-copy.ts`
 * exists precisely because five surfaces had each hand-typed the trial's size
 * and three of them were wrong; a catalogue that bakes `5` into four
 * languages would rebuild that bug in four more places.
 */
export const TRIAL_VARS: Vars = {
  posts: TRIAL_FREE_POSTS,
  // The trial's edited videos (lib/credits/trial-grant.ts). Never a literal 5.
  edits: TRIAL_GRANT_EDITS,
  // ⚠️ `{days}` IS NOW THE ONLY BOUND THESE STRINGS NAME (owner, 2026-08-31,
  // later the same day: *"it should be 7 days, theres no 5 posts and the trial
  // is over"*). `{posts}` stays in the bag because `pricing.trial*` still
  // describes what the trial includes. Same rule as ever: derived from
  // `TRIAL_DURATION_MS`, never typed, so moving the trial to 14 days cannot
  // leave four languages saying 7.
  days: TRIAL_TOTAL_DAYS,
};
