/**
 * ENGLISH — the landing PAGE's own strings (`app/page.tsx`).
 *
 * OWNED BY the page extraction of the landing i18n split. The sibling
 * fragments are `./demo.ts` (components/landing/InteractiveDemo.tsx) and
 * `./pricing.ts` (components/pricing/EarningsFlow.tsx + PlanEarningsBadge).
 * All three are spread into ONE flat `landing` namespace by `./index.ts`, so a
 * key defined twice is a TYPE error rather than a silent last-one-wins.
 *
 * ⛔ PREFIXES THIS FILE OWNS, AND ONLY THESE: `nav.`, `hero.`, `logos.`,
 * `workflow.`, `scheduling.`, `earningsSection.`, `dashboard.`, `drive.`,
 * `more.`, `pricing.`, `finalCta.`, `footer.`, `contact.`. `demo.`, `flow.`,
 * `badge.`, `plan.` and `trial.` belong to the other two fragments.
 *
 * ═══ WHAT IS DELIBERATELY *NOT* IN HERE ═══════════════════════════════════
 * Brand and product names (RippleUGC, Instagram, TikTok, YouTube, Facebook,
 * Google Drive, SideShift, Polymarket, Kalshi …), container formats (MP4, MOV,
 * WebM), the demo handle `@writingwitheason`, the mock file names
 * (`Morning_Routine.mp4`), the hashtag strings and the brand-logo `alt` text
 * are the SAME IN EVERY LANGUAGE. They stay as literals in the JSX, each
 * annotated `i18n-exempt` at its site, because a catalogue entry that can only
 * ever hold one value is a translator asking "what is the Urdu for TikTok".
 *
 * Bare digits, currency symbols, `&rarr;`, `&middot;`, `&copy;` and `&times;`
 * are punctuation, not copy, and get neither key nor annotation.
 *
 * ⛔ NO EM DASHES IN ANY VALUE. UI copy uses a colon, a comma or a full stop.
 * (Em dashes in these CODE COMMENTS are fine and are the repo's house style.)
 *
 * ═══ WHY SOME HEADLINES ARE TWO OR THREE KEYS ═════════════════════════════
 * Several headings put ONE shimmering `<span>` inside the sentence:
 *
 *   You create. We handle *the rest.*        lead + accent
 *   Track *every* dollar you earn            lead + accent + tail
 *
 * The accent is a real typographic element, not decoration, so it cannot be
 * folded into a single string: `{token}` substitution produces text, never
 * JSX. Splitting is therefore the only option that keeps the design, and
 * splitting AT THE SPAN lets a translator move the emphasised words to
 * wherever their language wants them. Where a sentence is broken only by an
 * interpolated NUMBER, it is ONE key with `{tokens}` instead: see
 * `workflow.maxNote` and `pricing.perMonth`.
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
  "nav.features": "Features",
  "nav.howItWorks": "How It Works",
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

  // ─── Logo bar ───────────────────────────────────────────────────────────
  "logos.heading": "Used by creators from these brands",

  // ─── Workflow strip ─────────────────────────────────────────────────────
  "workflow.eyebrow": "WORKFLOW",
  "workflow.headingLead": "You create. We handle",
  "workflow.headingAccent": "the rest.",
  "workflow.subhead":
    "RippleUGC automates every step of your content workflow except the creative part, so you can focus on what matters.",
  // The count animates in a component, so it cannot be a token: the number is
  // rendered beside this fragment rather than inside it.
  "workflow.ofSix": "of 6",
  "workflow.hrs": "hrs",
  "workflow.automatedShort": "automated",
  "workflow.savedShort": "saved / mo",
  "workflow.extraShort": "extra / mo",
  "workflow.maxNote":
    "Max plan: {brands} brands × {perDay}/day. Not including view bonuses.",
  "workflow.stepsAutomated": "steps automated",
  "workflow.savedPerMonth": "saved per month",
  "workflow.extraEarning": "extra earning potential/mo",
  "workflow.maxEarningsNote":
    "Max earnings: {brands} brands × {perBrandPerDay} videos/day = {perDay}/day. Automating upload & posting saves ~{minutes} min/video. Reinvested into filming, that's ~{extraVideos} more videos/mo at ${pay} each. Not including view bonuses.",
  // ⚠️ The six step LABELS are keyed here, but the two step ARRAYS in
  // app/page.tsx still hold their English `step:` literal. That literal is the
  // JOIN KEY into this map and it is also pinned, byte for byte, by
  // app/__tests__/landing-workflow-strip-coming-soon.test.ts, which counts the
  // `automated:` flags across both copies of the list. Keying the array in
  // place would have broken that guard for no gain.
  "workflow.step.inspiration": "Finding Inspiration",
  "workflow.step.filming": "Filming",
  "workflow.step.editing": "Editing",
  "workflow.step.warmup": "Warming Up Account",
  "workflow.step.posting": "Posting",
  "workflow.step.payment": "Tracking Payment",
  "workflow.postingNote": "Doesn't affect views",
  "workflow.tagAutomated": "Automated",
  "workflow.tagYou": "You",

  // ─── Solo 1: scheduling ─────────────────────────────────────────────────
  "scheduling.eyebrow": "SCHEDULING",
  "scheduling.headingLead": "Schedule once, publish",
  "scheduling.headingAccent": "everywhere",
  "scheduling.body":
    "Connect all your Instagram, TikTok, YouTube and Facebook accounts. Pick your video, write your caption, choose the time, and RippleUGC posts it automatically across every account you select. Drag and drop in the calendar to reschedule instantly. Posts publish through the platforms' official APIs, so auto-posting",
  "scheduling.bodyEmphasis": "never affects your view count or reach",
  "scheduling.bullet1": "Auto-posting never affects your view count or reach",
  "scheduling.bullet2": "Post to multiple accounts simultaneously",
  "scheduling.bullet3": "Visual calendar with month, week, and day views",
  "scheduling.bullet4": "Drag and drop to reschedule posts",
  "scheduling.bullet5": "Automatic retry on temporary failures",
  "scheduling.mock.newPost": "New Post",
  "scheduling.mock.caption": "Caption",
  "scheduling.mock.captionHint":
    "This will be posted as the caption on Instagram, TikTok, YouTube & Facebook",
  "scheduling.mock.captionPlaceholder": "Write an engaging caption...",
  "scheduling.mock.script": "Script",
  "scheduling.mock.scriptHint": "Personal notes only, not included when posting",
  "scheduling.mock.scriptPlaceholder": "Your talking points, script notes...",
  "scheduling.mock.hashtags": "# Hashtags",
  "scheduling.mock.hashtagsHint": "Appended to description at posting time",
  "scheduling.mock.video": "Video",
  "scheduling.mock.file": "File",
  "scheduling.mock.uploadCta": "Click or drag to upload",
  "scheduling.mock.uploadFormats": "MP4, MOV, WebM up to 500MB",
  "scheduling.mock.schedule": "Schedule",
  "scheduling.mock.scheduleValue": "Apr 1, 2026 at 9:00 AM",
  "scheduling.mock.accounts": "Accounts",
  "scheduling.mock.submit": "Submit for Approval",
  "scheduling.mock.schedulePost": "Schedule Post",

  // ─── Solo 2: earnings ───────────────────────────────────────────────────
  "earningsSection.eyebrow": "EARNINGS",
  "earningsSection.headingLead": "Track",
  "earningsSection.headingAccent": "every",
  "earningsSection.headingTail": "dollar you earn",
  "earningsSection.subhead":
    "See exactly how much you've made: per video, per UGC deal, per month. RippleUGC automatically calculates base pay plus view-based bonuses, so you always know what you're owed.",
  "earningsSection.mock.title": "Finances",
  "earningsSection.mock.subtitle":
    "Track your earnings across all UGC deals and videos.",
  "earningsSection.mock.exportCsv": "Export CSV",
  "earningsSection.mock.totalEarned": "Total Earned",
  "earningsSection.mock.thisMonth": "This Month",
  "earningsSection.mock.avgPerVideo": "Avg per Video",
  "earningsSection.mock.totalVideos": "Total Videos",
  "earningsSection.mock.chartTitle": "Earnings Over Time",
  "earningsSection.mock.week": "Week",
  "earningsSection.mock.month": "Month",
  "earningsSection.mock.year": "Year",
  "earningsSection.mock.basePay": "Base Pay",
  "earningsSection.mock.viewBonus": "View Bonus",
  "earningsSection.mock.monthOct": "Oct",
  "earningsSection.mock.monthNov": "Nov",
  "earningsSection.mock.monthDec": "Dec",
  "earningsSection.mock.monthJan": "Jan",
  "earningsSection.mock.monthFeb": "Feb",
  "earningsSection.mock.monthMar": "Mar",
  "earningsSection.mock.monthApr": "Apr",
  "earningsSection.bullet1": "Base pay + view bonus tracking per video",
  "earningsSection.bullet2": "Filter by UGC deal, time period, or platform",
  "earningsSection.bullet3": "Export your earnings to CSV anytime",

  // ─── Solo 3: dashboard ──────────────────────────────────────────────────
  "dashboard.eyebrow": "DASHBOARD",
  "dashboard.headingLead": "Your",
  "dashboard.headingAccent": "command center",
  "dashboard.headingTail": "at a glance",
  "dashboard.subhead":
    "See exactly how many posts are scheduled, how many went live today, and flag any failures, all from one dashboard. Real-time stats, recent activity, and actionable insights without digging through menus.",
  "dashboard.bullet1": "Scheduled, published, and failed post counts",
  "dashboard.bullet2": "Recent post activity with live status",
  "dashboard.bullet3": "Instant failure alerts so nothing slips through",
  "dashboard.mock.totalPosted": "Total Posted",
  "dashboard.mock.scheduled": "Scheduled",
  "dashboard.mock.totalViews": "Total Views",
  "dashboard.mock.earnings": "Earnings",
  "dashboard.mock.thisWeek": "This Week",
  "dashboard.mock.failed": "Failed",

  // ─── Solo 4: Google Drive auto-schedule ─────────────────────────────────
  "drive.eyebrow": "AUTO-SCHEDULE",
  "drive.headingLine1": "Drop videos in Drive,",
  "drive.headingLine2Lead": "we handle",
  "drive.headingLine2Accent": "the rest",
  "drive.subhead":
    "Connect a Google Drive folder to any UGC deal. Every time you add a new video, RippleUGC automatically detects it, uploads it, and schedules it across your accounts, with smart time spacing based on your daily posting target.",
  "drive.bullet1": "Auto-detects new videos every 2 minutes",
  "drive.bullet2": "Smart scheduling based on your daily post target",
  "drive.bullet3": "Uses filename as caption + UGC deal default hashtags",
  "drive.bullet4": "Supports personal and shared Google Drive folders",
  "drive.mock.connected": "Connected",
  // One key, not "{time}" + a bare "· Auto-scheduled" fragment: the separator
  // and the label have to be reorderable around the time.
  "drive.mock.slot": "{time} · Auto-scheduled",

  // ─── And more (carousel) ────────────────────────────────────────────────
  "more.eyebrow": "AND MORE",
  "more.headingLead": "Everything",
  "more.headingAccent": "else",
  "more.headingTail": "you need",
  "more.subhead": "Powerful tools that round out your content workflow.",

  "more.calendar.title": "Visual Content Calendar",
  "more.calendar.desc":
    "See your entire content schedule at a glance. Month, week, or day view. Drag and drop to reschedule.",
  "more.calendar.placeholder":
    "Visual content calendar with month view showing scheduled Instagram and TikTok posts",
  "more.calendar.monthLabel": "April 2026",
  "more.calendar.week": "Week",
  "more.calendar.month": "Month",

  "more.scraper.title": "Video Inspiration Scraper",
  "more.scraper.desc":
    "Scrape competitor accounts to see what's going viral. View counts, likes, engagement. Find what works.",
  "more.scraper.placeholder":
    "Video inspiration scraper showing competitor TikTok and Instagram videos with view counts and engagement",
  "more.scraper.trending": "Trending Videos",

  "more.library.title": "Cloud Video Library",
  "more.library.desc":
    "Upload once, reuse forever. All your videos stored securely, ready to schedule to any account.",
  "more.library.placeholder":
    "Cloud video library with uploaded UGC videos ready to schedule across social accounts",
  "more.library.yourVideos": "Your Videos",
  "more.library.fileCount": "{count} files",

  "more.batch.title": "Batch Upload from Google Drive",
  "more.batch.desc":
    "Paste a Drive folder link, scan all videos, and schedule in bulk with auto-spaced times.",
  "more.batch.placeholder":
    "Batch upload videos from Google Drive with auto-spaced scheduling times",
  "more.batch.mockTitle": "Batch Upload",
  "more.batch.uploadCta": "Upload & Schedule ({count})",

  "more.inspiration.title": "Inspiration Library & Research Agent",
  "more.inspiration.desc":
    "Save trending videos to your library and ask the AI research agent what's working: winning formats, hooks, and niches pulled from real creators.",
  "more.inspiration.placeholder":
    "Inspiration library of saved trending videos with an AI research agent answering what's working",
  "more.inspiration.aiBadge": "AI",
  "more.inspiration.agent": "Research agent",
  "more.inspiration.views": "{count} views",
  "more.inspiration.quote":
    "A hook in the first 2s plus a question caption is driving the most saves in your niche right now.",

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
  // ⛔ `pricing.lockedHeading` / `pricing.lockedCta` ARE NOT A REPLACEMENT
  // FOR IT. They are the gate's own copy and must never name a plan, a price
  // or the trial; see components/pricing/EarningsFlow.tsx rule 2.
  "pricing.headingLead": "What are you actually",
  "pricing.headingAccent": "making",
  "pricing.flowSubhead":
    "Four questions about your videos, your pay and your hours. No sign-up, nothing to read first.",
  "pricing.costEyebrow": "And what it costs",
  "pricing.lockedHeading": "Finish the four questions to see it.",
  "pricing.lockedCta": "Take me to the questions",
  "pricing.monthly": "Monthly",
  "pricing.yearly": "Yearly",
  "pricing.saveUpTo": "save up to {percent}%",
  "pricing.toggleAria": "Toggle yearly billing",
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
  // — "No card required. Free for {days} days. Cancel anytime." — so the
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
  "pricing.trialFinePrint": "Free for {days} days. Cancel anytime.",
  "pricing.badgeMostPopular": "MOST POPULAR",
  "pricing.badgePowerCreator": "POWER CREATOR",
  "pricing.ugcVideos": "UGC videos",
  "pricing.perMonthUnit": "/mo",
  // The `$` lives INSIDE the value, beside the token, so the bidi isolate
  // `translate()` adds keeps it on the correct side for Urdu.
  "pricing.perMonth": "${price}/mo",
  "pricing.yearlyBilling": "${total}/year billed annually · {percent}% off",
  "pricing.billedMonthly": "Billed monthly",
  "pricing.priceExplainer": "what {count} videos pay you, not a video limit",
  "pricing.choose": "Choose {plan}",

  // ─── Final CTA ──────────────────────────────────────────────────────────
  "finalCta.headingLead": "Ready to stop posting",
  "finalCta.headingAccent": "manually",
  "finalCta.subhead":
    "Join creators automating their UGC content pipeline with RippleUGC.",
  "finalCta.button": "Get started free",
  "finalCta.fineprint": "No credit card required · Cancel anytime",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "Automate your UGC content workflow.",
  "footer.product": "Product",
  "footer.features": "Features",
  "footer.pricing": "Pricing",
  "footer.howItWorks": "How It Works",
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
