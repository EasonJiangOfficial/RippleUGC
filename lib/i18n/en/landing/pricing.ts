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
import { TRIAL_GRANT_EDITS } from "@/lib/credits/trial-grant";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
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

  // The AUTOMATED_CAPABILITIES labels (lib/landing/earnings-flow.ts), keyed by
  // the LEG the capability removes.
  "flow.capability.edit": "Auto-editing",
  "flow.capability.post": "Auto-posting",
  "flow.capability.ideate": "Ideation",
  "flow.capability.saved": "−{minutes} min",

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
  // Owner: *"based on all this information on the form, obviously choose,
  // suggest, recommend a plan for them."* Two questions: videos edited a month,
  // and UGC deals. ⬅️ The boosted question went with boosted posting
  // (2026-10-21).
  //
  // ⛔ NOT ONE OF THESE NAMES A PRICE, A PLAN OR A CREDIT before the reveal.
  // The four question/hint pairs run BEFORE the result, and the rule that the
  // price comes after the flow applies to them exactly as it does to the six
  // above. Everything under `flow.plan.` is REVEAL copy.
  "flow.question.plan": "What do you want Ripple to do for you?",
  // ⬅️ `flow.question.posted` AND `flow.hint.posted` DELETED 2026-09-04.
  // Owner, reading his own result: *"initially in the form I said I can make
  // 10 but its saying 5 without ripple? this is a bug"*.
  // The screen asked the volume a SECOND time and opened on the DEFAULT day,
  // so a visitor who answered ten and left it alone had a form that believed
  // five. `posted` is derived from the volume answer now (`derivePosted`,
  // components/pricing/flow/recommend.ts) and is never a question.
  // ⛳ AND "of those" HAD TO GO WITH IT: the phrase pointed at the deleted
  // screen's number, so the sentence names the month itself.
  "flow.question.edited":
    "How many videos a month do you want edited for you?",
  "flow.hint.edited": "Cuts, captions, sound, export. Handed over, not done by you.",
  "flow.question.deals": "How many UGC deals do you run at once?",
  "flow.hint.deals": "Brands you are under contract with right now.",
  "flow.field.videos.suffix": "videos a month",
  "flow.field.exact": "Exact number",

  "flow.plan.heading": "The plan that fits your month",
  "flow.plan.pick": "{plan} is the one.",
  // ⛳ 2026-09-04, owner: *"How this app works is that it scales UGC creators.
  // Let's say they're making 5 videos a day, Ripple will help them make 10
  // videos, 20 videos a day, so it should never recommend the light plan."*
  // The sentence says what the plan is sized for, which is the month AFTER
  // Ripple, not the month they walked in with. {low} and {high} are that day
  // doubled and doubled again, both computed in `recommend.ts`.
  // ⬅️ `flow.plan.scale` DELETED 2026-09-04, ONE PASS AFTER IT LANDED. It read
  // "You make about {perDay} videos a day. Ripple gets you to {low} to {high},
  // so {plan} is the fit." That sentence is now the WHOLE of the realisation
  // beat, set as the chapter's headline — `flow.jump.today` plus
  // `flow.jump.hero` — because the owner made it the point of the form:
  // *"The goal of the typeform is to make the creator realize how many more
  // videos they could be pumping out."* Saying it a second time in small grey
  // type on the next beat is the reiteration he keeps asking us to cut.
  // The plan beat's own one line of why is `flow.plan.why` / `flow.plan.whyMax`.
  // ⛳ THE ONE SENTENCE OF WHY, ON THE PLAN BEAT. Two shapes, because the
  // reason is genuinely different: a tier that COVERS the day their answers
  // imply says so, and MAX is picked precisely because PRO does not.
  // ⬅️ `{high}` BECAME `{videos}` (2026-09-04). `{high}` was the stated day
  // times four; `{videos}` is `uncappedVideosPerDay[tier]`, the day this plan's
  // own automation gets them to out of their four minute answers. Owner: *"You
  // shouldnt use default numbers, use calculations from the quesitons"*.
  "flow.plan.why":
    "{plan} posts up to {posts} a day, which covers the {videos} a day it gets you to.",
  // ⛳ THE TWO LINES THAT SAY HOW PRO AND MAX DIFFER FOR **THIS** VISITOR.
  // Owner, 2026-09-04, reading a build where both tiers said 22 a day: *"I
  // swear pro and max are different, max has more features than pro that
  // reduce time more doesnt it?"* They are, and the difference is credits:
  // editing is metered, so MAX's bigger allotment edits more videos a month
  // and editing is the leg with the minutes in it.
  //
  // ⚠️ ONLY ONE OF THESE EVER RENDERS, and `flow.reveal.savingsTie` is the
  // third in the same slot. `{edits}` is `editedPerMonth` on MAX minus the
  // same figure on PRO — what MAX really edits, against the month they really
  // post, not a difference of two allotments.
  "flow.plan.maxEdits": "Max edits {edits} more videos a month for you than Pro.",
  // ⛳ THE SAME FACT WHEN **PRO** IS THE PICK, ADDED 2026-09-04 AFTER A READ
  // BACK. `flow.plan.maxEdits` is gated on a MAX recommendation, so a month
  // where PRO wins and MAX still reaches further printed NOTHING in this slot
  // — the exact case the chapter most owes the visitor a line. This states the
  // difference and lands on the tier we picked, which is the ruling on this
  // slot: never an advert for MAX under "Pro is the one".
  // `{edits}` is the same `editedPerMonth` difference; `{videos}` is MAX's own
  // day, so the sentence shows the gap rather than asserting there is none.
  // ⛳ REWORDED 2026-09-04, SAME TWO NUMBERS. It read "Max would edit {edits}
  // more a month and still only get you to {videos} a day, so Pro is the buy."
  // Read once as the creator, "still only get you to" is a put-down of the
  // tier we are also selling, in the one sentence whose job is to make the
  // cheaper plan feel like enough rather than like a consolation. Owner:
  // *"everything should be understandable to the creator"*. Plain words, the
  // gap still named, and it still lands on PRO.
  "flow.plan.proEnough":
    "Max would edit {edits} more for you a month, but you would still make {videos} a day. Pro is enough.",
  // And the honest tie. ⛔ NOT AN EDGE CASE: somebody who asked for no editing
  // buys no edit minutes back on either tier, so the two plans give them the
  // identical day. Saying so is the alternative to inventing a gap.
  "flow.plan.noEditingTie":
    "You asked for no editing, so Pro and Max give you back the same time.",
  "flow.plan.whyMax":
    "You would be posting more than the {proPosts} a day Pro allows, so it is Max.",
  // ⛳ THE DEAL CAP AS A REASON PRO CAN LOSE (2026-09-04). Owner: *"why is pro
  // and max the same"*. A hard fact in the limits table
  // (`PLAN_LIMITS.pro.campaigns`, a refusal), never a judgement. Only one
  // reason ever renders.
  "flow.plan.whyMaxDeals":
    "You run {deals} UGC deals and Pro stops at {proDeals}, so it is Max.",
  // ⛳ AND THE TWO THAT WERE MISSING (2026-09-05). `maxReason` was three
  // reasons and a `null`, and the screen printed `whyMax` — the POSTING cap —
  // for the `null`. Two live paths through `recommendPlan` land there, and on
  // both of them the posting sentence is false:
  //   `credits` — every cap of Pro's fits and its INCLUDED CREDITS do not.
  //               Reached by anyone asking for a modest month to be edited:
  //               one video a day, thirty of them edited, one deal. Pro and
  //               Max then show the SAME videos a day two lines above, which
  //               is what made the false sentence obvious on the screen.
  //   `edits`   — Pro fits outright and `MAX_UPLIFT_SHARE` still fired, so
  //               nothing was refused at all; Max's spare credits simply edit
  //               enough more to buy a bigger day.
  // ⛔ BOTH READ THEIR NUMBERS FROM PRO'S OWN ROW AND FROM THE TWO MODELLED
  // DAYS, never from a cap, so neither can claim a ceiling nobody hit.
  "flow.plan.whyMaxCredits":
    "Your month needs {needed} credits and Pro includes {proIncluded}, so it is Max.",
  // ⛳ RENAMED FROM `whyMaxEdits` AND NO LONGER QUOTES TWO DAYS (2026-10-22,
  // review UI-1). Both tiers edit without limit in the day model, so the
  // uplift's only cause is Max's research agent finding more of their ideas.
  // The old "{maxVideos} videos a day instead of {proVideos}" restated a
  // second videos-a-day figure right after the jump graphic printed a
  // different one (owner, 2026-10-20: "dont have ui repeating same info
  // multiple times"), and the key named editing for a month with none.
  "flow.plan.whyMaxIdeas":
    "Pro fits your month, but Max finds more of your video ideas for you, so the same hours make more videos.",
  // ⛳ THE ANSWER LABELS, AND THEY ARE LABELS NOW RATHER THAN SENTENCES. Owner,
  // 2026-09-04: *"everything should be understandable to the creator, the
  // graphics and everything, dont overwhelm them"*. One figure strip: the
  // visitor's own number, large, with the label under it. ⛔ NO PARENTHESES
  // AND NO EXPLANATION IN THE STRIP, and no zero variants.
  "flow.plan.fig.posts": "videos a month",
  "flow.plan.fig.edited": "edited for you",
  "flow.plan.fig.deals": "deals",
  "flow.plan.fig.credits": "credits",
  "flow.plan.col.deals": "Max UGC deals",
  "flow.plan.col.posts": "Posts a day",
  "flow.plan.col.editing": "Editing done for you",
  "flow.plan.col.credits": "Credits a month",
  // ⛳ WHAT THE TIER'S CREDITS DO TO **THEIR** MONTH, ON THE ROW THAT QUOTES
  // THEM. Owner, 2026-09-04: *"it should tell a story about the creator's
  // workflow and the potential"*.
  //
  // ⬅️ THE ROW READ "Credits a month 90 ✗" UNDER A BADGE SAYING RECOMMENDED,
  // one line under a figure strip saying their month wants 300 credits. A
  // visitor reads that as: the plan you picked for me does not cover my month.
  // The story one beat earlier is different and true — 90 credits edit 22 of
  // the 75 videos they asked for, and the rest they edit themselves or top up
  // — so the row says THAT and the cross is gone. `{edits}` is
  // `computePlanVideoDay(...).editedPerMonth`, the same figure the time bar's
  // coverage is drawn from, so the two beats cannot quote different counts.
  // ⛳ THE DEALS ROW SAYS WHAT THE CAP MEANS FOR THEM (2026-09-04). A cap on
  // its own is a number about the plan; this is a number about their month —
  // how many deals of their own size the day this tier gets them to could
  // carry, against the count they run today.
  "flow.plan.dealsRoom": "Room for {possible}, you run {asked}",
  "flow.plan.creditsEdits": "Edits {edits} of your {asked}",
  // The same line when the tier's own credits do not reach the whole ask.
  // ⛔ NOT A FAILURE, AND NOT A GLYPH. `{credits}` is `recommendPack`'s answer
  // to the shortfall — the same pack the spend bar draws as a pill one beat
  // earlier — so a gap is a number with a way to close it.
  "flow.plan.creditsEditsPack":
    "Edits {edits} of your {asked}, +{credits} from a pack",
  "flow.plan.unlimited": "Unlimited",
  "flow.plan.none": "Not on this plan",
  "flow.plan.yes": "Included",
  "flow.plan.recommended": "Recommended",
  // ── The credits `i` (owner, 2026-09-04: *"next to the credits have an i
  // that breaks down how many videos those credits will get you"*). Credits
  // pay for editing only (owner, 2026-10-21), so it is one line: how many
  // videos the month's credits edit, priced through lib/pricing/credit-breakdown.ts.
  "flow.plan.creditsTipLabel": "What your credits buy",
  "flow.plan.creditsTip.edits": "{edits} videos edited for you",
  // Read out beside a tick or a cross. Colour is never the only signal, so
  // both glyphs carry one of these as their accessible name.
  "flow.plan.fits": "Covers your month",
  "flow.plan.doesNotFit": "Does not cover your month",
  "flow.plan.creditsHeading": "What credits pay for",
  // The edit price as a TILE: a glyph, a name, a price.
  "flow.plan.tile.edit": "One edit",
  "flow.plan.tile.editCost": "{credits} credits a video",
  // ── The spend bar's segment labels. Each one is a COUNT and a noun; the bar
  // carries the proportion, so the label must never repeat it.
  "flow.plan.bar.edits": "{count} edits",
  "flow.plan.bar.left": "Left over: {edits} more edits",
  // ⬅️ REPLACES `flow.plan.topUp` ("Add the {pack} pack ({credits} credits) to
  // cover the {short} you are short"), which was a sentence under the block.
  // The pack is a pill on the END of the bar now, so the label only has to say
  // what the pill is.
  "flow.plan.bar.topUp": "{credits} from a credit pack",
  // The same pill when the pack buys a bigger day. ⚠️ A SECOND KEY RATHER THAN
  // AN INTERPOLATED CLAUSE: at the posting cap the extra credits pay for edits
  // there is no room to publish, and "0 more videos a day" is a sentence that
  // argues against the thing it is advertising. `{videos}` is the difference
  // between two runs of `computePlanVideoDay`, never a rate multiplied by hand.
  // ⚠️ "{videos} more a day", NOT "{videos} more videos a day". There is no
  // plural engine in this catalogue by design, and the first spelling shipped
  // "1 more videos a day" in the capture. The bare comparative is grammatical
  // at every count, and the noun is already in the heading above the bar.
  "flow.plan.bar.topUpVideos":
    "{credits} from a credit pack, {videos} more a day",
  // The dashed marker on the spend bar, when their month costs more than the
  // plan includes. ⛳ ADDED 2026-09-04 after reading the capture: without it a
  // month spending 360 against PRO's 90 drew a full, confident bar.
  "flow.plan.bar.included": "{credits} included",
  // ⚠️ MOVED, NOT WRITTEN. This is `flow.plan.creditsTip.packs` word for word,
  // rehoused on the beat that has room for it. Owner, 2026-09-04: *"also
  // mention how you can buy more credits at a discount"*. ⛔ Still no percent:
  // pack prices live in Stripe and an anonymous visitor cannot reach them (see
  // lib/pricing/credit-breakdown.ts, "WHAT IS DELIBERATELY ABSENT").
  // ⛳ WHAT THE ALLOTMENT REALLY EDITS, IN THEIR OWN MONTH (2026-09-04). Owner,
  // item 5: *"why is editing not covered and chekced off when max campaign
  // allwos auto editing"*. The credits graphic drew the budget and the pack
  // pill; neither said the one number a creator wants, which is how many of
  // their videos get edited for them. `{covered}` is
  // `computePlanVideoDay(...).editedPerMonth` — the same figure beat one's bar
  // is drawn from, so the two beats cannot quote different counts.
  //
  // ⚠️ TWO KEYS, AND THE SECOND ONLY WHEN A PACK IS ACTUALLY SHORT.
  // ✅ SETTLED 2026-09-05 — the owner: *"For the typeform credits just assume
  // included credits."* So the INCLUDED allotment is the number every figure
  // in this flow is computed from, and a pack is never folded into it. The
  // pack still appears, because a shortfall with no way to close it is worse
  // than no figure at all — but it appears as its OWN pill and its own clause,
  // beside the included number rather than inside it.
  "flow.plan.credits.edits":
    "On {plan} your credits edit {covered} of your videos a month.",
  "flow.plan.credits.editsPack":
    "On {plan} your credits edit {covered} of your videos a month, and a {credits} credit pack covers the rest.",
  "flow.plan.credits.packs":
    "Need more? Credit packs get cheaper per credit the bigger the pack.",
  // ⛳ THE BAR, WHEN THERE IS NOTHING TO DRAW (2026-09-04). Somebody who asked
  // for no editing spends no credits, and the bar drew one
  // full segment of leftovers with a label about edits they never asked for —
  // a picture of a budget being used, for a month that uses none. Owner:
  // *"dont overwhelm them"*. One line instead, and it says the thing that
  // actually applies to their month: credits are only for editing.
  "flow.plan.credits.nothing": "Your month uses no credits. Credits are only for editing.",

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
  // ⬅️ `.hoursLine` AND `.videosLine` DELETED 2026-09-04. They restated, in
  // grey type under the money, what the time graphic now draws: how long a
  // video takes and how many of them a month is. `flow.jump.timeHeading` and
  // `TimeSplit` say it in one look.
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
  // ⬅️ `.savingsHeading`, `.savingsRow` AND `.savingsWarmup` DELETED
  // 2026-09-04. They drew two bordered boxes, "Pro" and "Max", each with an
  // hours figure and a money figure. Owner, pointing at them: *"all this is
  // too wordy it needs to be expressed with graphics and ui better"*.
  // What replaced them is the realisation beat's `VideosADay` graphic, which
  // puts TODAY and all three plans on one axis — so the comparison is a length
  // before it is a number, and Lite is in it, which the two boxes never were.
  // The hours survive as `flow.jump.hoursBack` under that graphic.
  // ⚠️ SHOWN ONLY WHEN THE TWO FIGURES ARE ACTUALLY EQUAL. Owner, 2026-09-01:
  // *"also how is pro and max the same earnings"*. They are equal whenever the
  // visitor's editing ask fits inside PRO's credits: below that point the two
  // tiers automate the same legs for the same share of the month, and the only
  // thing MAX buys is posting capacity, which does not bind until you post
  // more than PRO's cap a day.
  // ⬅️ THIS IS NOW THE THIRD OF THREE. `flow.plan.noEditingTie` covers the
  // month with no editing at all and `flow.plan.maxEdits` covers the month
  // where MAX's credits genuinely reach further; this is what is left.
  // `{posts}` is `PLAN_LIMITS.pro.postsPerDay`, never typed.
  // ⛔ AND IT IS A CLAIM ABOUT **THIS** MONTH, NOT A RULE. It read "Max earns
  // the same as Pro until you post more than {posts} a day", which is a
  // general law about the two tiers, and the model disproves it: a month at 30
  // a day comes out 37 on PRO and 38 on MAX, both nowhere near the cap. The
  // sentence is only ever true of a visitor whose editing ask fits inside
  // PRO's credits, which is exactly the condition the component now checks
  // before reaching for it, so it says so about them and stops.
  "flow.reveal.savingsTie":
    "For the month you described, Max gives you back the same time as Pro. Pro stops at {posts} posts a day; past that you would need Max.",
  // ⬅️ `flow.reveal.seePlans` ("See what each plan gets you") DELETED
  // 2026-09-04. Owner, pointing at the button in the reveal's top-right:
  // *"Why is there a button to go to the prices of the plans when, legit, the
  // pricing cards are right under the thing? Either make it a separate page or
  // a separate step after the conclusion where the pricing cards reveal
  // themselves, or just remove these buttons or replace them somewhere else"*.
  // The second option was taken: the cards are a STEP now, so the button is
  // not a shortcut past anything, it is the Next of its own beat. The two keys
  // below are those Nexts.
  "flow.result.next.plan": "Which plan fits",
  "flow.result.next.cards": "See all plans",
  // ⛳ THE THREE CHAPTER MARKS. Owner, 2026-09-04: *"for the typeform it should
  // tell a story about the creator's workflow and the potential"*. A story has
  // chapters and they say where you are, so the eyebrows now name the beat
  // rather than the screen: where you are today and where Ripple takes you,
  // then the plan, then the bill.
  //
  // ⬅️ BEAT ONE WAS `flow.progressResult` ("Your result") and beat three was
  // `pricing.costEyebrow` ("And what it costs"). Both of those keys STAY where
  // they are — `flow.progressResult` is still the progress rail's label and
  // still beat one's landmark name, and `pricing.costEyebrow` is still the
  // cards' own label on the landing page. What changed is only what is PRINTED
  // above each beat, which is a different job from what a landmark announces.
  "flow.result.jump": "Today, and with Ripple",
  "flow.result.plan": "Your plan",
  "flow.result.cards": "What it costs",

  // ── BEAT ONE: THE REALISATION ──────────────────────────────────────────
  // Owner, 2026-09-04: *"The goal of the typeform is to make the creator
  // realize how many more videos they could be pumping out if they just
  // optimize the workflow with Ripple."* and *"Readjust the results at the end
  // of the form based on that motive."* So the largest thing on the screen is
  // the JUMP IN VIDEOS, in their own numbers, and the money follows it instead
  // of leading it.
  //
  // ⬅️ `flow.jump.today` AND `flow.jump.hero` DELETED 2026-09-05, AND THE BEAT
  // DID NOT LOSE THEM — IT STOPPED SELLING THE WRONG UNIT.
  //
  // They read "You make {videos} videos a day today." and "With {plan} you
  // could make {videos} a day." Owner, 2026-09-05, on that hero: *"this should
  // be talking about money not videos"*. A UGC creator does not buy a video
  // count, they buy what the count PAYS, and the model already held both
  // figures (`monthlyBasePay` and `PlanVideoDay.monthlyEarningsOnPlan`).
  //
  // So the hero is the MONEY now, labelled by the two keys that already named
  // exactly these two figures one section lower — `flow.reveal.eyebrow` for
  // the before and `flow.reveal.withEyebrow` for the with-Ripple hero. ⛔ No
  // new key was minted for a sentence that already existed on the page: the
  // "What that pays" section that used to carry them is deleted (owner: *"also
  // remove this section beucase it'll be stated up top how much potential
  // money you could make with ripple"*), so the labels MOVED UP rather than
  // being duplicated, and the four locales keep their existing translations.
  //
  // The VIDEO story is not lost: `flow.jump.videosHeading`'s graphic still
  // draws the day against all three plans, and `flow.jump.cap` still names the
  // posting limit in videos when it is what held the money down.
  "flow.jump.cap":
    "{cap} a day is {plan}'s posting limit, and we will not promise a number no plan can publish.",
  // Shown INSTEAD of the hero when filming came back as zero minutes. Filming
  // is the divisor, so a zero is not a small day, it is no answer at all — and
  // the question requires a minute, so this is a hand-edited payload rather
  // than something a visitor can type. ⛔ Nothing is defaulted on their behalf.
  "flow.jump.checkMinutes": "Check your minutes.",
  "flow.capacity.scenario": "At {deals} active Deals ({videos} videos/day), keeping your videos per Deal, pay, and time per video the same: {scenario}/mo scenario. {limit}",
  "flow.capacity.limit": "That is {plan}'s UGC Deal limit.",
  // UI-2 (2026-10-22): the scenario can run past the plan's daily posting cap
  // (Pro 3 Deals at 5 a Deal is 15 a day on a 10-a-day plan). Said, not hidden.
  // No cap figure here: the card's own list already prints posts a day, and a
  // figure gets one home (owner 2026-10-20).
  "flow.capacity.manual": "Past {plan}'s daily posting limit, {manual} a day would stay manual.",

  // ── BEAT ONE, GRAPHIC (a): where a video's time goes ───────────────────
  // ⬅️ `flow.jump.fromHeading`, `.posting`, `.editing` AND `.ideas` DELETED
  // 2026-09-04. They were three tick-marked sentences headed "Where the extra
  // videos come from". Owner: *"all this is too wordy it needs to be expressed
  // with graphics and ui better"*. The stacked bar carries the same minutes
  // and shows the ink collapse onto filming, which is the whole claim.
  "flow.jump.timeHeading": "Where a video's time goes",
  // The four legs, as NOUNS. ⛔ Not `flow.leg.*`: those are the QUESTION
  // labels ("Ideating it", "Filming it") and a gerund is wrong on a bar
  // segment. `post` names warm-up too, because that is what the leg contains.
  "flow.jump.leg.ideate": "Find ideas",
  "flow.jump.leg.film": "Film",
  "flow.jump.leg.edit": "Edit",
  "flow.jump.leg.post": "Post",
  "flow.jump.minutes": "{minutes} min",
  "flow.jump.rowToday": "Today",
  "flow.jump.rowPlan": "With {plan}",
  "flow.jump.rippleDoes": "Ripple does this",
  // The bar's own summary, for a screen reader, which cannot see a width.
  "flow.jump.timeSummary":
    "One video takes you {today} minutes today. On {plan} it takes {planMinutes}.",

  // ── BEAT ONE, GRAPHIC (b): videos a day ────────────────────────────────
  // ⛳ REWORDED 2026-09-05 TO THE OWNER'S OWN WORDS: *"Amount of videos you
  // make a day"*. It was "Videos a day", which named the AXIS rather than the
  // question the graphic answers, and read as a column header on a chart that
  // has no columns of that name. ⚠️ The heading is no longer an ALL-CAPS mono
  // eyebrow either — see `GraphicHeading` in components/pricing/flow/
  // graphics.tsx: a sentence-shaped label set in micro caps reads as a legend,
  // which is the form the owner asked us to leave behind.
  "flow.jump.videosHeading": "Amount of videos you make a day",
  // On a column whose figure was held down by that plan's own posting limit.
  "flow.jump.capMark": "At the posting cap",
  "flow.jump.hoursBack": "{hours} hours back a month.",
  // ⛳ BEAT ONE, GRAPHIC (c): THE DEALS STORY (2026-09-04).
  // Owner, on the deals question: *"whats this info used for, the monthly
  // amount of vids is divided across these deals, do you meanion how many more
  // ugc deals a person can onboard and how many more vids they can do a day
  // with ripple if they used it? Say a ugc deal makes them post 3 vids a day,
  // thats the basline you should do calculations from"*.
  // `{count}` is their own per-deal rate applied to the day the plan gets them
  // to, capped at that tier's campaign limit. ⛔ The owner's "3 vids a day" is
  // an illustration of the SHAPE; the rate is theirs, never a constant.
  // ⛳ REWORDED 2026-09-05 TO THE OWNER'S OWN WORDS: *"UGC deals you can
  // handle"*. "could run" is the conditional the rest of this beat spent two
  // rounds removing; the graphic under it is a capacity, and capacity is
  // something you HANDLE.
  "flow.jump.dealsHeading": "UGC deals you can handle",
  // ⚠️ "Room for {n} more", NOT "{n} more deals". English needs a plural for
  // the noun and this catalogue has no plural machinery, so a count of one
  // printed "1 more deals with Pro" in the first capture. The noun moves to
  // the invariant half of the sentence.
  "flow.jump.dealsMore": "Room for {count} more with {plan}, at your own rate.",
  // The honest no-change case. A plan that carries the same number of deals is
  // not a failure, and inventing a gap is what this chapter keeps refusing.
  "flow.jump.dealsSame":
    "{plan} carries the deals you already run, with room to post more in each.",
  // Shown INSTEAD of the four columns when they told us no deals. There is no
  // per-deal rate to divide by, so the beat asks rather than drawing zeroes.
  "flow.jump.dealsNone":
    "Tell us your deals to see how many more you could run.",
  // Under a column whose real count is past what the tile row draws.
  "flow.jump.dealsMoreTiles": "+{count} more",
  // ⛳ THE EDIT LEG'S OWN LABEL, UNDER THE TIME BAR (2026-09-04). Owner: *"why
  // is editing not covered and chekced off when max campaign allwos auto
  // editing"*. The segment was always split by the minutes Ripple really
  // takes; what it could not say is what the split was OF. `{covered}` is
  // `editedPerMonth` and `{requested}` is the same month at the share they
  // asked for, so the sentence and the width are one figure.
  "flow.jump.editedOf": "{covered} of {requested} edited for you.",
  // ⛳ AND THE OTHER HALF OF THE SAME QUESTION. A visitor who asked for no
  // editing sees the edit leg fully inked with no tick — true, and it reads as
  // a refusal on a tier that plainly does edit. The owner asked exactly that,
  // so the bar answers it in place rather than leaving him to find the tie
  // sentence one beat later.
  // ⛳ ONE HOME FOR "NONE ASKED" (2026-10-22). The ask mark already reads
  // "0 asked" on the same bar, so this line no longer opens with "You asked
  // for no editing, so it stays yours." (owner 2026-10-20: "dont have ui
  // repeating same info multiple times"). It keeps the one thing the mark
  // cannot say: the plan would edit.
  "flow.jump.editedNone": "{plan} edits for you whenever you want it.",
  // ⛳ THE DASHED ASK BOUNDARY, NAMED (2026-09-05). The round before this one
  // split the inked remainder of the edit leg at the ask, so the hollow half
  // reads as covered-of-requested — and left the reader a hairline in the
  // middle of a segment with nothing saying what it marks. This is that label,
  // anchored to the boundary on a leader exactly like the four leg labels.
  // `{count}` is `editsRequestedPerMonth`, the same denominator
  // `flow.jump.editedOf` counts against, so the mark and the sentence are one
  // figure. ⛔ Three words: the picture is doing the explaining.
  "flow.jump.asked": "{count} asked",

  // ── BEAT ONE, THE MONEY ────────────────────────────────────────────────
  // ⬅️ `flow.jump.money` AND `.moneyCapped` DELETED 2026-09-04. They were a
  // sentence restating two figures the reader could already see ("That is
  // {today} a month today. At {low} a day it is {lowMoney}..."). Two big
  // figures side by side ARE the comparison; the sentence was the third copy.
  // ⬅️ AND `flow.jump.moneyHeading` ("What that pays") DELETED 2026-09-05 WITH
  // THE WHOLE SECTION UNDER IT. Owner: *"also remove this section beucase
  // it'll be stated up top how much potential money you could make with
  // ripple"*. The two figures it headed are the beat's HERO now, so the
  // section was a second, smaller print of the number at the top of the same
  // screen. ⛔ Do not re-add it: `flow.reveal.eyebrow` and
  // `flow.reveal.withEyebrow` are the labels, and they live on the hero.

  // ── BEAT THREE: the billing interval, back on the cards ────────────────
  // Owner, 2026-09-04: *"Also I don't see the yearly toggle to get to the
  // yearly prices."* The toggle was deleted on 2026-09-04 (both prices printed
  // on every card), and he wants to be able to SWITCH. ⚠️ These are new keys
  // rather than the deleted `pricing.monthly` / `pricing.yearly` /
  // `pricing.toggleAria`: those belonged to the page catalogue's old pricing
  // block, and the control they label now lives in the typeform's result
  // chapter.
  // The cards beat's one line of copy. The eyebrow above it is
  // `pricing.costEyebrow` ("And what it costs"), which the cards already wore.
  "flow.cards.lead": "{plan} is the one we picked for your month. Here are both plans.",
  // The yearly view's sub-line. ⚠️ A SECOND KEY RATHER THAN A REUSE OF
  // `pricing.yearlyBilling`: that one starts "or ${monthly}/mo billed
  // yearly...", which is what you say when the MONTHLY price is the big
  // number. On the yearly view the per-month figure above it is already the
  // yearly one, and "or $124/mo billed yearly" under $124/mo is nonsense.
  "flow.cards.billedYearly": "Billed yearly, ${total} a year, {percent}% off",
  "flow.cards.monthly": "Monthly",
  "flow.cards.yearly": "Yearly",
  "flow.cards.intervalAria": "Show yearly prices instead of monthly",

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

  // ── The plan cards: Pro and Max (owner, 2026-10-21: *"Old plans exactly"*;
  // Lite is off sale). At most five short noun lines a card, every number a
  // token read from `PLAN_LIMITS` / `MONTHLY_CREDIT_ALLOTMENT`, never typed.
  // The row holding `{credits}` carries the credits `i` (see
  // `planCreditsLineIndex`).
  "plan.line.pro.0": "{posts} posts a day",
  "plan.line.pro.1": "{deals} UGC deals",
  "plan.line.pro.2": "Video editing done for you",
  "plan.line.pro.3": "{credits} credits a month",
  "plan.line.pro.4": "Inspiration library",
  "plan.line.max.0": "{posts} posts a day",
  "plan.line.max.1": "{deals} UGC deals",
  "plan.line.max.2": "Video editing done for you",
  "plan.line.max.3": "{credits} credits a month",
  "plan.line.max.4": "AI research agent",
  "plan.not.pro.0": "AI research agent",
  "plan.getHeading": "What you get",
  "plan.notHeading": "Not included",
  "plan.recommendedForYou": "Recommended for you",

  "plan.railsSummary": "Posting is free on every plan. Credits are only for editing.",

  "trial.limitSentence": "Your trial ends after {days} days.",
  "trial.shortLabel": "{days}-day free trial",
  "trial.includesSentence": "Full Max access, no card required.",
} as const;

/**
 * ═══ THE HELPERS app/LandingClient.tsx CALLS ═══════════════════════════════
 *
 * The landing cards are Pro and Max. Each card's lines are the
 * `plan.line.<tier>.<n>` / `plan.not.<tier>.<n>` keys above, in order,
 * resolved through `t` so every locale renders the same rows. They take the
 * translator as their first argument because they are not hooks.
 */
export type LandingT = Translator<"landing">;

/** The tiers the landing cards show, in card order. */
export const CARD_TIERS = ["pro", "max"] as const;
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
    credits: MONTHLY_CREDIT_ALLOTMENT[plan === "pro" ? "PRO" : "MAX"],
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
 * Which "What you get" row carries the credits `i`: the one whose ENGLISH
 * source holds `{credits}`. Matched on the key, not the rendered text, so it
 * lands on the same row in every locale.
 */
export function planCreditsLineIndex(plan: CardTier): number {
  return cardKeys("plan.line", plan).findIndex((k) =>
    landingPricing[k].includes("{credits}"),
  );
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
  // The trial's credit grant, said as the edits it buys (lib/credits/trial-grant.ts).
  edits: TRIAL_GRANT_EDITS,
  // ⚠️ `{days}` IS NOW THE ONLY BOUND THESE STRINGS NAME (owner, 2026-08-31,
  // later the same day: *"it should be 7 days, theres no 5 posts and the trial
  // is over"*). `{posts}` stays in the bag because `pricing.trial*` still
  // describes what the credit grant buys. Same rule as ever: derived from
  // `TRIAL_DURATION_MS`, never typed, so moving the trial to 14 days cannot
  // leave four languages saying 7.
  days: TRIAL_TOTAL_DAYS,
};
