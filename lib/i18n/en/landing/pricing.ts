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
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import {
  PLAN_LANDING_INCLUDED,
  TIER_BELOW,
  TIER_SHORT_NAME,
  tierDeltaBulletIndexes,
  type SoldTier,
} from "@/lib/pricing-display";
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
  // ⬅️ WAS `flow.capability.included` ("included"), which said nothing. Owner,
  // 2026-09-01: *"warmup is like 10 mins per account that itd usually take"*.
  // The figure comes from `WARMUP_MINUTES_PER_ACCOUNT`, so the arithmetic
  // stays honest if the input changes. ⚠️ THE UNIT IS AN ACCOUNT, NOT A VIDEO,
  // and it says so: the other three chips are per video.
  "flow.capability.warmupSaved": "−{minutes} min / account",

  // ⬅️ WAS "Filming stays yours &mdash; {n} minutes a video." Colon reads best.
  // ⬅️ 2026-09-01: the second sentence used to read "Auto-warm-up saves you no
  // time because nobody was doing it by hand". The owner supplied a figure and
  // that sentence is now false. `{warmup}` is `WARMUP_MINUTES_PER_ACCOUNT`.
  "flow.filming":
    "Filming stays yours: {minutes} minutes a video. Warming an account up by hand is about {warmup} minutes; Ripple does it, so that time is never yours to spend.",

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
  // ⬅️ `flow.skip` / `flow.skipAria` DELETED 2026-09-01. Owner: *"this
  // shouldnt exist on the typeform"*. The whole point of the flow is that the
  // questions come BEFORE the cards, and a skip link defeats it. The X in the
  // stage bar is gone with them. ⚠️ ESCAPE STILL LEAVES — see `onKeyDown` in
  // EarningsFlow.tsx and the note in PlanEarningsBadge.tsx, which stops its own
  // Escape propagating so the two do not fight. That is a keyboard escape
  // hatch, not an advertised shortcut past the questions.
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

  // ── The plan chapter, and the recommendation it feeds ───────────────────
  // Owner: *"I want questions asking about how many videos these creators want
  // edited for them and also posted and automatically warmed up for them. And
  // then based on all this information on the form, obviously choose, suggest,
  // recommend a plan for them."*
  //
  // ⛔ NOT ONE OF THESE NAMES A PRICE, A PLAN OR A CREDIT before the reveal.
  // The four question/hint pairs run BEFORE the result, and the rule that the
  // price comes after the flow applies to them exactly as it does to the six
  // above. Everything under `flow.plan.` is REVEAL copy.
  "flow.question.plan": "What do you want Ripple to do for you?",
  "flow.question.posted": "How many videos a month do you want posted for you?",
  "flow.hint.posted": "Every brand, every platform, added up.",
  "flow.question.edited": "How many of those do you want edited for you?",
  "flow.hint.edited": "Cuts, captions, sound, export. Handed over, not done by you.",
  "flow.question.boosted":
    "How many do you want warmed up and posted for you?",
  "flow.hint.boosted":
    "Our team warms your accounts on real phones, then posts for you.",
  "flow.question.deals": "How many UGC deals do you run at once?",
  "flow.hint.deals": "Brands you are under contract with right now.",
  "flow.field.videos.suffix": "videos a month",
  "flow.field.exact": "Exact number",

  "flow.plan.heading": "The plan that fits your month",
  "flow.plan.pick": "{plan} is the one.",
  "flow.plan.needPosts": "You post {posts} videos a month, about {perDay} a day",
  "flow.plan.needEdits": "{edits} of them edited for you by Ripple",
  // ⚠️ "on {deals} of your deals", NOT "across {deals} boosted deals". There
  // is no plural engine in this catalogue by design, and the second phrasing
  // shipped "across 1 boosted deals" in the first screenshot pass. A partitive
  // is grammatical at every count, which is how a one-key string stays
  // correct without one.
  "flow.plan.needBoosted": "{boosted} of them warmed up and posted for you, on {deals} of your deals",
  "flow.plan.needDeals": "{deals} UGC deals (brand campaigns you post for)",
  "flow.plan.needCredits": "About {credits} credits a month (credits pay for editing and boosted deals)",
  // The ZERO cases, as sentences. "0 of them edited for you" and "About 0
  // credits a month" are arithmetic, not English (owner, 2026-09-04: *"Make
  // this breakdown easier to understand for someone who doesn't even know what
  // a boosted deal is"*). There is no plural engine in this catalogue by
  // design, so zero gets its own key rather than a count-shaped template.
  "flow.plan.needEditsNone": "None of them edited for you",
  "flow.plan.needBoostedNone": "No boosted deals needed",
  "flow.plan.needCreditsNone": "No credits needed",
  "flow.plan.col.deals": "Max UGC deals",
  "flow.plan.col.posts": "Posts a day",
  "flow.plan.col.boosted": "Included boosted deals",
  "flow.plan.col.editing": "Editing done for you",
  "flow.plan.col.credits": "Credits a month",
  "flow.plan.unlimited": "Unlimited",
  "flow.plan.none": "Not on this plan",
  "flow.plan.yes": "Included",
  "flow.plan.recommended": "Recommended",
  // 2026-09-03, owner: *"for boosted deals you can say that but there should
  // be an informational icon next to it that, when you hover over it, explains
  // what a boosted deal is."* The model is lib/plan/boosted-campaigns.ts; the
  // editing sentence names the plans that include it so Lite is not promised
  // something it does not have.
  "flow.plan.boostedTipLabel": "What is a boosted deal?",
  // ⚠️ TWO SENTENCES, AND THE SECOND IS THERE TO STOP A MISREADING. The owner
  // himself framed a boosted deal as *"auto posting, auto warm-up, and auto
  // editing, right?"* — and the model says otherwise: a boost is the partner's
  // warm-up + posting (lib/plan/boosted-campaigns.ts); editing is a PLAN
  // entitlement (owner, 2026-08-27: *"its restricted to plan tier"*). So the
  // tip names what a boost IS and then says where editing actually comes from.
  "flow.plan.boostedTip":
    "A boosted deal is a UGC deal Ripple runs for you: our team warms up your accounts on real phones and posts your videos, so you only film. Editing is separate — it comes with Pro and Max, not with a boost.",
  // Read out beside a tick or a cross. Colour is never the only signal, so
  // both glyphs carry one of these as their accessible name.
  "flow.plan.fits": "Covers your month",
  "flow.plan.doesNotFit": "Does not cover your month",
  // ⛔ NO DOLLAR FIGURE. A pack's price lives in Stripe and nowhere else
  // (lib/credits/packs.ts), so the pack is named by the credits it carries.
  "flow.plan.topUp":
    "You are {short} credits short. The {pack} top-up adds {credits} and covers it.",
  "flow.plan.assumption":
    "Boosted deals are worked out from the share of your videos you want boosted, and each boosted post is priced across {platforms} platforms.",

  // ── The reveal ─────────────────────────────────────────────────────────
  // ⬅️ 2026-09-01. Owner on the old "Your month, as it stands" + "$3,750" +
  // "for 112.5 hours of work": *"what does this mean, is it potential earnings
  // left on the table? Make it more clear"*. The figure is money he ALREADY
  // earns, and nothing on the screen said so — a reader could take it for
  // earnings lost, earnings possible, or earnings made. The eyebrow now names
  // the number and the line under it repeats the claim before deriving it.
  // ⬅️ 2026-09-01. Owner: *"the big number should be what they make with
  // ripple then theres a comparison number number thats next to it for wihtout
  // ripple"*. `flow.reveal.eyebrow` did NOT change a word — it moved. It now
  // labels the small comparison figure it always described, and the hero above
  // it is `flow.reveal.withEyebrow`.
  //
  // ⚠️ `{plan}` IS NOT DECORATION. The reveal renders before a plan is chosen,
  // so there is no single "with Ripple" figure; the number shown is PRO's, and
  // an unqualified figure beside the before-figure promises every visitor a
  // number only PRO delivers. See the note in EarningsFlow.tsx for why PRO is
  // the basis rather than a range or a best case.
  "flow.reveal.withEyebrow": "What you'd make with Ripple, on {plan}",
  // The difference between the two figures, said out loud rather than left as
  // subtraction. `{amount}` arrives already signed (+$2,900).
  "flow.reveal.delta": "{amount} more every month",
  "flow.reveal.eyebrow": "What you earn today, before Ripple",
  "flow.reveal.hoursLine":
    "That is money you already make, and it costs you {hours} hours.",
  "flow.reveal.videosLine":
    "{videos} videos over {days} days, {minutes} minutes each.",
  // ⚠️ Shown INSTEAD of the hours line when the answers describe a day that
  // does not exist (50 videos a day at 45 minutes each is 37.5 hours). The
  // money is still shown; only the hours CLAIM is withheld, and nothing the
  // visitor typed is rewritten.
  "flow.reveal.impossibleDay":
    "That is more than a day's worth of work per day. Check your minutes?",
  "flow.reveal.takes": "Ripple takes {saved} of those {total} minutes.",
  // ⬅️ `flow.reveal.push` DELETED 2026-09-01. It read "On Pro, that's $2,900 a
  // month you're leaving on the table", and the owner gave two instructions on
  // that one line: *"list pro and max"* and *"savings"*. So: BOTH tiers, and
  // the same arithmetic said as what the plan SAVES rather than what the
  // reader is losing. ⛔ No number moved — `{hours}` is `hoursSavedPerMonth`
  // and `{amount}` is `extraMonthlyEarnings`, exactly as before.
  //
  // ⚠️ LITE IS ABSENT ON PURPOSE. The owner asked for Pro and Max. LITE's own
  // (smaller, and correctly smaller) figures are on its card, via
  // PlanEarningsBadge — see `PLAN_AUTOMATED_LEGS` and `warmupAccountsForPlan`.
  "flow.reveal.savingsHeading": "What each plan saves you",
  "flow.reveal.savingsRow": "{hours} hours saved a month, worth {amount}.",
  // The warm-up half, which is per ACCOUNT and so is stated separately rather
  // than added to the hours above. `{accounts}` is `warmupAccounts`.
  // ⚠️ NO ACCOUNT COUNT IN THE SENTENCE. It read "Plus {accounts} account
  // sets ..." and rendered "Plus 1 account sets" on Pro. The minutes already
  // separate the tiers (PRO 10, MAX 30 — `warmupMinutesSavedPerMonth`), so the
  // count was carrying no information it had to pay for with a plural rule.
  "flow.reveal.savingsWarmup":
    "Plus about {minutes} minutes of account warm-up you never spend.",
  // ⚠️ SHOWN ONLY WHEN THE TWO FIGURES ARE ACTUALLY EQUAL, and they are equal
  // for most visitors. Owner, 2026-09-01: *"also how is pro and max the same
  // earnings"*. They are the same because PRO and MAX automate the IDENTICAL
  // legs; the only thing MAX buys is posting capacity, which does not bind
  // until you post more than PRO's cap a day. That is a true fact about the
  // model, so the page states it instead of inventing a difference.
  // `{posts}` is `PLAN_LIMITS.pro.postsPerDay`, never typed.
  "flow.reveal.savingsTie":
    "Max earns the same as Pro until you post more than {posts} a day. Above that Pro is capped and Max keeps going.",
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
  // ⬅️ 2026-09-01: this used to say auto-warm-up "saves you no time here,
  // because almost nobody was doing it by hand". The owner supplied a figure
  // (*"warmup is like 10 mins per account that itd usually take"*) and that
  // sentence became false on every surface that carried it. `{minutes}` is
  // this plan's own `warmupMinutesSaved`, so LITE — which gets no warm-up at
  // all — never sees this half of the sentence.
  "badge.personal.caveat":
    "A rough estimate: you still need the campaigns to fill the hours.",
  "badge.personal.warmup":
    "Auto-warm-up saves about {minutes} minutes a month on top, which is not counted above.",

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
  // buys: posting headroom, and warm-up on more account sets. Both figures are
  // derived (`PLAN_LIMITS`, `warmupAccountsForPlan`), never typed.
  "plan.sameAsPro":
    "The same as Pro at this volume. Max buys {extraPosts} more posts a day for when you outgrow it, and warms up {maxAccounts} account sets to Pro's {proAccounts}.",

  // ⬅️ `plan.bridge` DELETED 2026-09-01 ("You'd post {count} a day. Here's
  // what each plan actually gets you."). Owner: *"get rid of this sectoin
  // since the teypform is covering it"*. See the tombstone in app/page.tsx for
  // why deleting it does not leave the per-card figures without a stated
  // premise.

  // ── The shared pricing prose (mirrored — see the docblock) ──────────────
  // ⬅️ RETRANSLATED 2026-08-31 to byte-match PLAN_CARD_TAGLINES.lite, which
  // stopped saying "Every feature." when the research agent became MAX-only.
  // ⬅️ RETRANSLATED AGAIN 2026-09-03 to byte-match PLAN_CARD_TAGLINES.lite,
  // which stopped promising the inspiration library when the owner moved it to
  // PRO. Same mechanism as the 2026-08-31 pass one line up.
  "plan.tagline.lite":
    "Auto-posting and Google Drive batch import. No credits, no boosted UGC Deals.",
  // ⬅️ RETRANSLATED 2026-09-03: PRO's tagline gained the library, which is the
  // headline thing it now adds over Lite.
  "plan.tagline.pro":
    "The full inspiration library, boosted UGC Deals, and credits for editing.",
  "plan.tagline.max":
    "The API-posting ceiling money can't buy on Pro: 100 a day.",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Owner: *"Instead of restating
  // everything that the previous plans have, they should just say 'everything
  // in Lite' or 'everything in Pro' and then whatever is different, obviously
  // list that."* The `{plan}` is a TOKEN, not a prefix concatenated in JSX —
  // a translator has to be free to put the plan name somewhere other than the
  // front. ⛔ LITE HAS NO KEY: it inherits from nothing and lists in full.
  //
  // ⚠️ The bullets under it are the DELTA against the tier below, computed by
  // `tierDeltaBulletIndexes` from `PLAN_LANDING_INCLUDED` — the English
  // source. Every locale therefore drops the SAME bullets, and a locale
  // cannot decide for itself what Pro inherits.
  "plan.inherit": "Everything in {plan}, plus:",

  "plan.included.lite.0": "{posts} video uploads per day",
  // ⛳ `{deals}` REPLACED "Unlimited" (2026-09-02). Owner: *"for the light
  // plan, limited to three"*. LITE carries NO ", boosted or normal" suffix —
  // its boosted ceiling is 0, so the phrase would offer a rail it cannot buy.
  "plan.included.lite.1": "{deals} UGC Deals",
  "plan.included.lite.2": "Auto-post to Instagram, TikTok, YouTube & Facebook",
  "plan.included.lite.3": "{refreshes} view refresh per day",
  "plan.included.lite.4": "Google Drive batch import",
  // ⛔ NO `lite.5` ANY MORE. "Video inspiration scraper" was deleted 2026-09-03
  // with the bullet it mirrored (PLAN_LANDING_INCLUDED.lite) — the library is
  // PRO+ now (owner: *"limit the inspiration page to pro and max plan no
  // lite"*). `pro.6` and `max.6` are UNTOUCHED and must stay: PRO keeps the
  // library, so the bullet is now Pro's delta over Lite.
  // ⛔ AND NO `lite.6`. "AI research agent" was deleted 2026-08-31 with the
  // bullet it mirrored — the agent is MAX-only, a separate ruling.

  "plan.included.pro.0": "{posts} API posts per day, credit-free",
  // ⛳⛳ THE ORDER OF `pro.1` AND `pro.2` IS THE FIX THE OWNER ASKED FOR
  // (2026-09-02): *"it says 'unlimited UGC deals' and then it says 'three UGC
  // deals'. Make sure to put these next to each other"*. The total and the
  // boosted slice of it are now adjacent in every locale. Do not re-separate
  // them, here or in PLAN_CARD_TAGLINES.pro, which this mirrors.
  "plan.included.pro.1": "{deals} UGC Deals, boosted or normal",
  // ⛳ THREE NUMBERS NOW: `{boosted}` is what the price includes free,
  // `{ceiling}` is the most that may be BOOSTED, `{deals}` is the TOTAL they
  // slice (owner, 2026-08-31: *"no for pro it's 1 boosted campaign included,
  // with a ceiling of 3"*; 2026-09-02: *"Just Five total"*). "of the {deals}"
  // is the subset statement: 3 of the 5, never 5 + 3.
  "plan.included.pro.2":
    "{boosted} boosted UGC Deal included, up to {ceiling} of the {deals} may be boosted",
  "plan.included.pro.3": "{refreshes} view refreshes per day",
  "plan.included.pro.4":
    "{credits} credits a month for premium posting & editing",
  "plan.included.pro.5": "Google Drive batch import",
  "plan.included.pro.6": "Video inspiration scraper",
  // ⛔ NO `pro.7` either, same date, same ruling. `max.7` STAYS — MAX is the
  // only tier that keeps the agent.

  "plan.included.max.0": "{posts} API posts per day, credit-free",
  // ⛳ SAME ADJACENCY RULE AS PRO (2026-09-02) — the total and its boosted
  // slice sit together. MAX's total is genuinely unlimited and is UNCHANGED;
  // the owner capped LITE and PRO only.
  "plan.included.max.1": "Unlimited UGC Deals, boosted or normal",
  "plan.included.max.2":
    "{boosted} boosted UGC Deals included, add as many more as you want",
  "plan.included.max.3": "{refreshes} view refreshes per day",
  "plan.included.max.4":
    "{credits} credits a month for premium posting & editing",
  // ⛳ `{boosted}` IS A PLAIN 3 (it moved to `max.2` on 2026-09-02). MAX's
  // INCLUSION stopped being `Infinity` on 2026-08-31 (owner: *"3 boosted ugc
  // deals are included in the subscription, and the user can spend credits to
  // do new ones for unlimited amount after that theres no cap"*). Only the
  // CEILING is unbounded, and it is said in WORDS ("no cap") precisely because
  // `Infinity` must never be interpolated into copy.
  "plan.included.max.5": "Google Drive batch import",
  "plan.included.max.6": "Video inspiration scraper",
  "plan.included.max.7": "AI research agent",
  // No token: MAX_ONLY_BENEFIT_LABELS writes this one out as a literal, so
  // there is no constant to interpolate. The drift test still pins it.
  "plan.included.max.8":
    "Four times the planner runway: 120 open slots per UGC Deal, not 30",

  // ⬅️ 2026-09-04: the editing bullet Pro and Max now state outright (owner:
  // *"Editing is only included in the Pro and Max plans"*). Same words on
  // both, so Max inherits it — see PLAN_LANDING_INCLUDED.
  "plan.included.pro.7": "Video editing done for you (auto-editing and editor requests)",
  "plan.included.max.9": "Video editing done for you (auto-editing and editor requests)",

  "plan.notIncludedLite.0": "Video editing (auto-editing and editor requests)",
  "plan.notIncludedLite.1": "Boosted UGC Deals (warmed up and posted for you)",
  // ⬅️ 2026-09-03, owner: *"on the screen should be where all the benefits
  // and stuff are on each plan and then what each plan does not include"*.
  // Every plan now prints its own "Not on {plan}" list, sourced from the
  // `false` cells in lib/plan-features.ts: Lite lacks the library as well
  // (⛔ not the agent — owner, 2026-09-02: *"It should not mention not having
  // the ripple agent."*); Pro lacks the agent and the planner runway; Max
  // lacks nothing and prints no list. `PLAN_LANDING_NOT_INCLUDED_*` in
  // lib/pricing-display.ts is the source these mirror.
  "plan.notIncludedLite.2": "Video inspiration library",
  "plan.notIncludedPro.0": "AI research agent",
  "plan.notIncludedPro.1": "Planner runway (open slots held per UGC Deal)",
  "plan.getHeading": "What you get on {plan}",
  "plan.notHeading": "Not on {plan}",
  "plan.recommendedForYou": "Recommended for you",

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
    // ⛳ `{deals}` — the owner's 2026-09-02 cap, DERIVED. LITE and PRO are
    // finite now, so this interpolates a real number; MAX is still `Infinity`
    // and says "Unlimited" in words instead (never `${Infinity}`, which prints
    // the literal word "Infinity" on a pricing card).
    deals: PLAN_LIMITS.lite.campaigns,
  },
  pro: {
    posts: PLAN_LIMITS.pro.postsPerDay,
    refreshes: PLAN_LIMITS.pro.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.PRO,
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    ceiling: BOOSTED_CAMPAIGN_CEILING.PRO,
    deals: PLAN_LIMITS.pro.campaigns,
  },
  max: {
    posts: PLAN_LIMITS.max.postsPerDay,
    refreshes: PLAN_LIMITS.max.refreshesPerDay,
    credits: MONTHLY_CREDIT_ALLOTMENT.MAX,
    // RAW, because MAX's inclusion is a plain 3 since 2026-08-31. Its CEILING
    // is the unbounded one and no card interpolates that.
    boosted: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
  },
};

/** How many bullets each tier's card shows. Mirrors PLAN_LANDING_INCLUDED. */
const PLAN_INCLUDED_COUNT: Record<SoldTier, number> = {
  // ⬅️ lite 7→6 and pro 8→7 on 2026-08-31: both lost their "AI research agent"
  // bullet when the owner narrowed the agent to MAX. `max` is unchanged at 9.
  // ⬅️ lite 6→5 on 2026-09-03: it lost "Video inspiration scraper" when the
  // owner narrowed the LIBRARY to PRO. `pro` stays at 7 — PRO keeps that
  // bullet, and keeping it is what puts the row in Pro's delta over Lite.
  // ⬅️ pro 7→8 and max 9→10 on 2026-09-04: both gained an explicit editing
  // bullet (owner: *"Editing is only included in the Pro and Max plans"*).
  lite: 5,
  pro: 8,
  max: 10,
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

/**
 * "Everything in Lite, plus:" — or `null` on LITE, which inherits nothing.
 *
 * The English sentence is `tierInheritLine`'s, so the two cannot drift; this
 * only routes it through the catalogue so the landing page translates.
 */
export function planInheritLine(t: LandingT, plan: SoldTier): string | null {
  const below = TIER_BELOW[plan];
  return below
    ? t("plan.inherit", { plan: TIER_SHORT_NAME[below] })
    : null;
}

/**
 * The tier's feature bullets MINUS the ones the tier below already states,
 * translated, in card order.
 *
 * ⚠️ THE DELTA IS COMPUTED ON THE ENGLISH SOURCE and applied by INDEX, so
 * every locale drops exactly the same bullets. Comparing translated strings
 * would let a sloppy translation of "Google Drive batch import" survive on Pro
 * in one language and not another.
 */
export function planIncludedDelta(t: LandingT, plan: SoldTier): string[] {
  const all = planIncluded(t, plan);
  return tierDeltaBulletIndexes(PLAN_LANDING_INCLUDED, plan).map((i) => all[i]);
}

/** Lite's two real absences, translated. Mirrors PLAN_LANDING_NOT_INCLUDED_LITE. */
export function planNotIncludedLite(t: LandingT): string[] {
  return [
    t("plan.notIncludedLite.0"),
    t("plan.notIncludedLite.1"),
    t("plan.notIncludedLite.2"),
  ];
}

/** What a tier does NOT include — empty for Max, which lacks nothing. */
export function planNotIncluded(t: LandingT, plan: SoldTier): string[] {
  if (plan === "lite") return planNotIncludedLite(t);
  if (plan === "pro") {
    return [t("plan.notIncludedPro.0"), t("plan.notIncludedPro.1")];
  }
  return [];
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
