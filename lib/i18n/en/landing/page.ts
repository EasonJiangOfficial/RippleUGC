/**
 * ENGLISH — the landing PAGE's own strings (`app/page.tsx`).
 *
 * OWNED BY the page extraction of the landing i18n split. The sibling
 * fragments are `./demo.ts` (components/landing/InteractiveDemo.tsx) and
 * `./pricing.ts` (components/pricing/EarningsFlow.tsx + PlanEarningsBadge).
 * All three are spread into ONE flat `landing` namespace by `./index.ts`, so a
 * key defined twice is a TYPE error rather than a silent last-one-wins.
 *
 * ⛔ PREFIXES THIS FILE OWNS, AND ONLY THESE: `nav.`, `hero.`, `statement.`, `hallOfFame.`, `wordStack.`,
 * `brandRibbon.`, `compare.`, `pricing.`, `footer.`, `contact.`. `demo.`, `flow.`, `badge.`, `plan.` and `trial.`
 * belong to the other two fragments.
 *
 * ═══ ⬅️ SEVEN PREFIXES WERE DELETED ON 2026-09-03 ═════════════════════════
 * `logos.`, `workflow.`, `scheduling.`, `earningsSection.`, `dashboard.`,
 * `drive.`, `more.` and `finalCta.` are gone from all five catalogues, along
 * with `nav.features`, `nav.howItWorks`, `footer.features` and
 * `footer.howItWorks` — 146 keys per locale.
 *
 * Owner, 2026-09-03, walking down his own landing page a screenshot at a
 * time: *"get rid of this section"* (the WORKFLOW strip, "You create. We
 * handle the rest."), *"get rid of this too"* (SCHEDULING, "Schedule once,
 * publish everywhere"), *"get rid of this"* (EARNINGS, "Track every dollar
 * you earn"), *"and this"* (DASHBOARD, "Your command center at a glance"),
 * *"and this get rid of it"* (AUTO-SCHEDULE, "Drop videos in Drive, we handle
 * the rest") — and then, for the rest: *"lowkey get rid of everything ...
 * except for the new sections im telling you to make"*.
 *
 * ⚠️ THE KEYS WENT BECAUSE THE JSX WENT, NOT THE OTHER WAY ROUND. Every one
 * of the 146 was proved unreferenced across `app/**` and `components/**`
 * before deletion. A key nothing renders is a translator's bill for a screen
 * nobody sees, which is why they are DELETED rather than parked.
 *
 * ⚠️ `hero.cta` IS THE ONE UNREFERENCED KEY THAT STAYS, and it is not an
 * oversight: `components/landing/HeroRivers.tsx` holds it deliberately so
 * putting the hero button back is a JSX change and not a translation round.
 * Read the note there before touching it.
 *
 * ═══ WHAT IS DELIBERATELY *NOT* IN HERE ═══════════════════════════════════
 * Brand and product names (RippleUGC, Instagram, TikTok, YouTube, Facebook,
 * Google Drive …) and plan tier names are the SAME IN EVERY LANGUAGE. They stay as literals in the JSX, each
 * annotated `i18n-exempt` at its site, because a catalogue entry that can only
 * ever hold one value is a translator asking "what is the Urdu for TikTok".
 *
 * Bare digits, currency symbols, `&rarr;`, `&middot;`, `&copy;` and `&times;`
 * are punctuation, not copy, and get neither key nor annotation.
 *
 * ⛔ NO EM DASHES IN ANY VALUE. UI copy uses a colon, a comma or a full stop.
 * (Em dashes in these CODE COMMENTS are fine and are the repo's house style.)
 *
 * ═══ WHY ONE HEADLINE IS STILL TWO KEYS ═══════════════════════════════════
 * The RULE stands; its old example does not. `pricing.headingLead` +
 * `pricing.headingAccent` used to put one accented `<span>` inside "What are
 * you actually *making*?" — both keys are deleted (see the tombstone below).
 * The live example of the same pattern is `hero.*` and the plan cards; the
 * reasoning is unchanged and is why the pattern exists at all:
 *
 * The accent is a real typographic element, not decoration, so it cannot be
 * folded into a single string: `{token}` substitution produces text, never
 * JSX. Splitting is therefore the only option that keeps the design, and
 * splitting AT THE SPAN lets a translator move the emphasised words to
 * wherever their language wants them. Where a sentence is broken only by an
 * interpolated NUMBER, it is ONE key with `{tokens}` instead: see
 * `pricing.perMonth`.
 *
 * (The other five split headlines went with their sections on 2026-09-03.)
 *
 * ═══ MONEY AND `{tokens}` ═════════════════════════════════════════════════
 * `translate()` wraps every substituted value in bidi isolates for RTL
 * locales, which is what keeps `$29` from rendering as `29$` in Urdu. That
 * only works if the figure ARRIVES as a token, so every price string below
 * carries its `$` INSIDE the catalogue value next to `{price}` rather than
 * being glued on in JSX.
 */
export const landingPage = {
  // ─── Nav ────────────────────────────────────────────────────────────────
  /* ═══ THE MAIN FEATURES, NOT JUST THE PRICE (2026-09-04) ═══════════════════
     Owner: *"For the nav bar why is pricing The only item on there should be
     all the different main features on there too. Like auto-posting,
     auto-warm-up, editing"*.

     ⚠️ EACH ONE POINTS AT THE PARAGRAPH THAT EXPLAINS IT, NOT AT A SECTION.
     All three live inside the word stack's pinned track, as the interludes on
     the phone screen, so the hash targets are zero-size anchors placed at a
     computed scroll offset. `WORD_STACK_NAV_ANCHORS` in
     components/landing/word-stack-motion.ts owns the ids and the maths; this
     file owns only the words.

     ⚠️ HYPHENATED, LOWER CASE AFTER THE HYPHEN, MATCHING THE OWNER'S OWN
     SPELLING. "Auto-posting", not "Auto Posting" and not "Auto-Posting". */
  "nav.autoPosting": "Auto-posting",
  "nav.autoWarmup": "Auto-warmup",
  "nav.editing": "Editing",
  "nav.pricing": "Pricing",
  // The door for the OTHER audience. Owner, 2026-09-01: *"add an editors
  // item in the nav bar on the landing page to get to the editors landing
  // page"*. It points at `/editors` (the pitch), never `/become-editor`
  // (the application), so a prospect reads before they apply.
  "nav.forEditors": "For Editors",
  "nav.signIn": "Sign In",
  "nav.getStarted": "Get Started",
  "nav.toggleMenu": "Toggle navigation menu",

  // ─── Hero ───────────────────────────────────────────────────────────────
  // Owner, 2026-09-03, on the pre-launch hero: *"get rid of this entirely it's
  // ass redo the hero section to my description"*. The status pill, the four
  // morphing accent words, the two-line headline and the schedule-videos
  // subhead went with it — their keys are gone from all five catalogues.
  //
  // `hero.heading` is ONE key on purpose. The old headline was split per visual
  // line, which forced a translator to fit an English line break; this one is a
  // sentence they can order freely. "10x" is picked out in the display face by
  // SUBSTRING at render time, so a locale that keeps the numeral keeps the
  // flourish and one that drops it simply renders flat.
  "hero.heading": "10x your UGC workflow",
  // ⚠️ VERBATIM OWNER COPY, INCLUDING THE SPELLING. "shi", "ur", "urself" and
  // the "*whip sounds*" stage direction are the brand voice, not typos, and
  // `app/__tests__/landing-hero-rivers.test.tsx` pins the string character for
  // character. Do not "fix" it.
  "hero.paragraph":
    "Tired of being a slave to UGC? Let papa help u. Ripple will warmup your accounts, post across all platforms, and even handle the editing. If ur doing all this shi urself ur cooked *whip sounds*",
  "hero.cta": "Start your free trial",

  // ─── The word stack (the second section) ────────────────────────────────
  // Owner, 2026-09-03: *"the words should be editing, warmup, posting,
  // inspo"*. Four words, in the order the work happens to a creator's video,
  // rendered at display size in alternating Ripple blue and black.
  //
  // ⚠️ THEY ARE KEYS, NOT LITERALS, AND THAT WAS A DECISION. The obvious
  // shortcut was to call them product vocabulary and mark them `i18n-exempt`
  // beside TikTok and MP4. They are not that: "editing" is an ordinary verb
  // in every language this page ships in, and four of the biggest words on
  // the marketing page rendering in English to an Urdu reader is exactly the
  // half-translated outcome `lib/i18n/__tests__/pending-translations.ts`
  // refuses to allow to happen quietly.
  //
  // ⛔ ONE WORD EACH, AND KEEP THEM SHORT. They are set at
  // `clamp(2.5rem, 6.2vw, 5.4rem)` in a half-width column; a translation that
  // runs to two words wraps and breaks the stack's rhythm. If a language has
  // no short form, the creator loanword is the right answer.
  "wordStack.heading": "The four things Ripple does while you film",
  "wordStack.editing": "editing",
  "wordStack.warmup": "warmup",
  "wordStack.posting": "posting",
  "wordStack.inspo": "inspo",
  // ═══ THE STATEMENT — the white section between the hero and the word stack
  // (owner, 2026-09-03: *"large text on screen ... 'you handle the filming,
  // we handle the' and then..."*, then *"the text should say we handle the dot
  // dot dot not rest"* — so the last line ends on an ellipsis). Split
  // into pieces so a translator can re-order them around the accent word,
  // which is set in the script face and painted Klein blue.
  "statement.heading": "You handle the filming, we handle the…",
  "statement.l1": "you handle the",
  "statement.accent": "filming",
  "statement.l2": ", we",
  "statement.l3": "handle the…",

  // ─── The Hall of Fame ───────────────────────────────────────────────────
  // Owner, 2026-09-03: *"After the feature section I want a section that's
  // completely white and on the right there is a heading that says, 'Made
  // for UGC creators by a UGC creator,' with a paragraph. Just put whatever
  // lorem ipsum in the paragraph right now. I'll fill it in later."* The
  // heading is split around its accent word (script face, Klein blue), like
  // the statement's. `hallOfFame.body` is the owner's own two paragraphs (2026-09-04) —
  // a placeholder in every locale until he writes the paragraph.
  "hallOfFame.h1": "Built for UGC creators",
  "hallOfFame.h2": "by a UGC",
  "hallOfFame.accent": "creator",
  "hallOfFame.body":
    "Yo I'm Eason. I've been a UGC creator for 4 months now and I had to struggle a lot at the beginning to get videos up consistently and make good videos. I know what it's like struggling with workflow and dealing with all these problems. On the left if you see your image, it's just an honorary thing. I wanted to honor UGC creators that are willing to put themselves out there and make these rage-bait unhinged videos lol.\n\nI've spent probably thousands of hours at this point refining this tool to make it as easy and intuitive to use for UGC creators to optimize every part of their workflow. I've thought about so many things going into this product and I want it to be the best creator workflow product out there. If you literally have any feedback that'd be much appreciated. This product is for you. It's a dedication of my passion towards just helping UGC creators. Please check it out.",
  "hallOfFame.fieldLabel": "Portraits of UGC creators, drawn in particles",
  "hallOfFame.fieldTag": "UGC Hall of Fame",

  // ─── The word stack's phone screens ─────────────────────────────────────
  // ⚠️ THESE ARE THE ONLY WORDS IN THE FOUR SCENES, and they are here rather
  // than as literals because `__tests__/design/editor-surface-is-translated.test.ts`
  // covers `components/landing` and this page renders in five languages. The
  // scenes were built entirely out of shapes for exactly that reason; the
  // owner then asked for real copy on two of them — *"I dont like the pill
  // stuff, actually have usernames for each platform card and button should
  // say post"* and *"should say saved posts at the top or something"* — so the
  // grey placeholder bars became text, and text belongs in a catalogue.
  //
  // ⛔ WHAT STAYED A LITERAL, AND WHY: the creator handle and the platform
  // FORMAT names (Reels, Shorts, Feed) are proper nouns, annotated
  // `i18n-exempt` at their sites. Nobody needs the Urdu for "Reels".
  "wordStack.scene.newPost": "New post",
  "wordStack.scene.post": "Post",
  "wordStack.scene.posted": "Posted",
  // The caption on the fake composer. Short on purpose: it sits under a video
  // in a phone about a third of the viewport wide, and a second line would
  // push the account rows off the screen at 375.
  "wordStack.scene.caption": "3 days in Tulum, filmed on my phone",
  "wordStack.scene.saved": "Saved",
  // ═══ THE INTERLUDES — the owner's three paragraphs, VERBATIM ══════════════
  // Owner, 2026-09-04: *"in between each of the steps in the footage, have a
  // dark overlay appear… with the paragraph in white text over it"*. These
  // are his words in his voice — every word, spelling and punctuation kept
  // as written (`components/landing/__tests__/interlude-screen.test.ts`
  // pins them). Heading, then body; one pair per step. The paragraphs are
  // painted into the PHONE'S screen texture, not a viewport overlay — owner,
  // 2026-09-04: *"this should be on the phone not a separate overlay, these
  // feature paragraphs should be on the phone"*.
  //
  // ⬅️ The last sentence of `warmupPosting` is the owner's own addendum,
  // 2026-09-04: *"mention how it's safer and performs better than posting
  // from api because it's done on physical phones"*. Translated in all four
  // other catalogues; no new key, so the id floor is unchanged.
  "wordStack.interlude.ideation.heading": "Ripple Ideation",
  "wordStack.interlude.ideation.body": "Wanna stop doomscrolling to find ideas? Ripple has a library of viral ugc formats, videos, and creators that refreshes everyday with auto generated scripts, making it easy to find viral videos in your ugc deal, niche, or test different formats.",
  "wordStack.interlude.editing.heading": "Ripple Auto Editing",
  "wordStack.interlude.editing.body": "I know you’re lying on your bed editing videos and then it ends up taking you hours. That was literally me 4 months ago. You know you’re wasting hella time but you keep doing it. Say goodbye to that shi. Ripple has a network of editors that specialize in UGC. Just send them your clips, other resources, and a reference video and they’ll get it to you within 24 hours.",
  "wordStack.interlude.warmupPosting.heading": "Ripple Auto Warmup + Posting",
  "wordStack.interlude.warmupPosting.body": "Can I kick you in the balls? Oh.. no? Well why are you letting UGC do that to you then. I know you’re spending hella time warming up and posting everyday. TikTok, instagram, YouTube, and now Facebook toooo? Why tf do I have to post brainrot to these boomers?? Anyways, Ripple is the first and only software that handles auto warmup and posting from phone farms for UGC with no effect on views unlike other platforms that use API. It's safer and performs better than posting from an API because it all happens on physical phones.",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  // The one string on the ribbon that is COPY. The thirty brand names on the
  // band are proper nouns and stay literals at their own sites — see the
  // exemption note at the top of this file.
  //
  // ⚠️ IT IS RENDERED TWICE, and both must read the same: once inside the SVG
  // as an `<text>` on the curve, and once in the `sr-only` list that gives a
  // screen reader the band's content without thirty repeating logos.
  "brandRibbon.label": "used by creators at:",


  // ─── Pricing ────────────────────────────────────────────────────────────
  // ⬅️ `pricing.trialPill` IS GONE (2026-09-02). Owner, pointing at the
  // "TRY MAX FREE, POSTED FOR YOU" pill above the typeform heading: *"remove
  // this"*. The whole element went with it, not just the words. It had been
  // edited once already — it read "Five videos posted for you, free" until
  // 2026-09-01, when it became the last place on the page promising a video
  // COUNT that lib/trial-gate.ts does not enforce.
  //
  // ⚠️ CONSEQUENCE, RECORDED RATHER THAN PATCHED: with the START HERE card
  // deleted and the plan cards now gated behind the flow, NOTHING mentions
  // the free trial above the reveal. The only trial copy left is on the Max
  // card's button, which the visitor reaches after finishing the questions.
  //
  // ⬅️ THE GATE'S OWN COPY IS ALSO GONE NOW. `pricing.lockedHeading` (later
  // split into `…Lead` + `…Accent`) and `pricing.lockedCta` were the band that
  // stood where the plan cards go until the flow was finished. There is no
  // such band any more — see the tombstone below.
  /* ═══ TOMBSTONE: SIX KEYS DELETED 2026-09-03, WHEN THE PRICING SECTION AND
     THE QUIZ BECAME ONE ══════════════════════════════════════════════════

     Owner: *"I told you the pricing section and quiz section should be
     combined, where is there a separate section for pricing?"*, and on what
     decides its face: *"depending on if the person has filled out the form
     they either see the form or they see the results and pricing cards"*.
     Then, pointing at the intro heading and its sub-line: *"remove this"*.

     What went, and why each had no home left:

       "pricing.headingLead"        "What are you actually"
       "pricing.headingAccent"      "making"
         The intro heading above the stage. It announced a form that is
         directly beneath it and announces itself.

       "pricing.flowSubhead"
         "Four questions about your videos, your pay and your hours. No
         sign-up, nothing to read first." — a sentence describing the four
         questions to somebody about to be asked them.

       "pricing.lockedHeadingLead"  "Finish the four questions to"
       "pricing.lockedHeadingAccent" "see it."
       "pricing.lockedCta"          "Take me to the questions"
         The gate band that stood where the cards go. With one section, the
         unfinished form IS the "not yet" state, so a second block whose only
         content was a button pointing back up at the first one had nothing
         left to say.

     ⚠️ THE GATE'S GUARANTEE DID NOT GO WITH ITS COPY. The plan cards are
     still a conditional render behind `flowAnswers`, and there is now no
     second block to scroll to at all — see app/LandingClient.tsx.

     Deleted from all five catalogues in the same commit; nothing parked as
     pending. `pricing.costEyebrow` below SURVIVES — it labels the cards in
     the finished state and is still rendered. */
  "pricing.costEyebrow": "And what it costs",
  // ⚠️ TWO KEYS, ONE SENTENCE (B2). The serif accent goes on the PAYOFF —
  // "see it." — and the sans lead is what makes it read as an accent. Split
  // per language rather than at the same word index: Hindi and Urdu put the
  // verb last, so the natural accent there is the closing clause, not a
  // translated "see it" bolted onto a foreign word order.
  // ⬅️ DELETED 2026-09-01 with the START HERE card they belonged to (owner:
  // *"get rid of this card and change button on max to 7 day free trial of
  // max"*): `pricing.startHere`, `pricing.trialHeading`, `pricing.trialBody`,
  // `pricing.trialStep1`–`4` and `pricing.trialCta`. See the tombstone in
  // app/page.tsx for what the card said and where each fact went.
  //
  // ⚠️ THE CTA NAMES DAYS, NEVER A VIDEO COUNT. `TRIAL_FREE_POSTS` is
  // documented in lib/trial-gate.ts as a description of what the trial's
  // credit grant buys and explicitly NOT a bound — nothing refuses a post
  // because five have gone out. The seven-day clock is the only thing that
  // ends a trial, so it is the only thing this button may promise.
  // `{days}` is `TRIAL_TOTAL_DAYS`, derived from `TRIAL_DURATION_MS`.
  // ⬅️ TRIMMED TWICE ON 2026-09-02. It read "Start your {days} day free trial
  // of Max"; the owner cut it to "…free trial" (*"cut it at trial its too
  // wordy"*), saw that rendered, and cut it again: *"maybe just do start your
  // free trial"*.
  //
  // ⚠️ NO TOKEN LEFT, AND THAT IS DELIBERATE, NOT A LOST NUMBER. The caption
  // directly under the button is `pricing.trialNoCard` + `pricing.trialFinePrint`
  // — "No card required. {days} days free. 5 videos with editing, account warm-up and posting included." — so the
  // button was printing the duration immediately above a line that prints it.
  // The 7 is stated ONCE now, in the place that also carries "no card".
  //
  // ⛔ SO THAT CAPTION IS NOW THE ONLY PLACE THE DURATION EXISTS ON THIS PAGE.
  // Deleting it would leave a button promising a free trial of nothing stated.
  // The call site still passes TRIAL_VARS; the bag is shared with the caption
  // and a future re-add must never hand-type the digit.
  "pricing.trialCtaMax": "Start your free trial",
  // ⚠️ CONVERSION-CRITICAL AND A PROMISE, not a flourish: the register route
  // takes no payment method. It was step 1 of the deleted card ("Sign up, no
  // card.") and it now sits under the Max button.
  "pricing.trialNoCard": "No card required.",
  "pricing.trialFinePrint": "{days} days free. 5 videos with editing, account warm-up and posting included.",
  "pricing.badgeMostPopular": "MOST POPULAR",
  "pricing.badgePowerCreator": "POWER CREATOR",
  /* ═══ TOMBSTONE: EIGHT KEYS DELETED 2026-09-04, WHEN THE CARDS GOT SIMPLE ═══
     Owner: *"Honestly instead of framing it as charging per UGC video, just
     use the actual price because if they filled out the form they can see
     the potential earnings they have. They can easily just compare the
     potential earnings to the cost of the subscription."*

       "pricing.ugcVideos"       "UGC videos"        the "6 UGC videos /mo"
       "pricing.priceExplainer"  "what {count} videos pay you, not a video limit"
         The headline priced the plan in video units. The big number is the
         dollar price now, so both went.
       "pricing.perMonth"        "${price}/mo"       folded into the big number
       "pricing.billedMonthly"   "Billed monthly"    the toggle's off-state line
       "pricing.monthly" / "pricing.yearly" / "pricing.saveUpTo" /
       "pricing.toggleAria"
         The monthly/yearly toggle. Every card now prints BOTH prices — the
         monthly as the big number and the yearly as the line under it — so
         a control that swapped one for the other had nothing left to do.

     Deleted from all five catalogues in the same commit. `pricing.perMonthUnit`
     ("/mo") and `pricing.yearlyBilling` survive and are the two the card uses. */
  // ⛳ Buffer / Repurpose vs Ripple (2026-09-18). Checks, not a paragraph.
  // Brand names stay literals at the table. Prices arrive as {price}.
  "compare.heading": "VAs and schedulers vs Ripple",
  "compare.row.post": "One video",
  "compare.row.edit": "Edit",
  "compare.row.warmup": "Warmup",
  "compare.row.vpn": "VPN drop",
  "compare.va.post": "By hand",
  "compare.va.edit": "Extra cost",
  "compare.va.warmup": "By hand",
  "compare.va.vpn": "VPN risk",
  "compare.buffer.post": "Schedule",
  "compare.repurpose.post": "Copy over",
  "compare.ripple.post": "One post",
  "compare.no": "No",
  "compare.yes": "Yes",
  "compare.buffer.vpn": "API risk",
  "compare.repurpose.vpn": "API risk",
  "compare.ripple.vpn": "Safe",

  "pricing.perMonthUnit": "/mo",
  // The `$` lives INSIDE the value, beside the token, so the bidi isolate
  // `translate()` adds keeps it on the correct side for Urdu.
  "pricing.yearlyBilling": "or ${monthly}/mo billed yearly, ${total} a year, {percent}% off",
  "pricing.choose": "Choose {plan}",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "Automate your UGC content workflow.",
  "footer.product": "Product",
  "footer.pricing": "Pricing",
  "footer.company": "Company",
  "footer.contact": "Contact",
  "footer.legal": "Legal",
  "footer.privacy": "Privacy Policy",
  "footer.terms": "Terms of Service",
  "footer.copyright": "© {year} RippleUGC. All rights reserved.",

  // ─── Contact sales modal ────────────────────────────────────────────────
  "contact.title": "Talk to Sales",
  "contact.sent": "Message sent!",
  "contact.sentBody": "We'll get back to you shortly.",
  "contact.close": "Close",
  "contact.name": "Name",
  "contact.namePlaceholder": "Your name",
  "contact.email": "Email",
  "contact.emailPlaceholder": "you@company.com",
  "contact.company": "Company",
  "contact.companyPlaceholder": "Your company name",
  "contact.message": "Message",
  "contact.messagePlaceholder": "Tell us about your needs...",
  "contact.error": "Something went wrong. Please try again.",
  "contact.sending": "Sending...",
  "contact.send": "Send Message",
} as const;
