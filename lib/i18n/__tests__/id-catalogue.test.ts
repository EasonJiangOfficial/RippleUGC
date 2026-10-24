/**
 * THE INDONESIAN CATALOGUE (lib/i18n/id/**), checked against English.
 *
 * The four files are imported DIRECTLY rather than through `TRANSLATIONS`,
 * because registration in lib/i18n/catalogue.ts is a separate, single-owner
 * step: this suite has to pass before the locale is wired up, not after.
 *
 * ⚠️ WHY THERE IS NO "IS IT NON-LATIN?" CHECK HERE. The Hindi and Urdu
 * catalogues can be proved translated by their script alone. Indonesian is
 * written in the Latin alphabet and legitimately KEEPS English loanwords and
 * brand names ("Dashboard", "Marketplace", "Discord", "PayPal", "MP4"), so a
 * script test would either pass on untouched English or fail on correct
 * Indonesian. The real proof is a differs-from-English assertion over a sample
 * of whole SENTENCES, where a copied English string cannot hide.
 *
 * The expensive mistake this file exists to catch is a mistyped `{token}`:
 * `interpolate()` leaves an unmatched token visibly in place, so `{coutn}`
 * ships to a real editor's screen as literal braces. That is a SET comparison
 * per key, below.
 */
import { describe, it, expect } from "vitest";
import { PENDING_TRANSLATION } from "./pending-translations";
import { en, NAMESPACE_NAMES, type NamespaceName } from "../en";
import type { Namespace } from "../catalogue";
import { workspace } from "../id/workspace";
import { marketplace } from "../id/marketplace";
import { earnings } from "../id/earnings";
import { jobs } from "../id/jobs";
import { landing } from "../id/landing";

const id: Record<NamespaceName, Namespace> = {
  workspace,
  marketplace,
  earnings,
  jobs,
  landing,
};

/** Every distinct `{token}` in a string. The same regex `interpolate` uses. */
function tokensOf(value: string): Set<string> {
  return new Set(value.match(/\{(\w+)\}/g) ?? []);
}

/** The key count each namespace was translated at, as a regression floor. */
const EXPECTED_KEYS: Record<NamespaceName, number> = {
  // ⚠️ RAISED 2026-08-28, when the 164 outstanding editor keys were
  // translated. A floor is raised as work lands and is NEVER lowered: the
  // literal is what still catches a key silently disappearing from this
  // catalogue, which the pending-filtered `missing` check below cannot see.
  // 210 -> 304 (2026-08-28, second pass): the account menu, the queue board,
  // the onboarding brief cards, the Discord card and the Resources library,
  // every one of which was found rendering in ENGLISH on a live editor page.
  // 304 -> 309 (2026-08-29): the five editor onboarding "put the page away /
  // bring it back" keys, translated in all four locales.
  // 309 -> 320 (2026-08-29): the Discord card's honest states. Three under the
  // Connect button (what Discord's consent screen is about to ask, how long
  // set-up takes, and that the invite is the faster route to a role) and the
  // eight that MOVED the "which half is missing" panel out of hard-coded
  // English, including the new "in the server, not set up yet" pair. All
  // translated in all four locales; nothing was parked as pending.
  // 320 -> 345 (2026-08-31): the editor APPLICATION, which turned out to be
  // translated four times over and shown to nobody. `/become-editor` rendered
  // a hard-coded English fork of BecomeEditorCard + EditorApplicationForm, so
  // the `application.*` and `become.*` keys below resolved on a screen no
  // applicant ever reached. The fork is deleted and the page renders the real
  // component; these 25 are what it needed on top: the five COUNTRY names, the
  // years / software / turnaround OPTION labels (previously English literals
  // in lib/editor/application.ts), the "rejected" state the fork had and the
  // card did not, and the three server-refusal sentences the page now maps by
  // `state` instead of by the route's English text.
  // 345 -> 351 (2026-09-07): six assigned-editor contact strings,
  // translated in every supported locale. No new pending gap.
  // 351 -> 354 (2026-10-12): the three editor hand-off note strings
  // (EditorNoteField label + placeholder, "Notes from the creator"),
  // translated in all four locales.
  workspace: 354,
  // 117 -> 119 (2026-08-28): "brief.round" and "brief.revisionNote", the two
  // keys that let an editor see a job came BACK and why.
  // +5 (2026-09-07): dynamic-note translation label, toggles, failure and retry.
  marketplace: 171, // -2 (2026-10-23): sendCreditPrice / sendCreditPriceOne deleted (editing is included with Pro and Max; nothing reads them). +20 multi-video request, asset, delivery and recorded-pay keys
  // 129 -> 135: the three withdrawal status words and the three tax `who`
  // sentences, both re-keyed off values the SERVER still composes.
  // Payout method selection, translated across all locales.
  // 136 -> 152 (2026-09-18): org-editor charging card.
  // 152 -> 160 (2026-09-18): default + per-video rates, 8 keys, all four locales.
  // 160 -> 166 (2026-10-17): the six Money Lost calendar keys, all four locales.
  // 166 -> 165 (2026-10-19): "calendar.day.missed" deleted; money only, never a count.
  // 165 -> 167 (2026-10-19): stat row swaps Paid days + Top video (4 keys out)
  // for Projected income + Income earned so far (6 keys in), all locales.
  // 167 -> 166 (2026-10-20): orphans calendar.subtitle/legend and the earned
  // hints out (4); byDeal.titleIn, projected.labelIn, earned.labelIn in (3).
  // 166 -> 165 (2026-10-20): calendar.projected.hintPast out; one base-pay
  // hint serves every month.
  // 165 -> 167 (2026-10-20): calendar.stat.avgPerVideoIn / avgPerJobIn, so a
  // past month's Avg row names its month like Lost and By UGC Deal do.
  // 167 -> 166 (2026-10-20): calendar.bestWeek.hint out; an empty Best
  // week shows its empty copy in the hint slot (review F1).
  // 166 -> 163 (2026-10-23): editor pay is dollars only. withdraw.available.rate,
  // orgCharge.creditsPerVideo and orgCharge.creditsDue deleted.
  earnings: 163,
  // 110 -> 155 (2026-09-01): the CREATOR's own /editing page. `app/editing/page.tsx`
  // now mounts `EditorLocaleProvider`, and `components/creator-editing/**` was
  // 100% hard-coded English, so the selector on that page changed nothing. The
  // 45 `creatorPage.*` keys are the whole surface (chrome, empty and error
  // states, the ask card, the submit panel, the withdraw control and the two
  // reachable state notes), translated in hi, tl, ur and id in the same commit;
  // nothing parked as pending. Raised as work lands, never lowered.
  jobs: 110,
  // ⚠️ NEW NAMESPACE, 2026-08-31: the LANDING page. Owner: *"also have it on
  // the landing page nav bar too to translate the landing page"*. 419 keys, in
  // three English fragments (the page itself, the animated product demo in the
  // hero, and the pricing flow / plan cards / trial copy), spread into one
  // namespace. Same rule as every floor above: raised as work lands, never
  // lowered.
  // 419 -> 461 (2026-08-31): the 42 keys the pricing flow's typeform stage,
  // its four leg questions, the reveal, the personalised earnings badge and
  // the plan clip lines added, translated in hi, tl, ur and id. Nothing was
  // parked as pending.
  //
  // ⬅️ 461 -> 459 (2026-08-31). THE ONE LEGITIMATE WAY THIS NUMBER GOES DOWN:
  // the ENGLISH source deleted the keys, so Indonesian did not "shrink", it
  // mirrored a deletion. `plan.included.lite.6` and `plan.included.pro.7` were
  // both "AI research agent", removed from the LITE and PRO cards when the
  // owner narrowed the agent to MAX (*"Allow the new pro plan to have the
  // inspiration page but don't allow them to have the ripple agent"*).
  // `plan.included.max.7` is untouched. Lowering this literal for any OTHER
  // reason is the exact regression it exists to catch: check `lib/i18n/en/**`
  // no longer defines the key before you touch it.
  //
  // 459 -> 460 (2026-09-01): `nav.forEditors`, one key, RAISED because the
  // English side added it. Owner: *"add an editors item in the nav bar on the
  // landing page to get to the editors landing page"*. Translated in hi, tl,
  // ur and id in the same commit; nothing parked as pending.
  //
  // 460 -> 514 (2026-09-01): the 54 `editors.*` keys, the whole of `/editors`
  // (`app/editors/EditorsClient.tsx`). Owner: *"for the translation on editors
  // page it should carry over to the become editor route and form"*. The pitch
  // page that leads to `/become-editor` had no i18n at all, so there was
  // nothing to carry from. Translated in hi, tl, ur and id in the same commit;
  // nothing parked as pending.
  //
  // 514 -> 509 (2026-09-01): a NET FALL, and the first one. ⚠️ THE COMMENT
  // BELOW SAYS THIS NUMBER GOES UP AND NOT DOWN, and that rule is about a key
  // vanishing from INDONESIAN while English still has it. This is the other
  // case: ENGLISH deleted 13 keys and added 8, so Indonesian tracking it down
  // to 509 is the catalogue staying in step, not drifting out of it. Lowering
  // the floor is only correct alongside the English deletion in the same
  // commit, which is what this is.
  //
  //   -13, all deleted from `en` first, by owner instruction:
  //        `flow.skip`, `flow.skipAria` — *"this shouldnt exist on the
  //           typeform"*, the skip-to-pricing exit;
  //        `flow.capability.included`, `flow.reveal.push` — replaced by the
  //           warm-up figure and the Pro-and-Max savings block;
  //        `pricing.startHere`, `pricing.trialHeading`, `pricing.trialBody`,
  //           `pricing.trialStep1`–`4`, `pricing.trialCta` — *"get rid of this
  //           card and change button on max to 7 day free trial of max"*;
  //        `plan.bridge` — *"get rid of this sectoin since the teypform is
  //           covering it"*.
  //   +8:  `flow.capability.warmupSaved`, `flow.reveal.savingsHeading`,
  //        `flow.reveal.savingsRow`, `flow.reveal.savingsWarmup`,
  //        `flow.reveal.savingsTie`, `pricing.trialCtaMax`,
  //        `pricing.trialNoCard`, `badge.personal.warmup`.
  //
  // Translated in hi, tl, ur and id in the same commit; nothing parked as
  // pending.
  //
  // 509 -> 511 (2026-09-01): the reveal's hero flip. Owner: *"the big number
  // should be what they make with ripple then theres a comparison number
  // number thats next to it for wihtout ripple"*. Two keys —
  // `flow.reveal.withEyebrow` (the with-Ripple hero, which MUST carry its
  // `{plan}` token) and `flow.reveal.delta` (the difference between the two
  // figures). Translated in hi, tl, ur and id in the same commit; nothing
  // parked as pending.
  //
  // 511 -> 512 (2026-09-02): the landing typeform gate. -1 `pricing.trialPill`
  // (owner, pointing at the "TRY MAX FREE, POSTED FOR YOU" chip above the
  // heading: *"remove this"*); +2 `pricing.lockedHeading` and
  // `pricing.lockedCta`, the copy that now stands where the plan cards do
  // until the flow is finished (*"I already told you I shouldnt be able to
  // see this unless I finish the typeform"*). Translated in hi, tl, ur and id
  // in the same commit; nothing parked as pending.
  //
  // 512 -> 513 (2026-09-03): `plan.inherit` — "Everything in {plan}, plus:",
  // the line Pro and Max now open with instead of restating every row they
  // inherit (owner: *"Instead of restating everything that the previous plans
  // have, they should just say 'everything in Lite' or 'everything in Pro'"*).
  // ONE key for both tiers — the plan name is a token. Translated in hi, tl,
  // ur and id in the same commit; nothing parked as pending.
  // 513 -> 544 (2026-09-03): the plan chapter and the recommendation it feeds.
  // The four question/hint pairs that ask what the creator wants posted,
  // edited, warmed up and how many UGC deals they run, plus the whole
  // `flow.plan.*` reveal (heading, pick line, the five "what you need" lines,
  // the five comparison columns, the tick/cross accessible names, the top-up
  // sentence and the boosted-deal assumption). Translated in hi, tl, ur and id
  // in the same commit; nothing parked as pending.
  // 544 -> 538 (2026-09-03): the launch hero replaced the old one, so
  // eight `hero.*` keys were DELETED from English and from all four
  // locales (the pill, the four morphing accent words, the two headline
  // lines and the schedule-videos subhead) and two were added
  // (`hero.heading`, `hero.paragraph`), translated in all four. This is
  // the one way the literal legally goes down: English itself shrank, so
  // the count still means "nothing disappeared silently".
  //
  // ⬅️ 538 -> 392 (2026-09-03): the LARGEST legal fall this literal has taken,
  // and it is the same one legal reason as every fall above it — THE ENGLISH
  // SOURCE DELETED THE KEYS FIRST. 146 keys per locale, in hi, tl, ur and id
  // in this commit, mirroring `lib/i18n/en/landing/page.ts`. Nothing was
  // parked as pending; `PENDING_TRANSLATION.landing` is still `[]`.
  //
  // Owner, 2026-09-03, walking down his own landing page a screenshot at a
  // time: *"get rid of this section"* (the WORKFLOW strip, "You create. We
  // handle the rest."), *"get rid of this too"* (SCHEDULING, "Schedule once,
  // publish everywhere"), *"get rid of this"* (EARNINGS, "Track every dollar
  // you earn"), *"and this"* (DASHBOARD, "Your command center at a glance"),
  // *"and this get rid of it"* (AUTO-SCHEDULE, "Drop videos in Drive, we
  // handle the rest") — then, for what was left: *"lowkey get rid of
  // everything ... except for the new sections im telling you to make"*.
  //
  // The eight prefixes that went, with the JSX that rendered them:
  //   `logos.`          (1)  the "Now posting" brand strip
  //   `workflow.`       (26) the 6-step automation timeline + 3 stat cards
  //   `scheduling.`     (28) "Schedule once, publish everywhere" + New Post
  //   `earningsSection.`(25) "Track every dollar you earn" + Finances chart
  //   `dashboard.`      (14) "Your command center at a glance"
  //   `drive.`          (11) "Drop videos in Drive, we handle the rest"
  //   `more.`           (32) the "Everything else you need" carousel
  //   `finalCta.`        (5) the closing "Ready to stop posting manually"
  // plus four orphaned nav/footer links whose anchors died with the sections:
  //   `nav.features`, `nav.howItWorks`, `footer.features`, `footer.howItWorks`.
  //
  // ⚠️ HOW THE 146 WERE PROVED DEAD, because "the section looks gone" is not
  // proof: every key in `en/landing/page.ts` was matched, by its literal
  // quoted name, against every `t(...)` call site under `app/**` and
  // `components/**`. Exactly 147 had no call site; 146 were deleted and ONE
  // was kept — `hero.cta`, which `components/landing/HeroRivers.tsx` holds
  // deliberately (its own note explains why) so restoring the hero button is
  // a JSX change and not a translation round.
  //
  // ⛔ THE RULE IS UNCHANGED AND THIS DOES NOT RELAX IT. Lowering this literal
  // is correct ONLY alongside the English deletion in the SAME commit. Before
  // you touch it: confirm `lib/i18n/en/**` no longer defines the key. A key
  // vanishing from INDONESIAN while English still defines it is the exact
  // regression this absolute number exists to catch, and the pending-filtered
  // `missing` check above cannot see it.
  //
  // 392 -> 397 (2026-09-03): the WORD-STACK section, the one thing the owner
  // asked to be BUILT in the same instruction that deleted everything above.
  // Five keys RAISED because English added them: `wordStack.heading` (the
  // section's screen-reader heading) and the four display words —
  // `wordStack.editing`, `wordStack.warmup`, `wordStack.posting`,
  // `wordStack.inspo` (*"the words should be editing, warmup, posting,
  // inspo"*). Translated in hi, tl, ur and id in the same commit; nothing
  // parked as pending.
  //
  // ⚠️ id AND tl KEEP THE ENGLISH FORM FOR SOME OF THE FOUR ("editing",
  // "warmup", "posting", "inspo"), AND THAT IS A TRANSLATION, NOT AN
  // OVERSIGHT. They are the words Indonesian and Filipino creators actually
  // use in this niche — this file's own glossary already lists `video`,
  // `konten`, `caption`, `hook` and `views` as the ordinary Indonesian words,
  // and the Indonesian hero sentence has said *"Ripple bakal warmup akun
  // kamu"* since it was written. The differs-from-English proof below is a
  // SENTENCE sample precisely because single loanwords cannot carry it.
  //
  // 397 -> 398 (2026-09-03): `brandRibbon.label` — "used by creators at:", the
  // one string on the new brand-ribbon section (`components/landing/
  // BrandRibbon.tsx`) that is copy rather than a proper noun. The thirty brand
  // names on the band stay literals at their own sites. It renders TWICE and
  // both must agree: once as an `<text>` on the SVG curve, and once in the
  // `sr-only` list that gives a screen reader the band without thirty
  // repeating logos. Translated in hi, tl, ur and id in the same commit;
  // nothing parked as pending.
  // 397 -> 404 (2026-09-03): the STATEMENT section between the hero and the
  // word stack (owner: *"large text on screen ... 'you handle the filming,
  // we handle the'"*). Seven keys RAISED because English added them:
  // `statement.heading` (screen-reader heading) and the pieces the line
  // breaks are built from. Translated in hi, tl, ur and id in the same commit.
  //
  // 404 -> 402 (2026-09-03, same day): the owner restructured the lines —
  // *"move the word 'we' onto the same line as 'filming' and then 'handle
  // the' is on the same line"* — so the sentence is now `statement.l1` /
  // `accent` / `l2` / `l3`: two pieces (`l2Pre`, `l2Post`, `l4` → `l2`, `l3`)
  // deleted from English AND every locale in the same commit.
  //
  // 398 -> 397 (2026-09-03): the inspiration-library gate removed Lite's
  // "Video inspiration scraper" bullet, `plan.included.lite.5` (owner: *"limit
  // the inspiration page to pro and max plan no lite"*).
  //
  // 397 -> 402 (2026-09-03): the five `wordStack.scene.*` keys, the only words
  // in the word-stack section's four phone screens. Owner, on the posting
  // screen: *"this graphic doesnt look good I dont like the pill stuff,
  // actually have usernames for each platform card and button should say
  // post"*, and on the saved grid: *"should say saved posts at the top or
  // something the icon of posts is too subtle"*. Those scenes had been built
  // out of grey placeholder bars precisely so they carried no untranslated
  // copy; the bars became real text, so the text became keys. Translated in
  // hi, tl, ur and id in the same commit; nothing parked as pending.
  //
  // ⛔ THE CREATOR HANDLE AND THE PLATFORM FORMAT NAMES (Reels, Shorts, Feed)
  // ARE NOT KEYS. They are proper nouns, annotated `i18n-exempt` at their
  // sites — the same rule this file's docblock applies to TikTok and MP4.
  //
  // 402 -> 403 (2026-09-03): the landing design audit's B2. ONE key became
  // TWO — `pricing.lockedHeading` is gone, `pricing.lockedHeadingLead` and
  // `pricing.lockedHeadingAccent` replace it — because the gate's whole
  // sentence was set in `font-display italic`, and DESIGN.md § Type is
  // explicit that the serif goes on ONE word, not a line: "the sans around it
  // is what makes the serif read". Splitting it in the JSX alone was not an
  // option; the accent has to be a separate string so each language can put
  // it where its own grammar puts the payoff (Hindi and Urdu are verb-final,
  // so the accent there is the closing clause, not a translated "see it").
  // Translated in hi, tl, ur and id in the same commit; nothing parked as
  // pending.
  //
  // ⬅️ 403 -> 397 (2026-09-03): the pricing section and the quiz became ONE
  // section, and SIX keys lost their home. This is the same one legal reason
  // as every fall above it — THE ENGLISH SOURCE DELETED THE KEYS FIRST, and
  // hi/tl/ur/id followed in the same commit. Nothing parked as pending;
  // `PENDING_TRANSLATION.landing` is still `[]`.
  //
  // Owner: *"I told you the pricing section and quiz section should be
  // combined, where is there a separate section for pricing?"*, then, on what
  // decides the one section's face: *"depending on if the person has filled
  // out the form they either see the form or they see the results and pricing
  // cards"*, and, pointing at the intro heading and sub-line above the stage:
  // *"remove this"*.
  //
  //   pricing.headingLead / pricing.headingAccent   the intro heading, which
  //     announced a form directly beneath it that announces itself
  //   pricing.flowSubhead                           a sentence describing the
  //     four questions to somebody about to be asked them
  //   pricing.lockedHeadingLead / …Accent / lockedCta   the gate band that
  //     stood where the cards go. With one section the unfinished FORM is the
  //     "not yet" state, so a block whose only content was a button pointing
  //     back up at the form had nothing left to say.
  //
  // ⚠️ THE GATE'S GUARANTEE DID NOT GO WITH ITS COPY — the cards are still a
  // conditional render behind `flowAnswers`, and there is no second block to
  // scroll to at all now. See the tombstone in lib/i18n/en/landing/page.ts.
  // 402 -> 403 (2026-09-03): `footer.modelCredit` — the CC BY 4.0 attribution
  // for the 3D phone ("iPhone Air" by rtql8d on Sketchfab), translated in all
  // five locales; the owner's licence obligation for shipping the model.
  // 403 -> 408 (2026-09-03): the Hall of Fame section — `hallOfFame.h1/h2/
  // accent` (the heading split around its script accent), `hallOfFame.body`
  // (LOREM IPSUM in every locale by the owner's order: "Just put whatever
  // lorem ipsum in the paragraph right now. I'll fill it in later.") and
  // `hallOfFame.fieldLabel` (the particle field's accessible name).
  // 408 -> 416 (2026-09-03): the pricing reveal in plain English — the boosted
  // deal tooltip (`flow.plan.boostedTipLabel/boostedTip`), every plan's own
  // "Not on {plan}" list (`plan.notIncludedLite.2`, `plan.notIncludedPro.0/1`,
  // `plan.notHeading`), Lite's benefits heading (`plan.getHeading`) and the
  // recommended card's badge (`plan.recommendedForYou`). Owner: "Make this
  // breakdown easier to understand for someone who doesn't even know what a
  // boosted deal is."
  // 416 -> 421 (2026-09-04): the zero cases as sentences
  // (`flow.plan.needEditsNone/needBoostedNone/needCreditsNone` — "0 of them
  // edited for you" is arithmetic, not English) and the explicit editing
  // bullet on Pro and Max (`plan.included.pro.7`, `plan.included.max.9`).
  // Owner: "Editing is only included in the Pro and Max plans."
  // 421 -> 427 (2026-09-04): the word stack's three INTERLUDES — the dark
  // water between the steps with the owner's paragraph on it. Six keys
  // (`wordStack.interlude.{ideation,editing,warmupPosting}.{heading,body}`),
  // translated in hi, tl, ur and id in the same commit; nothing parked as
  // pending. Owner: "in between each of the steps in the footage, have a dark
  // overlay appear… with the paragraph in white text over it."
  // 427 -> 406 (2026-09-04): the plan cards got simple. Owner: "there's just
  // so much reiteration of everything. There are so many fucking words. It's
  // so wordy. No one wants to read all this. Honestly instead of framing it
  // as charging per UGC video, just use the actual price." -40: the eight
  // toggle / per-video keys in en/landing/page.ts (`pricing.monthly/yearly/
  // saveUpTo/toggleAria/ugcVideos/perMonth/billedMonthly/priceExplainer`),
  // `plan.tagline.*` (3), `plan.inherit`, the 23 `plan.included.*` bullets
  // and the five `plan.notIncludedLite/Pro.*` lines. +19: `plan.line.
  // {lite,pro,max}.0-4` and `plan.not.{lite,pro}.0-1`, the short lists the
  // cards render (PLAN_CARD_LINES). Translated in hi, tl, ur and id in the
  // same commit; nothing parked as pending.
  // 406 -> 410 (2026-09-04): the credits `i`. Owner: "next to the credits have
  // an i that breaks down how many videos those credits will get you in terms
  // of videos fully edited and posted to 3 platforms and warmed up and only
  // warmup and posting to 3 platforms, also mention how you can buy more
  // credits at a discount", "and how you can post normally to all platforms
  // without warmup and editing for free up to posting limit", "and it doesn't
  // cost any credits". Four keys (`flow.plan.creditsTipLabel` and
  // `flow.plan.creditsTip.{videos,free,packs}`), translated in hi, tl, ur and
  // id in the same commit; nothing parked as pending. Every figure the first
  // sentence interpolates is priced through the ledger's own rate table by
  // lib/pricing/credit-breakdown.ts, and the packs line quotes NO percent
  // because pack prices live in Stripe, not in this repo.
  // 410 -> 416 (2026-09-04): the testimonial band between the still deep and
  // the floor. Owner: "Create a testimonial section after the pixel field...
  // Instead of the images have cards with the quotes of these people, along
  // with their name at the bottom." SIX keys, and deliberately no quote among
  // them (`testimonials.{eyebrow,heading,caption,role,readMore,readLess}`):
  // the five testimonials live in components/landing/testimonials-data.ts and
  // are rendered lang="en", because translating a quotation puts words a real
  // creator never said inside their quotation marks under their real name.
  // Translated in hi, tl, ur and id in the same commit; nothing parked as
  // pending.
  //
  // ⬅️ 416 -> 414 (2026-09-04): the testimonial band's eyebrow and sub line.
  // The same one legal reason as every other fall in this ledger: ENGLISH
  // deleted the keys first and hi, tl, ur and id followed in the same commit,
  // so Indonesian is tracking a deletion, not drifting. Owner, pointing at
  // "IN THEIR OWN WORDS" over the heading and at "Five people who post with
  // Ripple every week, on what changed." beside it: "remove these". Both are
  // gone from lib/i18n/en/landing/testimonials.ts, and the band's header is
  // the heading alone. `testimonials.heading` is untouched.
  //   -2: `testimonials.eyebrow`, `testimonials.caption`
  //
  // 414 -> 415 (2026-09-04): `flow.plan.scale`, one key, RAISED because the
  // English side added it. Owner: *"How this app works is that it scales UGC
  // creators. Let's say they're making 5 videos a day, Ripple will help them
  // make 10 videos, 20 videos a day, so it should never recommend the light
  // plan."* The reveal now says what the recommended plan is sized for.
  // Translated in hi, tl, ur and id in the same commit; nothing parked as
  // pending.
  //
  // 415 -> 414 (2026-09-04): `footer.modelCredit`, the 3D phone's Sketchfab
  // line under the footer tagline. Owner: *"Remove this."* Removed from the
  // English side and all four locales in the same commit; the CC BY 4.0
  // obligation moves to DESIGN.md "The 3D phone" until a credits surface
  // exists.
  //
  // 414 -> 417 (2026-09-04): the nav's three feature labels. Owner: *"For the
  // nav bar why is pricing The only item on there should be all the different
  // main features on there too. Like auto-posting, auto-warm-up, editing"*.
  // `nav.autoPosting`, `nav.autoWarmup`, `nav.editing`, translated in hi, tl,
  // ur and id in the same commit; nothing parked as pending.
  //
  // 417 -> 444 (2026-09-04): the typeform's RESULT CHAPTER, rebuilt around the
  // owner's motive for the form: *"The goal of the typeform is to make the
  // creator realize how many more videos they could be pumping out if they
  // just optimize the workflow with Ripple"* and *"Readjust the results at the
  // end of the form based on that motive."* One reveal became three beats. Net
  // +27, every key translated in hi, tl, ur and id in the same commit; nothing
  // parked as pending. The sub-tallies below name what moved, in groups:
  //   +18: the chapter itself. `flow.result.plan`, `flow.result.next.plan`,
  //        `flow.result.next.cards` (the two Nexts that replace the deleted
  //        "See what each plan gets you" button), and the realisation beat:
  //        `flow.jump.today`, `.hero`, `.heroCapped`, `.cap`, `.fromHeading`,
  //        `.posting`, `.editing`, `.ideas`, `.money`, `.moneyCapped`, plus
  //        the cards beat's `flow.cards.lead`, `.billedYearly`, `.monthly`,
  //        `.yearly`, `.intervalAria` (the yearly toggle the owner could not
  //        find: *"Also I don't see the yearly toggle to get to the yearly
  //        prices."*).
  //   +10: the boosted and credit explainers that REPLACE `flow.plan.
  //        assumption`. Owner on that sentence: *"This doesn't make sense and
  //        doesn't mean anything to a UGC creator. You have to explain stuff
  //        like boosted campaigns: what they mean, how many credits it costs
  //        per video, how many videos they could get out with the amount of
  //        credits, etc."*
  //    +2: `flow.plan.why` / `flow.plan.whyMax`, the plan beat's one sentence
  //        of why, which is what `flow.plan.scale` became.
  //    +2: the credits `i` split into a LIST. `flow.plan.creditsTip.videos`
  //        and `.packs` out, `.full` and `.boostOnly` in, `.free` reworded.
  //        Owner: *"It should just be a listing ... literally just two or
  //        three lines with the information that makes sense."* The packs
  //        sentence is not lost; it moved to `flow.plan.credits.packs`.
  //    -3: `flow.plan.assumption`, `flow.plan.scale`, `flow.reveal.seePlans`,
  //        and the two credits-tip keys above, all deleted from the English
  //        side and from all four locales rather than parked.
  //
  // 444 -> 456 (2026-09-04, the SAME DAY, on two more owner rulings against
  // the chapter that had just landed). Reading the realisation beat's "make 10
  // to 20": *"is the 10-20 number the calculation or is the amount you set as
  // default? You shouldnt use default numbers, use calculations from the
  // quesitons"*. And on the explainer bullets and the "what each plan saves
  // you" boxes: *"all this is too wordy it needs to be expressed with graphics
  // and ui better"* and *"and more"*. So the hero became one derived number
  // and every explainer became a graphic that carries its own figures. Net
  // +12, all four locales translated in the same commit, nothing parked.
  //   +31: the graphics' labels. `flow.jump.leg.{ideate,film,edit,post}`,
  //        `.minutes`, `.rowToday`, `.rowPlan`, `.rippleDoes`, `.timeHeading`,
  //        `.timeSummary` (the stacked time bar); `.videosHeading`, `.capMark`,
  //        `.hoursBack` (the four videos-a-day figures); `.moneyHeading`,
  //        `.checkMinutes`; `flow.plan.diagram.*` x7 (the boosted diagram);
  //        `flow.plan.tile.*` x4 and `flow.plan.bar.*` x4 (the credit tiles
  //        and the spend bar); `flow.plan.freePosting`.
  //   -19: the prose they replaced. `flow.jump.{heroCapped,fromHeading,
  //        posting,editing,ideas,money,moneyCapped}`, `flow.plan.boosted.
  //        {cost,budget,yours,yoursNone,free}`, `flow.plan.credits.line`,
  //        `flow.plan.topUp`, `flow.reveal.{hoursLine,videosLine,
  //        savingsHeading,savingsRow,savingsWarmup}`. Deleted from `en` FIRST
  //        and mirrored here, which is the one legal reason this number falls.
  //
  // 456 -> 461 (2026-09-04, the same day again, on the last two rulings against
  // the chapter). On the boosted diagram: *"have facebook on there an include
  // it in calculations"*; and on a build where PRO and MAX both read the same
  // day: *"I swear pro and max are different, max has more features than pro
  // that reduce time more doesnt it?"* Net +5, all four locales translated in
  // the same commit, nothing parked, nothing deleted.
  // ⚠️ THE HEADER READ "456 -> 460 ... Net +4" AND THEN LISTED FIVE KEYS. The
  // five below are the real move and the value has always been 461; the two
  // figures in the sentence were the typo. Corrected rather than reconciled,
  // because a ledger whose total disagrees with its own entries is worse than
  // no ledger.
  //   +1: `flow.plan.diagram.facebook` — the fourth platform mark. The credit
  //       figures beside all four moved with it, but a number is not a key.
  //   +1: `flow.plan.bar.topUpVideos` — the top-up pill when the pack buys a
  //       bigger day, kept separate from `.topUp` so a pack that buys none
  //       cannot advertise "0 more videos a day".
  //   +2: `flow.plan.maxEdits` and `flow.plan.noEditingTie` — the one line
  //       that says how PRO and MAX differ FOR THIS VISITOR, in its two
  //       shapes. `flow.reveal.savingsTie` is the third and was already here.
  //   +1: `flow.plan.bar.included` — the dashed marker on the credit-spend
  //       bar, added after reading the capture: a month spending 360 credits
  //       against PRO's 90 drew a full bar that said "you are covered".
  //
  // 461 -> 462 (2026-09-04, reading the built screen back). PRO recommended
  // with MAX genuinely ahead printed NOTHING in the slot that is supposed to
  // say how the two tiers differ, because `flow.plan.maxEdits` is gated on a
  // MAX recommendation. Net +1.
  //   +1: `flow.plan.proEnough` — the fourth shape of that one line: names the
  //       gap and still lands on PRO, so it is not an advert for the tier we
  //       did not pick. Translated in all four locales in this commit.
  //
  // 462 -> 467 (2026-09-04, the design director's pass over the same chapter).
  // Owner, verbatim: *"for the typeform it should tell a story about the
  // creator's workflow and the potential, everything should be understandable
  // to the creator, the graphics and everything, dont overwhelm them, it
  // should be easy to understand and intuitive"*. Net +5, all four locales
  // translated in the same commit, nothing parked.
  //   +13, the story's own keys:
  //        `flow.plan.fig.{posts,edited,boosted,deals,credits}` — the five
  //          answers as a figure strip, labels rather than sentences;
  //        `flow.plan.creditsEdits` and `.creditsEditsPack` — what a tier's
  //          credits DO to their month, on the row that used to cross itself
  //          out under a badge saying RECOMMENDED;
  //        `flow.plan.boosted.notYours` and `.yours` — the explainer sized to
  //          their month: one line when they asked for none, their own figure
  //          on the diagram when they did;
  //        `flow.plan.bar.deals` — the third thing credits pay for, which the
  //          spend bar never drew;
  //        `flow.plan.credits.nothing` — the bar's one-line form for a month
  //          that spends nothing;
  //        `flow.result.jump` and `flow.result.cards` — the first and third
  //          chapter marks. ⚠️ `flow.progressResult` and `pricing.costEyebrow`
  //          are NOT deleted: they are still the progress rail's label and the
  //          cards' own label on the landing page. Only what the beat PRINTS
  //          moved, which is a different job from what a landmark announces.
  //   -8:  the five answer sentences and their three zero variants,
  //        `flow.plan.need{Posts,Edits,Boosted,Deals,Credits}` +
  //        `.need{Edits,Boosted,Credits}None`. They rendered as five bordered
  //        chips, each a whole sentence with its own parenthesis — a paragraph
  //        cut into boxes, and five stacked paragraphs at 390. Deleted from
  //        `en` FIRST and mirrored here, which is the one legal reason this
  //        number falls.
  //
  // ⛳ 467 → 476, THE TYPEFORM'S THIRD ROUND OF OWNER FEEDBACK (2026-09-04).
  //   -2:  `flow.question.posted` and `flow.hint.posted`. The plan chapter
  //        asked the volume a SECOND time, nine screens after screen one asked
  //        it, and the slider opened on the DEFAULT day — so a visitor who
  //        answered ten a day and left it alone had a form that believed five.
  //        Owner: *"initially in the form I said I can make 10 but its saying
  //        5 without ripple? this is a bug"* and *"why are there 2 steps with
  //        this when it's suppoesd to be just 1"*. `posted` is DERIVED from
  //        the volume answer now (`derivePosted`) and is not a question.
  //        Deleted from `en` FIRST and mirrored here, which is the one legal
  //        reason this number falls.
  //   +12, the three things the owner asked the result to say:
  //        `flow.jump.deals{Heading,More,Same,None,MoreTiles}` — the deals
  //          story, four tile counts out of THEIR own per-deal rate (*"the
  //          monthly amount of vids is divided across these deals, do you
  //          meanion how many more ugc deals a person can onboard"*);
  //        `flow.jump.editedOf` and `.editedNone` — the edit leg's own label
  //          under the time bar, both halves of *"why is editing not covered
  //          and chekced off when max campaign allwos auto editing"*: what is
  //          covered of what they asked for, and why a month that asked for
  //          none is inked;
  //        `flow.plan.whyMaxDeals` and `.whyMaxBoosted` — the other two
  //          ceilings Pro can run into, so beat two stops claiming the posting
  //          one every time (*"why is pro and max the same"*);
  //        `flow.plan.dealsRoom` — what the deal cap means for THEIR month;
  //        `flow.plan.credits.edits` and `.editsPack` — how many of their
  //          videos the allotment really edits, on the beat that draws it.
  //   +2, the two ways `recommendPlan` reaches MAX that beat two could not
  //        name (2026-09-05): `flow.plan.whyMaxCredits` and `.whyMaxEdits`.
  //        `maxReason` was three reasons and a `null`, and the screen read
  //        that `null` as the POSTING cap — so a month picked for MAX because
  //        PRO's INCLUDED CREDITS fell short, or because the uplift fired at
  //        all, was told it posts more than Pro allows when no cap was hit.
  //   +1, the time bar's ask boundary, named (2026-09-05):
  //        `flow.jump.asked`. The round before it split the edit segment at
  //        the videos they ASKED to have edited and left the reader a dashed
  //        hairline with nothing saying what it marked.
  //
  // ⬅️ 479 -> 476 (2026-09-05): A LEGAL FALL, and the same one legal reason as
  //   every fall above it — THE ENGLISH SOURCE DELETED THE KEYS FIRST, in this
  //   commit, and Indonesian (with hi, tl and ur) tracked it down. Nothing is
  //   parked in `PENDING_TRANSLATION.landing`, which is still `[]`.
  //   -3, all deleted from `en` first, by owner instruction on 2026-09-05:
  //        `flow.jump.today`, `flow.jump.hero` — the realisation hero sold a
  //          VIDEO COUNT (*"You make 5 videos a day today"* / *"With Max you
  //          could make 9 a day"*). Owner: *"this should be talking about
  //          money not videos"*. The hero is the money now, and its two labels
  //          are `flow.reveal.eyebrow` and `flow.reveal.withEyebrow`, which
  //          already existed and are already translated — so this is a NET
  //          DELETION rather than a swap;
  //        `flow.jump.moneyHeading` — the "What that pays" section it headed
  //          is deleted with it (*"also remove this section beucase it'll be
  //          stated up top how much potential money you could make with
  //          ripple"*). Its two figures ARE the hero above, so the section was
  //          the same number printed twice on one screen.
  // ⬅️ MERGED 2026-09-05: v2/qa's -3 (the money hero) and v2/catchup's
  //   +1 (`flow.jump.asked`) landed on the same base of 479.
  // 477 -> 478 (2026-09-07): the particle portraits' visible, unaffiliated
  // Hall of Fame label (`hallOfFame.fieldTag`), translated in all five locales.
  landing: 313, // -9 (2026-10-23, merged from main #1856): the "VAs and schedulers vs Ripple" compare left the landing (owner: "remove this section from landing page"); every compare.* key deleted from all five locales. -27 (2026-10-23, review UI-3): the earnings badge's badge.*, plan.clip.*, plan.sameAsPro and flow.capacity.* keys left with PlanEarningsBadge, deleted from every locale. +2 (2026-10-23, review UI-1): plan.line.pro.2 / plan.line.max.2, the view refreshes Pro and Max now state, translated in all four locales. -135 (2026-10-23): the typeform went (owner: "get rid of the typeform thing and just show the pricing cards") with its flow.* keys, and the plan-credit copy (plans grant no credits); Lite's plan.line.lite.* / plan.not.lite.* card lines came back. Deleted from every locale, not left untranslated. +1 (2026-10-22): `flow.capacity.manual`, the deal-capacity scenario past the daily posting cap (review UI-2), translated in all four locales. -54 (2026-10-21): boosted posting, Lite and warm-up copy (incl. nav.autoWarmup) left the landing with the features (owner: "boosted posting no longer exists"; "Old plans exactly") — the plan.line.lite.*, plan.not.lite.*, boosted, warm-up and phone-posting keys were deleted from every locale, not left untranslated. -5 (2026-10-04): the compare loses its "One video" row (compare.{row,va,buffer,repurpose,ripple}.post). +2 (2026-10-03): the compare drops its price row (-compare.row.month, -compare.price) and gains a VA column (+4 compare.va.*). +10 VA compare +15 Buffer/Repurpose landing compare (2026-09-19). +32 `faq.*`, the landing FAQ above the footer, translated in hi, tl, ur and id in the same commit (2026-09-28).
};

describe("the Indonesian catalogue", () => {
  it("covers all four namespaces", () => {
    expect(Object.keys(id).sort()).toEqual([...NAMESPACE_NAMES].sort());
  });

  for (const ns of NAMESPACE_NAMES) {
    describe(ns, () => {
      const english = en[ns] as Namespace;
      const indonesian = id[ns];

      it("invents no key English does not define", () => {
        const unknown = Object.keys(indonesian).filter((k) => !(k in english));
        expect(unknown).toEqual([]);
      });

      it("translates every English key except the DECLARED gap", () => {
        // ⚠️ NARROWED 2026-08-28, in one direction only, and not weakened.
        // English grows when hard-coded copy is extracted, and until four
        // translators catch up this locale is legitimately behind:
        // `translate()` falls back to English, so the product is correct
        // meanwhile. The outstanding keys are NAMED in
        // `pending-translations.ts`, and `translation-gap.test.ts` asserts the
        // real gap equals that list exactly, in both directions. What stays
        // caught here is a key neither translated NOR declared pending.
        const missing = Object.keys(english).filter(
          (k) => !(k in indonesian) && !PENDING_TRANSLATION[ns].includes(k),
        );
        expect(missing).toEqual([]);
        // EXPECTED_KEYS grows only when an actual Indonesian key is added. It is the
        // number of keys INDONESIAN actually carries, not the English total,
        // and extraction does not touch it: English grew past it, Indonesian
        // did not shrink. Kept as an absolute literal precisely so that a key
        // silently DISAPPEARING from this catalogue is still a failure, which
        // the filtered `missing` check above can no longer see on its own.
        expect(Object.keys(indonesian)).toHaveLength(EXPECTED_KEYS[ns]);
      });

      it("⛔ carries EXACTLY the {tokens} of the English string, per key", () => {
        // A SET comparison: word order around a token may change, which is the
        // point of translating, but a renamed, translated or dropped token is a
        // literal "{coutn}" on an editor's screen.
        for (const [key, value] of Object.entries(indonesian)) {
          expect(
            [...tokensOf(value)].sort(),
            `token mismatch in ${ns}.${key}`,
          ).toEqual([...tokensOf(english[key])].sort());
        }
      });

      it("has no empty value", () => {
        // An empty translation falls through to English at runtime, silently.
        for (const [key, value] of Object.entries(indonesian)) {
          expect(value.trim(), `${ns}.${key} is blank`).not.toBe("");
        }
      });
    });
  }
});

describe("⛔ the strings are actually translated, not copied", () => {
  // Full sentences, one per namespace surface, chosen because no correct
  // Indonesian rendering of any of them is identical to the English. Short
  // labels are deliberately NOT sampled: "Dashboard", "Discord" and "Marketplace"
  // are correct Indonesian AND identical to English, so they prove nothing.
  const SENTENCES: [NamespaceName, string][] = [
    ["workspace", "become.approved.cta"],
    ["workspace", "orgs.error.codeExpired"],
    ["workspace", "onboarding.checklist.incomplete"],
    ["marketplace", "board.description"],
    ["marketplace", "claim.cta"],
    ["marketplace", "issue.release.lede"],
    ["earnings", "withdraw.notInstant"],
    ["earnings", "payout.maskNote"],
    ["earnings", "tax.why"],
    ["jobs", "list.error.title"],
    ["jobs", "view.empty.body"],
    ["jobs", "alert.detail.race"],
    // The 164-key catch-up, one sampled sentence per newly translated surface.
    ["workspace", "settings.notifications.email.help"],
    ["workspace", "dashboard.queue.emptyHint"],
    ["workspace", "dashboard.handback.note"],
    ["marketplace", "deliver.uploadFailedKept"],
    ["earnings", "calendar.loss.estimate"],
    ["earnings", "calendar.overTime.emptyHint"],
    ["jobs", "list.step.notStarted"],
    ["jobs", "list.live.revising.for.paused"],
  ];

  for (const [ns, key] of SENTENCES) {
    it(`${ns}.${key} differs from the English`, () => {
      const english = (en[ns] as Namespace)[key];
      expect(english, `${ns}.${key} is missing from English`).toBeTruthy();
      expect(id[ns][key]).not.toBe(english);
    });
  }
});
