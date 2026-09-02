/**
 * lib/i18n/en/landing/pricing.ts — THE PRICING FLOW'S ENGLISH STRINGS.
 *
 * Owner, 2026-08-31: *"also have it on the landing page nav bar too to
 * translate the landing page"*. This fragment covers the money half of that
 * page: `components/pricing/EarningsFlow.tsx` (`flow.*`),
 * `components/pricing/PlanEarningsBadge.tsx` (`badge.*`), and the shared
 * pricing prose the landing cards render (`plan.*`, `trial.*`).
 *
 * ═══ FOUR PREFIXES, AND ONLY FOUR ═════════════════════════════════════════
 * `flow.` `badge.` `plan.` `trial.`. The sibling fragments (`./page`,
 * `./demo`) own every other prefix; the spread in `./index` makes a collision
 * a TYPE error rather than a silent last-one-wins.
 *
 * ═══ WHOLE SENTENCES, NEVER FRAGMENTS ═════════════════════════════════════
 * `EarningsFlow` used to split its sentences across five or six JSX spans so
 * it could style the numbers. A translator handed "videos over" and "base pay
 * each." as separate strings cannot put them in Hindi word order — the
 * sentence is unorderable. So each sentence is ONE key with `{token}`s, and
 * the component interpolates. That also fixes Urdu money: `translate()` wraps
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
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  BOOSTED_CAMPAIGN_CEILING,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import type { SoldTier } from "@/lib/pricing-display";
import type { Translator, Vars } from "@/lib/i18n/catalogue";

export const landingPricing = {
  // ── EarningsFlow ────────────────────────────────────────────────────────
  "flow.step": "Step {n} of {total}",

  "flow.question.volume": "How many videos do you make in a day?",
  "flow.hint.volume": "Across every brand you work with.",
  "flow.question.pay": "What's your base pay per video?",
  "flow.hint.pay":
    "The flat fee a brand pays you for one video, before any bonuses.",
  "flow.question.time": "How long does one video actually take you?",
  "flow.hint.time": "Minutes on each step, start to finish.",

  "flow.leg.ideate": "Ideating it",
  "flow.leg.film": "Filming it",
  "flow.leg.edit": "Editing it",
  "flow.leg.post": "Posting it",

  "flow.field.videosPerDay": "Videos per day",
  "flow.field.videosPerDay.suffix": "= {count} a month",
  "flow.field.basePay": "Base pay per video",
  "flow.field.minutes.suffix": "min",

  "flow.reveal.heading": "Here's your month.",
  "flow.reveal.summary":
    "{videos} videos over {days} days, at {pay} base pay each.",

  "flow.earn.label": "You earn today",
  // ⬅️ WAS "hours of work &mdash; {n} min a video". No em dashes in UI copy.
  "flow.earn.footnote": "for {hours} hours of work: {minutes} min a video",

  // The four AUTOMATED_CAPABILITIES labels. They live in
  // lib/landing/earnings-flow.ts (which this file does not own and must not
  // edit), so they are keyed by the LEG the capability removes — `warmup` for
  // the one whose leg is null.
  "flow.capability.edit": "Auto-editing",
  "flow.capability.post": "Auto-posting",
  "flow.capability.warmup": "Auto-warm-up",
  "flow.capability.ideate": "Ideation",
  "flow.capability.saved": "−{minutes} min",
  "flow.capability.included": "included",

  // ⬅️ WAS "Filming stays yours &mdash; {n} minutes a video." Colon reads best.
  "flow.filming":
    "Filming stays yours: {minutes} minutes a video. Auto-warm-up saves you no time because nobody was doing it by hand; it's a thing you get, not a thing you stop doing.",

  "flow.stat.hoursBack": "hours back / month",
  "flow.stat.moreVideos": "more videos you could make",
  "flow.stat.allIn": "a month, all in",

  // ⬅️ WAS "at your own pace today &mdash; {n} min a video". Comma reads best.
  "flow.reconciliation":
    "{today} hrs → {withRipple} hrs. The reclaimed {saved} hrs are valued at your own pace today, {minutesToday} min a video, not the {minutesWithRipple} Ripple leaves you. You still need the campaigns to fill them.",

  // ── The typeform stage ─────────────────────────────────────────────────
  // ⚠️ THE COUNT IS IN THE FIELDSET'S ACCESSIBLE NAME. A live region and a
  // focus move race each other and the loser is silence, so the count rides in
  // the name the focus move already announces. `{question}` is the whole
  // question sentence, substituted, not concatenated: a translator has to be
  // free to put the count after it.
  "flow.stage.label": "Work out what you'd make",
  "flow.progress": "Question {n} of {total}: {question}",
  "flow.progressResult": "Your result",
  "flow.skip": "Skip to pricing",
  "flow.skipAria": "Skip the questions and go to pricing",
  "flow.other": "Other",
  "flow.otherLabel": "Minutes",

  // The four legs as four QUESTION screens. ⚠️ These four sentences and the
  // four hints below are DERIVED copy, not the owner's verbatim words: what he
  // approved is the three question sentences, the two hints above and the four
  // leg LABELS. The chapter eyebrow above these four screens is
  // `flow.question.time`, which is his sentence, so it survives on screen.
  "flow.question.ideate": "Ideating it.",
  "flow.hint.ideate": "Coming up with the concept, the hook, the script.",
  "flow.question.film": "Filming it.",
  "flow.hint.film": "Camera on, camera off.",
  "flow.question.edit": "Editing it.",
  "flow.hint.edit": "Cuts, captions, sound, export.",
  "flow.question.post": "Posting it.",
  "flow.hint.post": "Uploading, captioning and scheduling on every platform.",

  // The label on the filming graphic: it is the one leg Ripple never takes.
  "flow.graphic.filmStays": "stays yours",

  // ── The reveal ─────────────────────────────────────────────────────────
  "flow.reveal.eyebrow": "Your month, as it stands",
  "flow.reveal.hoursLine": "for {hours} hours of work.",
  "flow.reveal.videosLine":
    "{videos} videos over {days} days, {minutes} minutes each.",
  // ⚠️ Shown INSTEAD of the hours line when the answers describe a day that
  // does not exist (50 videos a day at 45 minutes each is 37.5 hours). The
  // money is still shown; only the hours CLAIM is withheld, and nothing the
  // visitor typed is rewritten.
  "flow.reveal.impossibleDay":
    "That is more than a day's worth of work per day. Check your minutes?",
  "flow.reveal.takes": "Ripple takes {saved} of those {total} minutes.",
  // The one plan-shaped number on the reveal, and the plan is a TOKEN because
  // it is computed at the visitor's own volume, net of the subscription price.
  "flow.reveal.push":
    "On {plan}, that's {amount} a month you're leaving on the table.",
  "flow.reveal.seePlans": "See what each plan gets you",

  "flow.back": "Back",
  "flow.next": "Next",
  "flow.seeResult": "See what you'd make",
  "flow.startOver": "Start over",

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
  "badge.personal.caveat":
    "Auto-warm-up is included and saves you no time here, because almost nobody was doing it by hand. A rough estimate: you still need the campaigns to fill the hours.",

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
  "plan.sameAsPro": "Same as Pro at this volume.",

  // Above the cards, once the flow is complete.
  "plan.bridge":
    "You'd post {count} a day. Here's what each plan actually gets you.",

  // ── The shared pricing prose (mirrored — see the docblock) ──────────────
  // ⬅️ RETRANSLATED 2026-08-31 to byte-match PLAN_CARD_TAGLINES.lite, which
  // stopped saying "Every feature." when the research agent became MAX-only.
  "plan.tagline.lite":
    "Auto-posting and the full inspiration library. No credits, no boosted campaigns.",
  "plan.tagline.pro":
    "Boosted campaigns, plus the credits for hands-on posting and editing.",
  "plan.tagline.max":
    "The API-posting ceiling money can't buy on Pro: 100 a day.",

  "plan.included.lite.0": "{posts} video uploads per day",
  "plan.included.lite.1": "Unlimited UGC deals",
  "plan.included.lite.2": "Auto-post to Instagram, TikTok, YouTube & Facebook",
  "plan.included.lite.3": "{refreshes} view refresh per day",
  "plan.included.lite.4": "Google Drive batch import",
  "plan.included.lite.5": "Video inspiration scraper",
  // ⛔ NO `lite.6`. "AI research agent" was deleted 2026-08-31 with the bullet
  // it mirrored (PLAN_LANDING_INCLUDED.lite) — the agent is MAX-only now.

  "plan.included.pro.0": "{posts} API posts per day, credit-free",
  "plan.included.pro.1": "Unlimited UGC deals",
  "plan.included.pro.2": "{refreshes} view refreshes per day",
  "plan.included.pro.3":
    "{credits} credits a month for premium posting & editing",
  // ⛳ TWO NUMBERS: `{boosted}` is what the price includes free, `{ceiling}`
  // is the most Pro may hold (owner, 2026-08-31: *"no for pro it's 1 boosted
  // campaign included, with a ceiling of 3"*). Every locale carries both.
  "plan.included.pro.4": "{boosted} boosted campaign included, up to {ceiling}",
  "plan.included.pro.5": "Google Drive batch import",
  "plan.included.pro.6": "Video inspiration scraper",
  // ⛔ NO `pro.7` either, same date, same ruling. `max.7` STAYS — MAX is the
  // only tier that keeps the agent.

  "plan.included.max.0": "{posts} API posts per day, credit-free",
  "plan.included.max.1": "Unlimited UGC deals",
  "plan.included.max.2": "{refreshes} view refreshes per day",
  "plan.included.max.3":
    "{credits} credits a month for premium posting & editing",
  // ⛳ `{boosted}` IS BACK AND IT IS A PLAIN 3. MAX's INCLUSION stopped being
  // `Infinity` on 2026-08-31 (owner: *"3 boosted ugc deals are included in the
  // subscription, and the user can spend credits to do new ones for unlimited
  // amount after that theres no cap"*). Only the CEILING is unbounded, and it
  // is said in WORDS ("no cap") precisely because `Infinity` must never be
  // interpolated into copy.
  "plan.included.max.4":
    "{boosted} boosted campaigns included, then {boostedCredits} credits each, no cap",
  "plan.included.max.5": "Google Drive batch import",
  "plan.included.max.6": "Video inspiration scraper",
  "plan.included.max.7": "AI research agent",
  // No token: MAX_ONLY_BENEFIT_LABELS writes this one out as a literal, so
  // there is no constant to interpolate. The drift test still pins it.
  "plan.included.max.8":
    "Four times the planner runway: 120 open slots per UGC Deal, not 30",

  "plan.notIncludedLite.0": "Boosted campaigns (warmed up & posted for you)",
  "plan.notIncludedLite.1": "Credits for editing & premium posting",

  "plan.railsSummary":
    "Automatic posting is free on every plan, and it needs an account that is already warmed up, because it does not warm one up for you. The Ripple team warms your accounts up on real phones and posts for you. Credits are only for hands-on posting and for editing.",

  "trial.limitSentence": "Your trial ends after {days} days.",
  "trial.shortLabel": "{days}-day free trial",
  "trial.includesSentence": "Full Max access, no card required.",
} as const;

/**
 * ═══ THE HELPERS `app/page.tsx` CALLS ═════════════════════════════════════
 *
 * The landing page renders `PLAN_LANDING_INCLUDED[tier]` etc. straight from
 * `lib/pricing-display.ts`. These four helpers are the translated stand-ins:
 * same order, same count, same English text, resolved through `t`.
 *
 * They take the translator as their first argument rather than calling
 * `useEditorT` themselves, because they are not hooks and `app/page.tsx`
 * already holds one `t` for the whole page.
 *
 *   const t = useEditorT("landing");
 *   planTagline(t, "lite")        -> "Every feature. No credits, …"
 *   planIncluded(t, "lite")       -> string[7], in card order
 *   planNotIncludedLite(t)        -> string[2]
 *
 * `plan.railsSummary` needs no wrapper at all — it is one key with no token:
 * `t("plan.railsSummary")`. The three `trial.*` keys share one variable bag,
 * exported below: `t("trial.shortLabel", TRIAL_VARS)`.
 */
export type LandingT = Translator<"landing">;

/** Every number the `plan.included.*` strings can interpolate, per tier. */
const PLAN_INCLUDED_VARS: Record<SoldTier, Vars> = {
  lite: {
    posts: PLAN_LIMITS.lite.postsPerDay,
    refreshes: PLAN_LIMITS.lite.refreshesPerDay,
  },
  pro: {
    posts: PLAN_LIMITS.pro.postsPerDay,
    refreshes: PLAN_LIMITS.pro.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    ceiling: BOOSTED_CAMPAIGN_CEILING.PRO,
  },
  max: {
    posts: PLAN_LIMITS.max.postsPerDay,
    refreshes: PLAN_LIMITS.max.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    // RAW, because MAX's inclusion is a plain 3 since 2026-08-31. Its CEILING
    // is the unbounded one and no card interpolates that.
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
    boostedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  },
};

/** How many bullets each tier's card shows. Mirrors PLAN_LANDING_INCLUDED. */
const PLAN_INCLUDED_COUNT: Record<SoldTier, number> = {
  // ⬅️ lite 7→6 and pro 8→7 on 2026-08-31: both lost their "AI research agent"
  // bullet when the owner narrowed the agent to MAX. `max` is unchanged at 9.
  lite: 6,
  pro: 7,
  max: 9,
};

/** The tier's one-line tagline, translated. Mirrors PLAN_CARD_TAGLINES. */
export function planTagline(t: LandingT, plan: SoldTier): string {
  return t(`plan.tagline.${plan}`);
}

/**
 * The tier's feature bullets, translated, in card order. Mirrors
 * `PLAN_LANDING_INCLUDED[plan]`.
 *
 * The key is built from `plan` and the index, which types cannot check, so it
 * is cast once here rather than at every call site. The drift test is what
 * actually proves the count and the order match the source array.
 */
export function planIncluded(t: LandingT, plan: SoldTier): string[] {
  return Array.from({ length: PLAN_INCLUDED_COUNT[plan] }, (_, i) =>
    t(
      `plan.included.${plan}.${i}` as keyof typeof landingPricing,
      PLAN_INCLUDED_VARS[plan],
    ),
  );
}

/** Lite's two real absences, translated. Mirrors PLAN_LANDING_NOT_INCLUDED_LITE. */
export function planNotIncludedLite(t: LandingT): string[] {
  return [t("plan.notIncludedLite.0"), t("plan.notIncludedLite.1")];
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
  // ⚠️ `{days}` IS NOW THE ONLY BOUND THESE STRINGS NAME (owner, 2026-08-31,
  // later the same day: *"it should be 7 days, theres no 5 posts and the trial
  // is over"*). `{posts}` stays in the bag because `pricing.trial*` still
  // describes what the credit grant buys. Same rule as ever: derived from
  // `TRIAL_DURATION_MS`, never typed, so moving the trial to 14 days cannot
  // leave four languages saying 7.
  days: TRIAL_TOTAL_DAYS,
};
