/**
 * HINDI — the `landing` namespace. A translation of `lib/i18n/en/landing`
 * (which is itself spread from `page.ts`, `demo.ts` and `pricing.ts`); the
 * English side stays the source of truth for which keys exist.
 *
 * ═══ REGISTER ═════════════════════════════════════════════════════════════
 * Plain, warm marketing Hindi, the way a UGC creator or a video editor
 * actually speaks: everyday Hindustani with the English loanwords the work
 * itself is done in (वीडियो, कंटेंट, शेड्यूल, कैप्शन, अकाउंट, डैशबोर्ड,
 * प्लेटफ़ॉर्म, अपलोड, पोस्ट, ब्रांड, क्रेडिट). Deliberately NOT Sanskritised
 * prose: "चलचित्र" for a video and "अनुसूची" for a schedule would read as a
 * government form, and this page is selling a product.
 *
 * ⛔ LEFT IN LATIN SCRIPT ON PURPOSE, because these are names, not words:
 *   · Brands and products: RippleUGC, Ripple, Instagram, TikTok, YouTube,
 *     Facebook, Google Drive, Benson, Discord, PayPal.
 *   · Plan tiers: Lite, Pro, Max.
 *   · Container formats and units: MP4, MOV, WebM, 500MB, CSV, API, AI, GRWM.
 *   · The domain rippleugc.com and the hashtag strings (#skincare).
 *   · Month, weekday and range abbreviations that sit inside a mock UI chart
 *     axis or date chip (Oct, Jan, Mon, Tue, 7d, 30d, Apr 5, 9:00 AM). They
 *     are chrome of a screenshot, and a half-translated date chip reads worse
 *     than an untranslated one. The MONTH LABELS the reader actually reads as
 *     prose ("April 2026") ARE translated.
 *
 * ⚠️ NO EM DASHES in any value, matching the English file: a colon, a comma
 * or a full stop instead.
 *
 * ⛔ Every `{token}` is spelled exactly as English spells it. `interpolate()`
 * leaves an unmatched token VISIBLE, so a typo ships to a real reader as
 * literal braces. Word order AROUND a token is what translation may change.
 *
 * ⚠️ The `$` next to a money token stays glued to that token exactly as
 * English has it: the bidi isolate `translate()` adds is what keeps it on the
 * right side.
 *
 * ⚠️ The `…headingLead` / `…headingAccent` / `…headingTail` triplets render
 * ADJACENT in source order around a styled span. Each is translated so the
 * parts read as one natural Hindi sentence in that same order, with the
 * accent kept a real phrase and never a stray particle.
 */
import type { Namespace } from "../catalogue";

export const landing = {
  // ─── Nav ────────────────────────────────────────────────────────────────
  "nav.autoPosting": "ऑटो पोस्टिंग",
  "nav.autoWarmup": "ऑटो वॉर्मअप",
  "nav.editing": "एडिटिंग",
  "nav.pricing": "कीमत",
  "nav.forEditors": "एडिटर्स के लिए",
  "nav.signIn": "साइन इन",
  "nav.getStarted": "शुरू करें",
  "nav.toggleMenu": "नेविगेशन मेन्यू खोलें या बंद करें",

  // ─── Hero ──────────────────────────────────────────────────────────────────
  "hero.heading": "अपना UGC वर्कफ़्लो 10x करें",
  "hero.paragraph":
    "UGC का गुलाम बनकर थक गए? पापा को करने दीजिए. Ripple आपके अकाउंट वॉर्मअप करेगा, हर प्लेटफ़ॉर्म पर पोस्ट करेगा, और एडिटिंग भी संभाल लेगा. अगर आप ये सब खुद कर रहे हैं तो आप गए काम से *whip sounds*",
  "hero.cta": "अपना फ़्री ट्रायल शुरू करें",

  // ─── The word stack (the second section) ────────────────────────────────
  "wordStack.heading": "आप शूट करते हैं, Ripple ये चार काम करता है",
  "wordStack.editing": "एडिटिंग",
  "wordStack.warmup": "वॉर्मअप",
  "wordStack.posting": "पोस्टिंग",
  "wordStack.inspo": "इंस्पो",
  "statement.heading": "फ़िल्मिंग आप संभालो, बाकी हम…",
  "statement.l1": "आप संभालो",
  "statement.accent": "फ़िल्मिंग",
  "statement.l2": ", बाकी सब",
  "statement.l3": "हम…",

  // ─── The Hall of Fame (body is the owner's lorem-ipsum placeholder) ─────
  "hallOfFame.h1": "UGC क्रिएटर्स के लिए बनाया गया",
  "hallOfFame.h2": "एक UGC",
  "hallOfFame.accent": "क्रिएटर ने",
  "hallOfFame.body":
    "यो, मैं Eason हूँ। मैं 4 महीने से UGC क्रिएटर हूँ और शुरुआत में लगातार वीडियो डालने और अच्छे वीडियो बनाने के लिए मुझे बहुत संघर्ष करना पड़ा। मैं जानता हूँ वर्कफ़्लो से जूझना और इन सब समस्याओं से निपटना कैसा लगता है। अगर बाईं ओर आपको अपनी तस्वीर दिखे, तो वह बस सम्मान की बात है। मैं उन UGC क्रिएटर्स का सम्मान करना चाहता था जो खुद को सामने रखने और ये रेज-बेट, बेलगाम वीडियो बनाने की हिम्मत रखते हैं lol.\n\nअब तक मैंने शायद हज़ारों घंटे इस टूल को निखारने में लगाए हैं, ताकि UGC क्रिएटर्स के लिए अपने वर्कफ़्लो के हर हिस्से को बेहतर बनाना जितना आसान और सहज हो सके, हो। इस प्रोडक्ट में मैंने बहुत सी बातों पर सोचा है और मैं चाहता हूँ कि यह सबसे बेहतरीन क्रिएटर वर्कफ़्लो प्रोडक्ट बने। अगर आपका कोई भी फ़ीडबैक हो, तो वह बहुत मायने रखेगा। यह प्रोडक्ट आपके लिए है। यह UGC क्रिएटर्स की मदद करने के मेरे जुनून का समर्पण है। कृपया इसे देखें।",
  "hallOfFame.fieldLabel": "पार्टिकल्स में बने UGC क्रिएटर्स के पोर्ट्रेट",
  "hallOfFame.fieldTag": "UGC Hall of Fame",

  // ─── The word stack's phone screens ─────────────────────────────────────
  "wordStack.scene.newPost": "नई पोस्ट",
  "wordStack.scene.post": "पोस्ट करें",
  "wordStack.scene.posted": "पोस्ट हो गया",
  "wordStack.scene.caption": "Tulum में 3 दिन, सब फ़ोन से शूट किया",
  "wordStack.scene.saved": "सेव किए गए",
  // ─── The interludes: the owner's three paragraphs (see en/landing/page.ts) ──
  "wordStack.interlude.ideation.heading": "Ripple आइडिएशन",
  "wordStack.interlude.ideation.body": "आइडिया ढूंढने के लिए doomscrolling बंद करना चाहते हो? Ripple के पास वायरल UGC फ़ॉर्मैट्स, वीडियो और क्रिएटर्स की लाइब्रेरी है जो हर दिन रिफ्रेश होती है, साथ में ऑटो-जनरेटेड स्क्रिप्ट्स, जिससे अपनी UGC डील या niche में वायरल वीडियो ढूंढना, या अलग-अलग फ़ॉर्मैट आज़माना आसान हो जाता है।",
  "wordStack.interlude.editing.heading": "Ripple ऑटो एडिटिंग",
  "wordStack.interlude.editing.body": "मुझे पता है तुम बिस्तर पर लेटे-लेटे वीडियो एडिट कर रहे हो और फिर उसमें घंटों लग जाते हैं। 4 महीने पहले सच में मैं भी यही करता था। तुम्हें पता है कि बहुत सारा टाइम बर्बाद हो रहा है, फिर भी करते रहते हो। अब उस बकवास को अलविदा कहो। Ripple के पास UGC में माहिर एडिटर्स का नेटवर्क है। बस उन्हें अपनी क्लिप्स, बाकी मटीरियल और एक रेफ़रेंस वीडियो भेजो, और 24 घंटे के अंदर वे तुम्हें तैयार वीडियो दे देंगे।",
  "wordStack.interlude.warmupPosting.heading": "Ripple ऑटो वॉर्मअप + पोस्टिंग",
  "wordStack.interlude.warmupPosting.body": "क्या मैं तुम्हें एक लात मार दूं? ओह.. नहीं? तो फिर UGC को अपने साथ ऐसा क्यों करने दे रहे हो। मुझे पता है तुम हर दिन वॉर्मअप और पोस्टिंग में बहुत टाइम लगा रहे हो। TikTok, Instagram, YouTube, और अब Facebook भीईई? इन boomers के लिए मुझे brainrot क्यों पोस्ट करना पड़े?? खैर, Ripple पहला और इकलौता सॉफ़्टवेयर है जो UGC के लिए फ़ोन फ़ार्म्स से ऑटो वॉर्मअप और पोस्टिंग संभालता है, और API इस्तेमाल करने वाले बाकी प्लेटफ़ॉर्म्स के उलट व्यूज़ पर कोई असर नहीं पड़ता। यह API से पोस्ट करने के मुकाबले ज़्यादा सुरक्षित है और बेहतर परफ़ॉर्म करता है, क्योंकि सब कुछ असली फ़ोनों पर होता है।",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  "brandRibbon.label": "इन ब्रांड्स के क्रिएटर्स इस्तेमाल करते हैं:",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.costEyebrow": "और इसकी कीमत क्या है",
  "pricing.trialCtaMax": "अपना फ़्री ट्रायल शुरू करें",
  "pricing.trialNoCard": "कार्ड की ज़रूरत नहीं.",
  "pricing.trialFinePrint":
    "{days} दिन मुफ़्त। 5 वीडियो की एडिटिंग, अकाउंट वार्म-अप और पोस्टिंग शामिल हैं।",
  "pricing.badgeMostPopular": "सबसे लोकप्रिय",
  "pricing.badgePowerCreator": "पावर क्रिएटर",
  "pricing.perMonthUnit": "/माह",
  "pricing.yearlyBilling": "या सालाना बिल पर ${monthly}/माह, साल के ${total}, {percent}% छूट",
  "pricing.choose": "{plan} चुनें",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "अपना UGC कंटेंट वर्कफ़्लो ऑटोमेट करें.",
  "footer.product": "प्रोडक्ट",
  "footer.pricing": "कीमत",
  "footer.company": "कंपनी",
  "footer.contact": "संपर्क",
  "footer.legal": "कानूनी",
  "footer.privacy": "प्राइवेसी पॉलिसी",
  "footer.terms": "सेवा की शर्तें",
  "footer.copyright": "© {year} RippleUGC. सर्वाधिकार सुरक्षित.",

  // ─── Contact sales modal ────────────────────────────────────────────────
  "contact.title": "सेल्स से बात करें",
  "contact.sent": "मैसेज भेज दिया!",
  "contact.sentBody": "हम जल्द ही आपसे संपर्क करेंगे.",
  "contact.close": "बंद करें",
  "contact.name": "नाम",
  "contact.namePlaceholder": "आपका नाम",
  "contact.email": "ईमेल",
  "contact.emailPlaceholder": "you@company.com",
  "contact.company": "कंपनी",
  "contact.companyPlaceholder": "आपकी कंपनी का नाम",
  "contact.message": "मैसेज",
  "contact.messagePlaceholder": "अपनी ज़रूरत के बारे में बताएँ...",
  "contact.error": "कुछ गड़बड़ हो गई. दोबारा कोशिश करें.",
  "contact.sending": "भेजा जा रहा है...",
  "contact.send": "मैसेज भेजें",

  // ═══ THE INTERACTIVE DEMO ════════════════════════════════════════════════
  // ── Chrome and shared vocabulary ────────────────────────────────────────
  "demo.chrome.logoAlt": "RippleUGC लोगो",
  "demo.money": "${amount}",
  "demo.range.7d": "7d",
  "demo.range.30d": "30d",
  "demo.range.90d": "90d",
  "demo.filter.all": "सभी",
  "demo.scheduledCount": "{count} शेड्यूल",
  "demo.status.published": "पब्लिश",
  "demo.status.scheduled": "शेड्यूल",
  "demo.status.failed": "फ़ेल",
  "demo.status.scheduledBadge": "शेड्यूल",

  // ── Sidebar tabs ────────────────────────────────────────────────────────
  "demo.tab.dashboard": "डैशबोर्ड",
  "demo.tab.deals": "UGC डील",
  "demo.tab.planner": "ऑटो पोस्टर",
  "demo.tab.calendar": "कैलेंडर",
  "demo.tab.inspiration": "इंस्पिरेशन",
  "demo.tab.editing": "एडिटिंग",
  "demo.tab.analytics": "एनालिटिक्स",
  "demo.tab.finances": "फ़ाइनेंस",

  // ── Weekday abbreviations ───────────────────────────────────────────────
  "demo.day.mon": "सोम",
  "demo.day.tue": "मंगल",
  "demo.day.wed": "बुध",
  "demo.day.thu": "गुरु",
  "demo.day.fri": "शुक्र",
  "demo.day.sat": "शनि",
  "demo.day.sun": "रवि",

  // ── Simulated UGC-deal names ────────────────────────────────────────────
  "demo.dealName.summerSkincare": "समर स्किनकेयर",
  "demo.dealName.morningRoutine": "मॉर्निंग रूटीन",
  "demo.dealName.productReviews": "प्रोडक्ट रिव्यू",
  "demo.dealName.dateNightLooks": "डेट नाइट लुक्स",
  "demo.dealName.dateNight": "डेट नाइट",

  // ── Simulated post titles ───────────────────────────────────────────────
  "demo.post.morningRoutineGrwm": "मॉर्निंग रूटीन GRWM #skincare",
  "demo.post.newSerumReview": "नए सीरम का रिव्यू ✨",
  "demo.post.dateNightHaul": "डेट नाइट आउटफिट हॉल",
  "demo.post.productComparison": "प्रोडक्ट कंपैरिज़न वीडियो",

  // ── Dashboard ───────────────────────────────────────────────────────────
  "demo.dashboard.greeting": "सुप्रभात, {name}",
  "demo.dashboard.subtitle": "यह रहा आपके कंटेंट का परफ़ॉर्मेंस ओवरव्यू.",
  "demo.dashboard.action.createPost": "पोस्ट बनाएँ",
  "demo.dashboard.action.createPost.sub": "नया कंटेंट शेड्यूल करें",
  "demo.dashboard.action.deals": "UGC डील",
  "demo.dashboard.action.deals.sub": "UGC डील संभालें",
  "demo.dashboard.action.accounts": "अकाउंट",
  "demo.dashboard.action.accounts.sub": "सोशल अकाउंट जोड़ें",
  "demo.dashboard.stat.posted": "पोस्ट हुए",
  "demo.dashboard.stat.scheduled": "शेड्यूल",
  "demo.dashboard.stat.thisWeek": "इस हफ़्ते",
  "demo.dashboard.stat.videos": "वीडियो",
  "demo.dashboard.stat.earnings": "कमाई",
  "demo.dashboard.stat.failed": "फ़ेल",
  "demo.dashboard.viewsByDeal": "UGC डील के हिसाब से व्यू",
  "demo.dashboard.engagement": "एंगेजमेंट",
  "demo.dashboard.engagement.views": "व्यू",
  "demo.dashboard.engagement.likes": "लाइक",
  "demo.dashboard.engagement.comments": "कमेंट",
  "demo.dashboard.engagement.earnings": "कमाई",
  "demo.dashboard.viewsByPlatform": "प्लेटफ़ॉर्म के हिसाब से व्यू",
  "demo.dashboard.recentActivity": "हाल की गतिविधि",
  "demo.dashboard.time.hoursAgo": "{count} घंटे पहले",
  "demo.dashboard.time.tomorrowAt": "कल {time}",

  // ── UGC Deals ───────────────────────────────────────────────────────────
  "demo.deals.subtitle": "अपनी पोस्ट ट्रैक करें और UGC डील संभालें.",
  "demo.deals.new": "नई UGC डील",
  "demo.deals.used": "{used}/{limit} UGC डील इस्तेमाल हुईं",
  "demo.deals.stat.totalVideos": "कुल वीडियो",
  "demo.deals.stat.published": "पब्लिश",
  "demo.deals.postActivity": "पोस्ट गतिविधि",
  "demo.deals.yours": "आपकी UGC डील",

  // ── Inspiration ─────────────────────────────────────────────────────────
  "demo.inspiration.subtitle":
    "ट्रेंडिंग क्रिएटर, फ़ॉर्मैट, और आपकी निश के लिए एक AI रिसर्च एजेंट.",
  "demo.inspiration.agent": "रिसर्च एजेंट",
  "demo.inspiration.agentQuery": '"इस हफ़्ते स्किनकेयर में क्या ट्रेंड कर रहा है?"',
  "demo.inspiration.trendingFormats": "ट्रेंडिंग फ़ॉर्मैट",
  "demo.inspiration.format.grwm": "GRWM",
  "demo.inspiration.format.unboxing": "अनबॉक्सिंग",
  "demo.inspiration.format.dayInMyLife": "मेरे दिन की झलक",
  "demo.inspiration.format.productReview": "प्रोडक्ट रिव्यू",
  "demo.inspiration.popular": "आपकी निश में लोकप्रिय",
  "demo.inspiration.niche.skincare": "स्किनकेयर",
  "demo.inspiration.niche.beauty": "ब्यूटी",
  "demo.inspiration.niche.fashion": "फ़ैशन",

  // ── Auto Poster ─────────────────────────────────────────────────────────
  "demo.planner.subtitle":
    "अपना कंटेंट कैलेंडर बनाएँ और हर प्लेटफ़ॉर्म पर वीडियो शेड्यूल करें.",
  "demo.planner.videosToday": "आज के वीडियो",
  "demo.planner.performance": "परफ़ॉर्मेंस",
  "demo.planner.publishedThisWeek": "इस हफ़्ते {count} पब्लिश हुए",
  "demo.planner.dealColumn": "UGC डील",
  "demo.planner.done": "हो गए",
  "demo.planner.sched": "शेड्यूल",

  // ── Calendar ────────────────────────────────────────────────────────────
  "demo.calendar.subtitle": "अपना पोस्टिंग शेड्यूल देखें और संभालें.",
  "demo.calendar.view.month": "महीना",
  "demo.calendar.view.week": "हफ़्ता",
  "demo.calendar.view.day": "दिन",
  "demo.calendar.monthLabel": "अप्रैल 2026",
  "demo.calendar.upcoming": "आने वाली पोस्ट",
  "demo.calendar.upcoming.one.date": "5 अप्रैल, सुबह 9:00",
  "demo.calendar.upcoming.one.desc": "मॉर्निंग रूटीन GRWM",
  "demo.calendar.upcoming.two.date": "5 अप्रैल, दोपहर 12:00",
  "demo.calendar.upcoming.two.desc": "सीरम रिव्यू रील",
  "demo.calendar.upcoming.three.date": "7 अप्रैल, सुबह 10:00",

  // ── Editing ─────────────────────────────────────────────────────────────
  "demo.editing.subtitle": "कच्ची फ़ुटेज भेजें, एडिट की हुई पोस्ट वापस पाएँ.",
  "demo.editing.newRequest": "नई रिक्वेस्ट",
  "demo.editing.stat.credits": "क्रेडिट",
  "demo.editing.stat.openRequests": "खुली रिक्वेस्ट",
  "demo.editing.stat.delivered": "डिलीवर हुईं",
  "demo.editing.yourRequests": "आपकी रिक्वेस्ट",
  "demo.editing.request.one": "समर स्किनकेयर: GRWM कट",
  "demo.editing.request.two": "मॉर्निंग रूटीन: हुक के अलग वर्शन",
  "demo.editing.request.three": "डेट नाइट: कैप्शन पास",
  "demo.editing.status.delivered": "डिलीवर हुई",
  "demo.editing.status.inProgress": "चल रही है",
  "demo.editing.status.awaitingCredits": "क्रेडिट का इंतज़ार",

  // ── Finances ────────────────────────────────────────────────────────────
  "demo.finances.subtitle": "अपनी सारी UGC डील की कमाई ट्रैक करें.",
  "demo.finances.refreshViews": "व्यू रिफ़्रेश करें",
  "demo.finances.exportCsv": "CSV एक्सपोर्ट करें",
  "demo.finances.stat.totalEarned": "कुल कमाई",
  "demo.finances.stat.thisMonth": "इस महीने",
  "demo.finances.stat.avgPerVideo": "हर वीडियो पर औसत",
  "demo.finances.earningsOverTime": "समय के साथ कमाई",
  "demo.finances.filter.allDeals": "सारी UGC डील",
  "demo.finances.filter.allTime": "पूरा समय",
  "demo.finances.filter.mostRecent": "सबसे नए",
  "demo.finances.recentEarnings": "हाल की कमाई",

  // ── The reel cards flying behind the demo ───────────────────────────────
  "demo.reel.views": "{count} व्यू",
  "demo.reel.morningRoutine": "मॉर्निंग रूटीन",
  "demo.reel.grwmDateNight": "GRWM डेट नाइट",
  "demo.reel.productReview": "प्रोडक्ट रिव्यू",
  "demo.reel.dayInMyLife": "मेरे दिन की झलक",
  "demo.reel.skincareHaul": "स्किनकेयर हॉल",
  "demo.reel.studyWithMe": "मेरे साथ पढ़ाई",
  "demo.reel.outfitInspo": "आउटफिट इंस्पो",
  "demo.reel.cookingHack": "कुकिंग हैक",
  "demo.reel.apartmentTour": "अपार्टमेंट टूर",
  "demo.reel.getReady": "तैयार हो जाइए",
  "demo.reel.workoutVlog": "वर्कआउट व्लॉग",
  "demo.reel.unboxing": "अनबॉक्सिंग",
  "demo.reel.dateNight": "डेट नाइट",
  "demo.reel.haulVideo": "हॉल वीडियो",
  "demo.reel.roomTour": "रूम टूर",
  "demo.reel.mealPrep": "मील प्रेप",

  // ═══ THE PRICING FLOW ════════════════════════════════════════════════════
  // ── EarningsFlow ────────────────────────────────────────────────────────
  "flow.step": "चरण {n} / {total}",

  "flow.question.volume": "आप एक दिन में कितने वीडियो बनाते हैं?",
  "flow.hint.volume": "उन सारे ब्रांड को मिलाकर जिनके साथ आप काम करते हैं.",
  "flow.question.pay": "एक वीडियो की आपकी बेस पे कितनी है?",
  "flow.hint.pay":
    "एक वीडियो के लिए ब्रांड आपको जो तय रकम देता है, किसी बोनस से पहले.",
  "flow.question.time": "एक वीडियो में असल में आपका कितना समय लगता है?",
  "flow.hint.time": "हर कदम पर मिनट, शुरू से आख़िर तक.",

  "flow.leg.ideate": "आइडिया सोचना",
  "flow.leg.film": "शूट करना",
  "flow.leg.edit": "एडिट करना",
  "flow.leg.post": "पोस्ट करना",

  "flow.field.videosPerDay": "हर दिन वीडियो",
  "flow.field.videosPerDay.suffix": "= महीने में {count}",
  "flow.field.basePay": "हर वीडियो की बेस पे",
  "flow.field.minutes.suffix": "मिनट",

  "flow.reveal.heading": "यह रहा आपका महीना.",
  "flow.reveal.summary":
    "{days} दिनों में {videos} वीडियो, हर एक पर {pay} बेस पे.",

  "flow.earn.label": "आज आप कमाते हैं",
  "flow.earn.footnote": "{hours} घंटे के काम के लिए: हर वीडियो {minutes} मिनट",

  "flow.capability.edit": "ऑटो एडिटिंग",
  "flow.capability.post": "ऑटो पोस्टिंग",
  "flow.capability.warmup": "ऑटो वॉर्म अप",
  "flow.capability.ideate": "आइडिया",
  "flow.capability.saved": "−{minutes} मिनट",
  "flow.capability.warmupSaved": "−{minutes} मिनट / अकाउंट",

  "flow.filming":
    "शूटिंग आपकी ही रहती है: हर वीडियो {minutes} मिनट. एक अकाउंट को हाथ से वॉर्म अप करने में करीब {warmup} मिनट लगते हैं; यह काम Ripple करता है, इसलिए वह समय आपको कभी लगाना ही नहीं पड़ता.",

  "flow.stat.hoursBack": "घंटे वापस / महीना",
  "flow.stat.moreVideos": "और वीडियो जो आप बना सकते हैं",
  "flow.stat.allIn": "एक महीना, सब मिलाकर",

  "flow.reconciliation":
    "{today} घंटे → {withRipple} घंटे. वापस मिले {saved} घंटों की कीमत आपकी आज की रफ़्तार से लगाई गई है, हर वीडियो {minutesToday} मिनट, न कि {minutesWithRipple} जो Ripple के बाद बचते हैं. उन्हें भरने के लिए कैंपेन तो चाहिए ही होंगे.",
  // ── The typeform stage ──────────────────────────────────────────────────
  "flow.stage.label": "हिसाब लगाइए कि आप कितना कमा सकते हैं",
  "flow.progress": "सवाल {n} / {total}: {question}",
  "flow.progressResult": "आपका नतीजा",
  "flow.other": "अन्य",
  "flow.otherLabel": "मिनट",

  "flow.question.ideate": "आइडिया सोचना.",
  "flow.hint.ideate": "कॉन्सेप्ट, हुक और स्क्रिप्ट तैयार करना.",
  "flow.question.film": "शूट करना.",
  "flow.hint.film": "कैमरा चालू, कैमरा बंद.",
  "flow.question.edit": "एडिट करना.",
  "flow.hint.edit": "कट, कैप्शन, साउंड, एक्सपोर्ट.",
  "flow.question.post": "पोस्ट करना.",
  "flow.hint.post": "हर प्लेटफ़ॉर्म पर अपलोड, कैप्शन और शेड्यूल करना.",

  "flow.graphic.filmStays": "आपकी ही रहती है",

  // ── The reveal ──────────────────────────────────────────────────────────
  // ── प्लान वाला चैप्टर, और उससे बनने वाला सुझाव ──────────────────────────
  "flow.question.plan": "आप Ripple से क्या करवाना चाहते हैं?",
  "flow.question.edited": "महीने में कितने वीडियो आपके लिए एडिट हों?",
  "flow.hint.edited":
    "कट्स, कैप्शन, साउंड, एक्सपोर्ट. यह काम आप नहीं करते, हमें सौंप देते हैं.",
  "flow.question.boosted":
    "महीने में कितने वीडियो वॉर्म अप करके आपके लिए पोस्ट किए जाएँ?",
  "flow.hint.boosted":
    "हमारी टीम असली फ़ोन पर आपके अकाउंट वॉर्म अप करती है, फिर आपके लिए पोस्ट करती है.",
  "flow.question.deals": "आप एक साथ कितनी UGC डील चलाते हैं?",
  "flow.hint.deals": "वे ब्रांड जिनके साथ अभी आपका कॉन्ट्रैक्ट है.",
  "flow.field.videos.suffix": "वीडियो / महीना",
  "flow.field.exact": "सटीक संख्या",

  "flow.plan.heading": "आपके महीने पर फिट बैठने वाला प्लान",
  "flow.plan.pick": "{plan} सही रहेगा.",
  "flow.plan.why":
    "{plan} रोज़ {posts} तक पोस्ट करता है, जो आपके रोज़ के {videos} को कवर कर लेता है.",
  "flow.plan.whyMax":
    "आप रोज़ {proPosts} से ज़्यादा पोस्ट करेंगे, जो Pro की सीमा है, इसलिए Max.",
  "flow.plan.whyMaxDeals":
    "आप {deals} UGC डील चलाते हैं और Pro {proDeals} पर रुक जाता है, इसलिए Max.",
  "flow.plan.whyMaxBoosted":
    "आप {deals} बूस्टेड डील चलाते हैं. Max में {maxIncluded} शामिल हैं, Pro में {proIncluded} और हर अतिरिक्त के लिए महीने के {credits} क्रेडिट लगते हैं, उन्हीं क्रेडिट में से जो आपकी एडिटिंग के लिए हैं.",
  "flow.plan.whyMaxCredits":
    "आपके महीने के लिए {needed} क्रेडिट चाहिए और Pro में {proIncluded} शामिल हैं, इसलिए यह Max है.",
  "flow.plan.whyMaxEdits":
    "Pro आपके महीने के लिए काफी है, लेकिन Max आपको {proVideos} की जगह {maxVideos} वीडियो हर दिन तक ले जाता है.",
  "flow.plan.fig.posts": "वीडियो हर महीने",
  "flow.plan.fig.edited": "आपके लिए एडिट",
  "flow.plan.fig.boosted": "बूस्टेड",
  "flow.plan.fig.deals": "डील",
  "flow.plan.fig.credits": "क्रेडिट",
  "flow.plan.col.deals": "अधिकतम UGC डील",
  "flow.plan.col.posts": "दिन में पोस्ट",
  "flow.plan.col.boosted": "शामिल बूस्टेड डील",
  "flow.plan.col.editing": "आपके लिए एडिटिंग",
  "flow.plan.col.credits": "महीने के क्रेडिट",
  "flow.plan.dealsRoom": "{possible} के लिए जगह, आप {asked} चलाते हैं",
  "flow.plan.creditsEdits": "आपकी {asked} में से {edits} एडिट करता है",
  "flow.plan.creditsEditsPack":
    "आपकी {asked} में से {edits} एडिट करता है, बाकी के लिए +{credits} पैक से",
  "flow.plan.unlimited": "अनलिमिटेड",
  "flow.plan.none": "इस प्लान में नहीं",
  "flow.plan.yes": "शामिल है",
  "flow.plan.boostedTipLabel": "बूस्टेड डील क्या है?",
  "flow.plan.boostedTip":
    "बूस्टेड डील वह UGC डील है जिसे Ripple आपके लिए चलाता है: हमारी टीम असली फ़ोन पर आपके अकाउंट वॉर्म अप करती है और आपके वीडियो पोस्ट करती है, आप सिर्फ़ फ़िल्म करते हैं। एडिटिंग अलग है — यह Pro और Max के साथ आती है, बूस्ट के साथ नहीं।",
  // 2026-09-04, owner: "next to the credits have an i that breaks down how
  // many videos those credits will get you". Every {token} is derived by
  // lib/pricing/credit-breakdown.ts; no percent, because pack prices live in
  // Stripe. See en/landing/pricing.ts.
  "flow.plan.creditsTipLabel": "आपके क्रेडिट क्या खरीदते हैं",
  "flow.plan.creditsTip.full":
    "{full} वीडियो एडिट, वॉर्म अप और {platforms} प्लेटफ़ॉर्म पर पोस्ट",
  "flow.plan.creditsTip.boostOnly":
    "{boostOnly} वीडियो वॉर्म अप और पोस्ट, बिना एडिटिंग",
  "flow.plan.creditsTip.free":
    "सामान्य पोस्टिंग मुफ़्त है, रोज़ {posts} तक",
  "flow.plan.recommended": "सुझाया गया",
  "flow.plan.fits": "आपका महीना कवर करता है",
  "flow.plan.doesNotFit": "आपका महीना कवर नहीं करता",
  "flow.plan.boostedHeading":
    "बूस्टेड डील क्या होती है",
  "flow.plan.boosted.what":
    "हमारी टीम असली फ़ोन वॉर्म अप करती है और आपका वीडियो एक साथ {platforms} प्लेटफ़ॉर्म पर डालती है.",
  "flow.plan.boosted.notYours":
    "हमारे फ़ोन आपका वीडियो वॉर्म अप करके {platforms} प्लेटफ़ॉर्म पर डालते हैं, {credits} क्रेडिट प्रति वीडियो. आपने फ़िलहाल कोई नहीं चुनी.",
  "flow.plan.boosted.yours": "महीने में {boosted} बूस्टेड, {credits} क्रेडिट",
  "flow.plan.creditsHeading":
    "क्रेडिट किन चीज़ों में लगते हैं",
  "flow.plan.credits.edits":
    "{plan} पर आपके क्रेडिट महीने में आपकी {covered} वीडियो एडिट करते हैं.",
  "flow.plan.credits.editsPack":
    "{plan} पर आपके क्रेडिट महीने में आपकी {covered} वीडियो एडिट करते हैं, और बाकी के लिए {credits} क्रेडिट का पैक काफ़ी है.",
  "flow.plan.credits.packs":
    "और चाहिए? क्रेडिट पैक जितना बड़ा होगा, प्रति क्रेडिट उतना ही सस्ता पड़ेगा.",

  "flow.plan.credits.nothing":
    "आपके महीने में कोई क्रेडिट नहीं लगता. सामान्य पोस्टिंग मुफ़्त है.",
  "flow.reveal.withEyebrow": "Ripple के साथ आप {plan} पर जो कमाएँगे",
  "flow.reveal.delta": "हर महीने {amount} ज़्यादा",
  "flow.reveal.eyebrow": "आज आप जो कमाते हैं, Ripple से पहले",
  "flow.reveal.impossibleDay":
    "यह एक दिन में एक दिन से ज़्यादा के काम जितना है. अपने मिनट एक बार देख लें?",
  "flow.reveal.takes": "उन {total} मिनटों में से {saved} मिनट Ripple ले लेता है.",
  "flow.reveal.savingsTie":
    "आपने जो महीना बताया, उसके लिए Max आपको Pro जितना ही समय लौटाता है. Pro दिन में {posts} पोस्ट पर रुक जाता है; उससे आगे आपको Max चाहिए होगा.",
  "flow.plan.maxEdits":
    "Max आपके लिए Pro से {edits} और वीडियो हर महीने एडिट करता है.",
  "flow.plan.proEnough":
    "Max हर महीने आपके लिए {edits} और वीडियो एडिट करता, पर आप फिर भी दिन में {videos} ही बनाते. Pro काफ़ी है.",
  "flow.plan.noEditingTie":
    "आपने एडिटिंग नहीं मांगी, इसलिए Pro और Max दोनों आपको एक जितना समय लौटाते हैं.",
  "flow.result.jump": "आज, और Ripple के साथ",
  "flow.result.plan":
    "आपका प्लान",
  "flow.result.cards": "इसकी कीमत",
  "flow.plan.vaHeading": "VA बनाम Ripple",
  "flow.plan.va.other": "VA / API",
  "flow.plan.va.ripple": "Ripple",
  "flow.plan.va.row.post": "हर पोस्ट",
  "flow.plan.va.other.post": "{rate} / प्लेटफ़ॉर्म",
  "flow.plan.va.ripple.post": "{rate} सभी {platforms}",
  "flow.plan.va.row.month": "आपका महीना",
  "flow.plan.va.row.vpn": "VPN ड्रॉप",
  "flow.plan.va.other.vpn": "शैडोबैन",
  "flow.plan.va.ripple.vpn": "सेफ़",

  "flow.result.next.plan":
    "कौन सा प्लान फिट है",
  "flow.result.next.cards":
    "सभी प्लान देखें",
  "flow.jump.cap":
    "रोज़ {cap} {plan} की पोस्टिंग सीमा है, और हम ऐसा कोई नंबर नहीं बताएँगे जो कोई प्लान पोस्ट न कर सके.",
  "flow.plan.diagram.video":
    "आपका वीडियो",
  "flow.plan.diagram.phones":
    "Ripple के फ़ोन",
  "flow.plan.diagram.instagram":
    "Instagram",
  "flow.plan.diagram.tiktok":
    "TikTok",
  "flow.plan.diagram.youtube":
    "YouTube",
  "flow.plan.diagram.facebook":
    "Facebook",
  "flow.plan.diagram.perPlatform":
    "{credits} क्रेडिट",
  "flow.plan.diagram.perVideo":
    "हर वीडियो पर {credits} क्रेडिट",
  "flow.plan.tile.edit":
    "एक एडिट",
  "flow.plan.tile.editCost":
    "हर वीडियो पर {credits} क्रेडिट",
  "flow.plan.tile.boost":
    "एक बूस्टेड पोस्ट",
  "flow.plan.tile.boostCost":
    "हर प्लेटफ़ॉर्म पर {credits} क्रेडिट",
  "flow.plan.bar.edits":
    "{count} एडिट",
  "flow.plan.bar.boosted":
    "{count} बूस्टेड वीडियो",
  "flow.plan.bar.deals": "{count} अतिरिक्त बूस्टेड डील",
  "flow.plan.bar.left":
    "बचे हुए: {edits} और एडिट या {boosted} और बूस्टेड वीडियो",
  "flow.plan.bar.topUp":
    "क्रेडिट पैक से {credits}",
  "flow.plan.bar.topUpVideos":
    "क्रेडिट पैक से {credits}, रोज़ {videos} और",
  "flow.plan.bar.included":
    "{credits} शामिल",
  "flow.plan.freePosting":
    "सामान्य पोस्टिंग मुफ़्त है, रोज़ {posts} तक.",
  "flow.jump.checkMinutes":
    "अपने मिनट देख लीजिए.",
  "flow.capacity.scenario": "उतने ही वीडियो पर: {same}/माह। {deals} सक्रिय डील ({videos} वीडियो/दिन) पर, हर डील के वीडियो, भुगतान और प्रति वीडियो समय समान रखने पर: {scenario}/माह का उदाहरण। {limit}",
  "flow.capacity.proLimit": "Pro में अधिकतम 5 डील हैं।",
  "flow.capacity.maxLimit": "Max में डील की सीमा नहीं है; 10 डील केवल उदाहरण हैं, गारंटी नहीं।",
  "flow.jump.timeHeading":
    "एक वीडियो का समय कहाँ जाता है",
  "flow.jump.leg.ideate":
    "आइडिया ढूँढना",
  "flow.jump.leg.film":
    "शूट करना",
  "flow.jump.leg.edit":
    "एडिट करना",
  "flow.jump.leg.post":
    "वॉर्म अप और पोस्ट",
  "flow.jump.minutes":
    "{minutes} मिनट",
  "flow.jump.rowToday":
    "आज",
  "flow.jump.rowPlan":
    "{plan} के साथ",
  "flow.jump.rippleDoes":
    "यह Ripple करता है",
  "flow.jump.timeSummary":
    "आज एक वीडियो में आपके {today} मिनट लगते हैं. {plan} पर {planMinutes} लगते हैं.",
  "flow.jump.videosHeading":
    "रोज़ के वीडियो",
  "flow.jump.capMark":
    "{cap} पर सीमा",
  "flow.jump.hoursBack":
    "हर महीने {hours} घंटे वापस.",
  "flow.jump.dealsHeading": "आप कितनी UGC डील चला सकते हैं",
  "flow.jump.dealsMore": "{plan} के साथ आपकी अपनी रफ़्तार पर {count} और की जगह.",
  "flow.jump.dealsSame":
    "{plan} आपकी मौजूदा डील संभालता है, और हर एक में ज़्यादा पोस्ट करने की जगह देता है.",
  "flow.jump.dealsNone":
    "अपनी डील बताइए, फिर देखिए आप कितनी और चला सकते हैं.",
  "flow.jump.dealsMoreTiles": "+{count} और",
  "flow.jump.editedOf": "{requested} में से {covered} आपके लिए एडिट.",
  "flow.jump.editedNone":
    "आपने एडिटिंग नहीं माँगी, इसलिए यह आपके पास रहती है. जब चाहें, {plan} आपके लिए एडिट करता है.",
  "flow.jump.asked": "{count} माँगे",
  "flow.cards.lead":
    "आपके महीने के लिए हमने {plan} चुना है. यहाँ तीनों हैं.",
  "flow.cards.billedYearly":
    "सालाना बिल, ${total} एक साल का, {percent}% छूट",
  "flow.cards.monthly":
    "मासिक",
  "flow.cards.yearly":
    "सालाना",
  "flow.cards.intervalAria":
    "मासिक के बजाय सालाना कीमतें दिखाएँ",

  "flow.back": "पीछे",
  "flow.next": "आगे",
  "flow.seeResult": "देखें आप कितना कमाते",
  "flow.startOver": "फिर से शुरू करें",

  // ── PlanEarningsBadge ───────────────────────────────────────────────────
  "badge.cta": "{amount}+/माह तक कमाएँ",
  "badge.why": "{amount}+/माह क्यों?",
  "badge.assumption":
    "{plan}: {videosPerDay} वीडियो/दिन × {minutesSaved} मिनट ऑटोमेटेड × {days} दिन = {hoursBack} घंटे वापस, जिन्हें हर वीडियो {minutesPerVideo} मिनट और {basePay} बेस पे पर दोबारा लगाया गया.",
  "badge.bound.postingCap":
    "इस प्लान की पोस्टिंग लिमिट तक सीमित. मोटा अंदाज़ा; कैंपेन तो आपको चाहिए ही होंगे.",
  "badge.bound.workingDay":
    "8 घंटे के दिन तक सीमित. मोटा अंदाज़ा; कैंपेन तो आपको चाहिए ही होंगे.",
  "badge.bound.brands":
    "जितने ब्रांड मानकर चला गया, उतने तक सीमित. मोटा अंदाज़ा; कैंपेन तो आपको चाहिए ही होंगे.",
  // ── The personalised badge, once the typeform is done ───────────────────
  "badge.personal.cta": "{plan} पर आप {amount}/माह कमाते",
  "badge.personal.why": "{plan} पर {amount} ज़्यादा तक हम कैसे पहुँचे",
  "badge.personal.today":
    "आप हर दिन {videosPerDay} वीडियो बनाते हैं, यानी जिन {days} दिनों का हम हिसाब लगाते हैं उनमें महीने के {videosPerMonth}. हर एक की {basePay} के हिसाब से यह वही {monthlyBasePay} है जो आप पहले से कमाते हैं, {hours} घंटे के काम के लिए, हर वीडियो {minutes} मिनट का.",
  "badge.personal.automates":
    "{plan} उन {minutes} मिनटों में से {saved} ले लेता है. शूटिंग आपकी ही रहती है. यानी हर महीने {hoursBack} घंटे वापस.",
  "badge.personal.reinvest":
    "उन घंटों की कीमत हम आपकी आज की रफ़्तार से लगाते हैं, हर वीडियो {minutes} मिनट, न कि {withRipple} जो Ripple के बाद बचते हैं. यानी {extraVideos} और वीडियो, या {extraEarnings}.",
  "badge.personal.noUplift":
    "इस प्लान पर बचे हुए घंटों को लगाने की कोई जगह नहीं है, इसलिए हम न कोई अतिरिक्त वीडियो गिनते हैं, न अतिरिक्त कमाई.",
  "badge.cap.none":
    "{plan} पर हर दिन {postsPerDay} तक और महीने में {postsPerMonth} तक पोस्ट होती हैं, और आप {used} इस्तेमाल कर रहे होते, इसलिए यहाँ प्लान की वजह से कुछ भी सीमित नहीं होता.",
  "badge.cap.headroom":
    "{plan} पर हर दिन {postsPerDay} तक पोस्ट होती हैं. उनमें से {used} आप पहले ही इस्तेमाल कर रहे होते, इसलिए वापस मिले घंटों से सिर्फ़ {allowed} और वीडियो बन पाते, न कि {wanted} जिनके लिए आपके पास समय होता.",
  "badge.cap.clipped":
    "{plan} हर दिन {postsPerDay} पोस्ट करता है और आप {videosPerDay} बनाते हैं. हमने सिर्फ़ उन्हीं को गिना जो यह सचमुच पब्लिश करता, और बचे हुए समय से बनने वाली किसी भी चीज़ को पोस्ट करने की जगह इसमें नहीं बचती.",
  "badge.cap.missingLeg":
    "{plan} आपके {minutes} मिनटों में से {saved} ऑटोमेट करता है. बाकी आपके ही पास रहता है, और इससे ऊपर के प्लान एडिटिंग और आइडिया सोचना भी ले लेते हैं.",
  "badge.personal.caveat":
    "यह मोटा अंदाज़ा है: उन घंटों को भरने के लिए कैंपेन तो आपको चाहिए ही होंगे.",
  "badge.personal.warmup":
    "ऑटो वॉर्म अप इसके ऊपर हर महीने करीब {minutes} मिनट और बचाता है, जो ऊपर गिने नहीं गए हैं.",

  // ── The clip lines on a card whose ceiling binds ────────────────────────
  "plan.clip.postingCap":
    "{plan} हर दिन {postsPerDay} पोस्ट करता है. आपने {videosPerDay} बताया, इसलिए हर दिन {manual} हाथ से ही करने होंगे.",
  "plan.clip.headroom":
    "{plan} की हर दिन {postsPerDay} वाली सीमा {used} पर ही भर जाती है. {allowed} और की जगह बचती है, न कि {wanted} जिनके लिए आपके पास समय होता.",
  "plan.clip.missingLeg":
    "{plan} आपके {minutes} मिनटों में से {saved} ऑटोमेट करता है. एडिटिंग और आइडिया सोचना आपके ही पास रहते हैं.",
  "plan.clip.full":
    "हर दिन {videosPerDay} पर {plan} पहले ही भर जाता है. इससे बचने वाले समय को लगाने की कोई जगह नहीं बचती.",
  "plan.clip.upgrade": "{plan} हर दिन {postsPerDay} पोस्ट करता है.",
  "plan.clip.ceiling": "Max हमारी छत है, हर दिन {postsPerDay}.",
  "plan.sameAsPro":
    "इस वॉल्यूम पर Pro जितना ही. Max आपको रोज़ {extraPosts} पोस्ट और देता है, उस दिन के लिए जब यह कम पड़ने लगे, और Pro के {proAccounts} के मुक़ाबले {maxAccounts} अकाउंट सेट वॉर्म अप करता है.",

  // ── The shared pricing prose ────────────────────────────────────────────
  // ⬅️ BOTH RETRANSLATED 2026-09-03: the inspiration library moved from Lite to
  // Pro, so Lite's tagline names Drive batch import instead and Pro's leads
  // with the library. Mirrors PLAN_CARD_TAGLINES in lib/pricing-display.ts.

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.

  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.
  // ⛔ `lite.5` DELETED 2026-09-03, mirroring the English source: the video
  // inspiration scraper is PRO+ now. `pro.6` keeps it.





  // ── The plan cards (2026-09-04): the short lists. Owner: "It's so wordy.
  // No one wants to read all this." Mirrors PLAN_CARD_LINES via en/landing/pricing.ts.
  "plan.line.lite.0": "हर दिन {posts} अपलोड",
  "plan.line.lite.1": "{deals} UGC डील",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "हर दिन {refreshes} व्यू रिफ़्रेश",
  "plan.line.lite.4": "Google Drive से बैच इम्पोर्ट",
  "plan.line.pro.0": "हर दिन {posts} API पोस्ट",
  "plan.line.pro.1": "{deals} UGC डील, {boosted} बूस्टेड फोन पोस्ट शामिल",
  "plan.line.pro.2": "वीडियो एडिटिंग आपके लिए",
  "plan.line.pro.3": "हर महीने {credits} क्रेडिट",
  "plan.line.pro.4": "इंस्पिरेशन लाइब्रेरी",
  "plan.line.max.0": "हर दिन {posts} API पोस्ट",
  "plan.line.max.1": "अनलिमिटेड UGC डील, {boosted} बूस्टेड फोन पोस्ट",
  "plan.line.max.2": "वीडियो एडिटिंग आपके लिए",
  "plan.line.max.3": "हर महीने {credits} क्रेडिट",
  "plan.line.max.4": "AI रिसर्च एजेंट",
  "plan.not.lite.0": "वीडियो एडिटिंग",
  "plan.not.lite.1": "बूस्टेड फोन पोस्टिंग",
  "plan.not.pro.0": "AI रिसर्च एजेंट",
  "plan.getHeading": "आपको क्या मिलता है",
  "plan.notHeading": "शामिल नहीं",
  "plan.recommendedForYou": "आपके लिए सुझाया गया",
  "plan.railsTipLabel": "फ़ोन से और बिना फ़ोन के पोस्ट करने के बारे में",
  "plan.railsSummary":
    "ऑटोमैटिक पोस्टिंग हर प्लान पर फ़्री है, और इसके लिए अकाउंट पहले से वॉर्म अप होना चाहिए, क्योंकि यह आपके लिए अकाउंट वॉर्म अप नहीं करती. Ripple की टीम असली फ़ोन पर आपके अकाउंट वॉर्म अप करती है और आपके लिए पोस्ट करती है. क्रेडिट सिर्फ़ हाथों-हाथ पोस्टिंग और एडिटिंग के लिए हैं.",

  "trial.limitSentence": "आपका ट्रायल {days} दिन बाद ख़त्म होता है.",
  "trial.shortLabel": "{days} दिन का फ़्री ट्रायल",
  "trial.includesSentence": "पूरा Max एक्सेस, कार्ड की ज़रूरत नहीं.",

  // ─── /editors (एडिटर भर्ती पेज) ─────────────────────────────────────────
  "editors.nav.home": "Ripple होम",
  "editors.nav.forCreators": "क्रिएटर्स के लिए",
  "editors.nav.signIn": "साइन इन",
  "editors.nav.apply": "अप्लाई करें",
  "editors.cta.apply": "एडिट करने के लिए अप्लाई करें",
  "editors.hero.eyebrow": "Ripple एडिटर मार्केटप्लेस",
  "editors.hero.titleLine1": "जॉब क्लेम करें.",
  "editors.hero.titleLine2": "एडिट करें. पैसे पाएँ.",
  "editors.hero.body":
    "Ripple के क्रिएटर ऐसी शॉर्ट फ़ॉर्म फ़ुटेज भेजते हैं जिसे एडिटर की ज़रूरत होती है. आप लाइव क्यू से अपनी पसंद की जॉब लेते हैं, विंडो के अंदर डिलीवर करते हैं, और ऐसे क्रेडिट कमाते हैं जो डॉलर बनकर निकलते हैं.",
  "editors.hero.seeNumbers": "नंबर देखें",
  "editors.specs.heading": "जॉब, काग़ज़ पर",
  "editors.specs.pay": "हर डिलीवर हुए एडिट का पेमेंट",
  "editors.specs.credit": "एक क्रेडिट",
  "editors.specs.claims": "एक्टिव क्लेम, ज़्यादा से ज़्यादा",
  "editors.specs.delivery": "डिलीवरी विंडो",
  "editors.specs.deliveryValue": "क्लेम से {hours}",
  "editors.trace.label": "एडिट क्यू / लाइव ट्रेस",
  "editors.loop.idx": "01 / लूप",
  "editors.loop.title": "चार स्टेप, कोई मीटिंग नहीं",
  "editors.loop.note":
    "न ब्रीफ़ के पीछे भागना, न क्लाइंट को इनवॉइस भेजना. क्यू ही पूरा रिश्ता है.",
  "editors.steps.apply.title": "एक बार अप्लाई करें",
  "editors.steps.apply.body":
    "Ripple पर साइन अप करें और एक ही पेज से अप्लाई करें. हर एप्लिकेशन को एक इंसान देखता है, इसलिए अप्रूवल मैनुअल है, तुरंत नहीं.",
  "editors.steps.claim.title": "क्यू से जॉब क्लेम करें",
  "editors.steps.claim.body":
    "क्रिएटर ऐसी फ़ुटेज भेजते हैं जिसे एडिटर चाहिए और वे जॉब एक शेयर्ड क्यू में आती हैं. जो आपको सूट करे वो लें, एक साथ {max} तक.",
  "editors.steps.deliver.title": "{hours} घंटे के अंदर डिलीवर करें",
  "editors.steps.deliver.body":
    "घड़ी तब शुरू होती है जब आप क्लेम करते हैं, तब नहीं जब जॉब पोस्ट हुई थी. जिस पल आप जॉब लेते हैं, डेडलाइन उसी पर लिख दी जाती है.",
  "editors.steps.balance.title": "बैलेंस बढ़ता देखें",
  "editors.steps.balance.body":
    "हर डिलीवर हुआ एडिट आपके एडिटर बैलेंस में {credits} क्रेडिट जोड़ता है, और एक क्रेडिट एक डॉलर है.",
  "editors.money.idx": "02 / पैसा",
  "editors.money.title": "एक एडिट, पूरा हिसाब",
  "editors.money.note":
    "पूरी प्राइस लिस्ट चार लाइन की है, और हर आँकड़ा वही है जो सिस्टम सच में लागू करता है.",
  "editors.rate.heading": "रेट कार्ड / प्रति एडिट",
  "editors.rate.creatorPays": "क्रिएटर देता है",
  "editors.rate.youEarn": "आप कमाते हैं",
  "editors.rate.rippleKeeps": "Ripple रखता है",
  "editors.rate.oneCredit": "1 क्रेडिट",
  "editors.rate.creditValue": "{value} USD",
  "editors.rate.withdrawal":
    "जैसे जैसे आप डिलीवर करते हैं, क्रेडिट आपके एडिटर बैलेंस में जुड़ते जाते हैं. जब आपको कैश चाहिए, तो आप विदड्रॉल की रिक्वेस्ट करते हैं. रिक्वेस्ट करने से पैसा नहीं भेजा जाता. Ripple आपके PayPal पर हाथ से पेमेंट करता है, इसलिए यह तुरंत नहीं होता. न ऑटो पे, न कोई SLA. कम से कम {minimum} क्रेडिट चाहिए. पहले एक टैक्स फ़ॉर्म (US में W-9, बाक़ी जगह W-8BEN) फ़ाइल पर होना ज़रूरी है.",
  "editors.discipline.idx": "03 / अनुशासन",
  "editors.discipline.title": "क्यू समय का हिसाब रखता है",
  "editors.discipline.note":
    "सख़्त लिमिट ही काम को असली बनाती हैं: क्यू की हर जॉब फ़ंडेड, डेडलाइन वाली और रिफ़ंडेबल है.",
  "editors.rules.claims.title": "एक साथ एक्टिव क्लेम",
  "editors.rules.claims.body":
    "एक डिलीवर करें, तभी दूसरा लें. यह लिमिट हर क्लेम की गई जॉब को ऐसी जॉब रखती है जो सच में पूरी होती है.",
  "editors.rules.claimWindow.title": "क्लेम विंडो",
  "editors.rules.claimWindow.body":
    "जिस जॉब को कोई नहीं लेता वह कैंसिल होकर क्रिएटर को रिफ़ंड हो जाती है. क्यू में कभी मरा हुआ काम जमा नहीं होता.",
  "editors.rules.delivery.title": "डिलीवरी डेडलाइन",
  "editors.rules.delivery.body":
    "यह आपके क्लेम से गिनी जाती है. चूक गए तो जॉब वापस क्यू में चली जाती है, इसलिए उतना ही क्लेम करें जितना पूरा कर सकें.",
  "editors.rules.parity.title": "क्रेडिट से डॉलर",
  "editors.rules.parity.body":
    "एक क्रेडिट एक US डॉलर है. जॉब पर जो रेट है वही आपके बैलेंस पर है, कुछ भी समझने की ज़रूरत नहीं.",
  "editors.closing.title": "क्यू खुला है.",
  "editors.closing.alreadyApproved": "पहले से अप्रूव्ड हैं?",
  "editors.footer.wordmark": "Ripple / एडिटर्स",
  "editors.footer.privacy": "प्राइवेसी",
  "editors.footer.terms": "टर्म्स",
  // ─── Testimonials (the band between the still deep and the floor) ───────
  // The five quotes themselves are NOT here: a testimonial is a quotation and
  // is rendered lang="en". See lib/i18n/en/landing/testimonials.ts.
  "compare.heading": "VA और शेड्यूलर बनाम Ripple",
  "compare.row.post": "एक वीडियो",
  "compare.row.edit": "एडिट",
  "compare.row.warmup": "वार्मअप",
  "compare.row.vpn": "VPN ड्रॉप",
  "compare.va.post": "हाथ से",
  "compare.va.edit": "अलग खर्च",
  "compare.va.warmup": "हाथ से",
  "compare.va.vpn": "VPN रिस्क",
  "compare.buffer.post": "शेड्यूल",
  "compare.repurpose.post": "कॉपी",
  "compare.ripple.post": "एक पोस्ट",
  "compare.no": "नहीं",
  "compare.yes": "हाँ",
  "compare.buffer.vpn": "API रिस्क",
  "compare.repurpose.vpn": "API रिस्क",
  "compare.ripple.vpn": "सेफ़",
  "testimonials.heading": "क्रिएटर्स जो Ripple पर चलते हैं",
  "testimonials.role": "UGC क्रिएटर",
  "testimonials.readMore": "बाकी पढ़ें",
  "testimonials.readLess": "कम दिखाएँ",
  // ─── FAQ (above the floor): see lib/i18n/en/landing/faq.ts ───────────
  "faq.eyebrow": "FAQ",
  "faq.heading": "आपके सवाल, हमारे जवाब.",
  "faq.lede": "पोस्टिंग, वार्मअप और एडिटिंग कैसे काम करते हैं, और इनकी कीमत क्या है. कुछ और पूछना हो तो नीचे Contact इस्तेमाल करें.",
  "faq.group.start": "शुरुआत",
  "faq.group.posting": "पोस्टिंग और वार्मअप",
  "faq.group.editing": "एडिटिंग",
  "faq.group.plans": "प्लान और क्रेडिट",
  "faq.group.accounts": "अकाउंट और सपोर्ट",
  "faq.start.what.q": "Ripple क्या है?",
  "faq.start.what.a": "Ripple UGC क्रिएटर्स के लिए वर्कफ़्लो टूल है. आप अपने वीडियो शेड्यूल करते हैं और Ripple उन्हें आपके अपने अकाउंट्स पर पोस्ट करता है. आप रॉ क्लिप्स एडिटर्स को भेजते हैं और तैयार वीडियो वापस पाते हैं. अपने व्यूज़ और कमाई एक ही जगह ट्रैक करते हैं.",
  "faq.start.platforms.q": "Ripple किन प्लेटफ़ॉर्म्स पर पोस्ट करता है?",
  "faq.start.platforms.a": "Instagram, TikTok, YouTube और Facebook. हर प्लेटफ़ॉर्म को आप Accounts पैनल में, उसी प्लेटफ़ॉर्म के अपने लॉगिन से कनेक्ट करते हैं.",
  "faq.posting.how.q": "पोस्टिंग कैसे काम करती है?",
  "faq.posting.how.a": "वीडियो अपलोड करें, कैप्शन लिखें, अपने अकाउंट्स और टाइम चुनें. Ripple उसी टाइम पर आपके लिए पोस्ट कर देता है. नॉर्मल पोस्टिंग हर प्लान में है और इसमें कभी क्रेडिट नहीं लगता, आपके प्लान की रोज़ की लिमिट तक.",
  "faq.posting.warmup.q": "वार्मअप कैसे काम करता है?",
  "faq.posting.warmup.a": "वार्मअप बूस्टेड पोस्टिंग के साथ आता है. Ripple टीम असली फ़ोन्स पर आपके अकाउंट्स वार्म अप करती है और आपके लिए पोस्ट करती है, तो आपको खुद कुछ शेड्यूल या पब्लिश नहीं करना पड़ता. बूस्टेड UGC डील वह डील है जो बूस्टेड पोस्टिंग पर चलती है. Pro में {proBoosted} बूस्टेड UGC डील शामिल है और Max में {maxBoosted}. नॉर्मल पोस्टिंग में वार्मअप नहीं होता, इसलिए उसके लिए पहले से वार्म अप अकाउंट चाहिए.",
  "faq.editing.how.q": "एडिटिंग कैसे काम करती है?",
  "faq.editing.how.a": "अपनी रॉ क्लिप्स किसी पोस्ट में जोड़ें और उन्हें Ripple एडिटर्स को, या अपने असाइन किए गए एडिटर को भेजें. एक वीडियो भेजें, या कई एक साथ. तैयार वीडियो उसी पोस्ट पर वापस आता है, और रिविज़न फ़्री और अनलिमिटेड हैं. Ripple एडिटर्स का खर्च हर वीडियो {editCredits} क्रेडिट है, जो जॉब भेजते समय कटता है. आपके असाइन किए गए एडिटर में कोई क्रेडिट नहीं लगता.",
  "faq.editing.time.q": "एक एडिट में कितना टाइम लगता है?",
  "faq.editing.time.a": "जब कोई एडिटर आपका जॉब ले लेता है, तो तैयार वीडियो {deliveryHours} घंटे के अंदर वापस आ जाता है. अगर {claimHours} घंटे में कोई एडिटर जॉब नहीं लेता, तो वह कैंसल हो जाता है और आपके क्रेडिट वापस आ जाते हैं.",
  "faq.plans.price.q": "Ripple की कीमत क्या है?",
  "faq.plans.price.a": "Lite {lite} महीना है, Pro {pro} और Max {max}. हर प्लान में चारों प्लेटफ़ॉर्म्स पर नॉर्मल पोस्टिंग शामिल है. Pro और Max में एडिटिंग और बूस्टेड पोस्टिंग भी मिलती है. कोई फ़्री प्लान नहीं है.",
  "faq.plans.credits.q": "क्रेडिट क्या हैं?",
  "faq.plans.credits.a": "एक क्रेडिट एक US डॉलर है. क्रेडिट सिर्फ़ दो चीज़ों के लिए हैं: Ripple एडिटर्स, हर वीडियो {editCredits} क्रेडिट, और बूस्टेड पोस्टिंग, वीडियो जिस हर प्लेटफ़ॉर्म पर जाता है उसके लिए {boostedCredits} क्रेडिट. Pro में हर महीने {proCredits} क्रेडिट मिलते हैं और Max में {maxCredits}. क्रेडिट कभी एक्सपायर नहीं होते. Lite में क्रेडिट नहीं होते.",
  "faq.plans.trial.q": "क्या फ़्री ट्रायल है?",
  "faq.plans.trial.a": "हाँ. {days} दिन का पूरा Max एक्सेस, कार्ड की ज़रूरत नहीं. इसमें इतने क्रेडिट मिलते हैं कि {posts} वीडियो एडिट होकर बूस्टेड पोस्टिंग से पोस्ट हो सकें. {days} दिन पूरे होने पर आगे चलने के लिए आप एक प्लान चुनते हैं. अपने आप कुछ चार्ज नहीं होता.",
  "faq.plans.cancel.q": "क्या मैं कभी भी कैंसल कर सकता हूँ?",
  "faq.plans.cancel.a": "हाँ. Billing खोलें, Cancel subscription दबाएँ और जो Stripe पेज खुले उस पर कन्फ़र्म करें. वहीं से आप अपना प्लान बदल या डाउनग्रेड भी कर सकते हैं.",
  "faq.accounts.safe.q": "क्या मेरा अकाउंट सुरक्षित है?",
  "faq.accounts.safe.a": "Ripple कभी आपके सोशल मीडिया पासवर्ड नहीं माँगता. आप हर प्लेटफ़ॉर्म के अपने पेज पर लॉगिन करते हैं, तो आपका पासवर्ड हम तक पहुँचता ही नहीं. हमारे पास जो एक्सेस टोकन रहते हैं वे AES-256-GCM से एन्क्रिप्टेड हैं.",
  "faq.accounts.support.q": "मदद कैसे मिलेगी?",
  "faq.accounts.support.a": "हर क्रिएटर को Ripple टीम के साथ एक प्राइवेट Discord चैनल मिलता है. ऐप के Support पेज पर जल्दी जवाब हैं और उस चैनल में एक क्लिक में जाने का रास्ता. अभी साइन अप नहीं किया? नीचे Contact इस्तेमाल करें.",
} satisfies Namespace;
