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
  "nav.features": "फ़ीचर",
  "nav.howItWorks": "यह कैसे काम करता है",
  "nav.pricing": "कीमत",
  "nav.forEditors": "एडिटर्स के लिए",
  "nav.signIn": "साइन इन",
  "nav.getStarted": "शुरू करें",
  "nav.toggleMenu": "नेविगेशन मेन्यू खोलें या बंद करें",

  // ─── Hero ───────────────────────────────────────────────────────────────
  "hero.morph1": "ऑटोमेट करें",
  "hero.morph2": "बढ़ाएँ",
  "hero.morph3": "आसान बनाएँ",
  "hero.morph4": "कमाई करें",
  "hero.pill": "अब Instagram, TikTok, YouTube और Facebook पर पोस्ट करता है",
  "hero.headlineLine1": "अपना UGC",
  "hero.headlineLine2": "कंटेंट वर्कफ़्लो.",
  "hero.subhead":
    "अपने सारे अकाउंट पर Instagram, TikTok, YouTube और Facebook के लिए वीडियो शेड्यूल करें. एक बार अपलोड करें, समय चुनें, और बाकी सब RippleUGC संभाल लेगा, आपके सोते हुए भी.",
  "hero.cta": "अपना फ़्री ट्रायल शुरू करें",

  // ─── Logo bar ───────────────────────────────────────────────────────────
  "logos.heading": "इन ब्रांड के क्रिएटर इसे इस्तेमाल करते हैं",

  // ─── Workflow strip ─────────────────────────────────────────────────────
  "workflow.eyebrow": "वर्कफ़्लो",
  "workflow.headingLead": "आप बनाइए. बाकी सब",
  "workflow.headingAccent": "हम संभालेंगे.",
  "workflow.subhead":
    "क्रिएटिव हिस्से को छोड़कर आपके कंटेंट वर्कफ़्लो का हर कदम RippleUGC ऑटोमेट कर देता है, ताकि आप उसी पर ध्यान दें जो असल में मायने रखता है.",
  "workflow.ofSix": "में से 6",
  "workflow.hrs": "घंटे",
  "workflow.automatedShort": "ऑटोमेटेड",
  "workflow.savedShort": "बचे / महीना",
  "workflow.extraShort": "अतिरिक्त / महीना",
  "workflow.maxNote":
    "Max प्लान: {brands} ब्रांड × {perDay}/दिन. व्यू बोनस इसमें शामिल नहीं है.",
  "workflow.stepsAutomated": "कदम ऑटोमेट हुए",
  "workflow.savedPerMonth": "हर महीने बचे",
  "workflow.extraEarning": "अतिरिक्त कमाई की संभावना/महीना",
  "workflow.maxEarningsNote":
    "ज़्यादा से ज़्यादा कमाई: {brands} ब्रांड × {perBrandPerDay} वीडियो/दिन = {perDay}/दिन. अपलोड और पोस्टिंग ऑटोमेट होने से हर वीडियो पर करीब {minutes} मिनट बचते हैं. उसी समय को फ़िल्मिंग में लगाएँ तो महीने में करीब {extraVideos} वीडियो ज़्यादा, हर एक ${pay} का. व्यू बोनस इसमें शामिल नहीं है.",
  "workflow.step.inspiration": "आइडिया ढूँढना",
  "workflow.step.filming": "शूट करना",
  "workflow.step.editing": "एडिटिंग",
  "workflow.step.warmup": "अकाउंट वॉर्म अप करना",
  "workflow.step.posting": "पोस्ट करना",
  "workflow.step.payment": "पेमेंट ट्रैक करना",
  "workflow.postingNote": "व्यूज़ पर कोई असर नहीं",
  "workflow.tagAutomated": "ऑटोमेटेड",
  "workflow.tagYou": "आप",

  // ─── Solo 1: scheduling ─────────────────────────────────────────────────
  "scheduling.eyebrow": "शेड्यूलिंग",
  "scheduling.headingLead": "एक बार शेड्यूल करें, पब्लिश करें",
  "scheduling.headingAccent": "हर जगह",
  "scheduling.body":
    "अपने सारे Instagram, TikTok, YouTube और Facebook अकाउंट जोड़ें. वीडियो चुनें, कैप्शन लिखें, समय तय करें, और RippleUGC उसे आपके चुने हुए हर अकाउंट पर अपने आप पोस्ट कर देगा. कैलेंडर में ड्रैग एंड ड्रॉप करके तुरंत समय बदलें. पोस्ट प्लेटफ़ॉर्म के आधिकारिक API से जाते हैं, इसलिए ऑटो पोस्टिंग",
  "scheduling.bodyEmphasis": "आपके व्यू या रीच पर कभी असर नहीं डालती",
  "scheduling.bullet1": "ऑटो पोस्टिंग आपके व्यू या रीच पर कभी असर नहीं डालती",
  "scheduling.bullet2": "एक साथ कई अकाउंट पर पोस्ट करें",
  "scheduling.bullet3": "महीना, हफ़्ता और दिन वाले व्यू के साथ विज़ुअल कैलेंडर",
  "scheduling.bullet4": "पोस्ट का समय बदलने के लिए ड्रैग एंड ड्रॉप",
  "scheduling.bullet5": "छोटी-मोटी गड़बड़ी पर अपने आप दोबारा कोशिश",
  "scheduling.mock.newPost": "नई पोस्ट",
  "scheduling.mock.caption": "कैप्शन",
  "scheduling.mock.captionHint":
    "यह Instagram, TikTok, YouTube और Facebook पर कैप्शन के रूप में जाएगा",
  "scheduling.mock.captionPlaceholder": "एक दमदार कैप्शन लिखें...",
  "scheduling.mock.script": "स्क्रिप्ट",
  "scheduling.mock.scriptHint":
    "सिर्फ़ आपके निजी नोट्स, पोस्ट करते समय शामिल नहीं होते",
  "scheduling.mock.scriptPlaceholder": "आपके टॉकिंग पॉइंट, स्क्रिप्ट नोट्स...",
  "scheduling.mock.hashtags": "# हैशटैग",
  "scheduling.mock.hashtagsHint": "पोस्ट करते समय डिस्क्रिप्शन में जुड़ जाते हैं",
  "scheduling.mock.video": "वीडियो",
  "scheduling.mock.file": "फ़ाइल",
  "scheduling.mock.uploadCta": "अपलोड करने के लिए क्लिक करें या खींचकर छोड़ें",
  "scheduling.mock.uploadFormats": "MP4, MOV, WebM, 500MB तक",
  "scheduling.mock.schedule": "शेड्यूल",
  "scheduling.mock.scheduleValue": "1 अप्रैल 2026, सुबह 9:00 बजे",
  "scheduling.mock.accounts": "अकाउंट",
  "scheduling.mock.submit": "मंज़ूरी के लिए भेजें",
  "scheduling.mock.schedulePost": "पोस्ट शेड्यूल करें",

  // ─── Solo 2: earnings ───────────────────────────────────────────────────
  "earningsSection.eyebrow": "कमाई",
  "earningsSection.headingLead": "अपनी कमाई का",
  "earningsSection.headingAccent": "हर",
  "earningsSection.headingTail": "रुपया ट्रैक करें",
  "earningsSection.subhead":
    "देखें कि आपने कितना कमाया: हर वीडियो पर, हर UGC डील पर, हर महीने. RippleUGC बेस पे और व्यू के बोनस अपने आप जोड़ देता है, तो आपको हमेशा पता रहता है कि आपका कितना बनता है.",
  "earningsSection.mock.title": "फ़ाइनेंस",
  "earningsSection.mock.subtitle":
    "अपनी सारी UGC डील और वीडियो की कमाई ट्रैक करें.",
  "earningsSection.mock.exportCsv": "CSV एक्सपोर्ट करें",
  "earningsSection.mock.totalEarned": "कुल कमाई",
  "earningsSection.mock.thisMonth": "इस महीने",
  "earningsSection.mock.avgPerVideo": "हर वीडियो पर औसत",
  "earningsSection.mock.totalVideos": "कुल वीडियो",
  "earningsSection.mock.chartTitle": "समय के साथ कमाई",
  "earningsSection.mock.week": "हफ़्ता",
  "earningsSection.mock.month": "महीना",
  "earningsSection.mock.year": "साल",
  "earningsSection.mock.basePay": "बेस पे",
  "earningsSection.mock.viewBonus": "व्यू बोनस",
  "earningsSection.mock.monthOct": "अक्तू",
  "earningsSection.mock.monthNov": "नव",
  "earningsSection.mock.monthDec": "दिस",
  "earningsSection.mock.monthJan": "जन",
  "earningsSection.mock.monthFeb": "फ़र",
  "earningsSection.mock.monthMar": "मार्च",
  "earningsSection.mock.monthApr": "अप्रैल",
  "earningsSection.bullet1": "हर वीडियो पर बेस पे और व्यू बोनस की ट्रैकिंग",
  "earningsSection.bullet2": "UGC डील, समय या प्लेटफ़ॉर्म के हिसाब से फ़िल्टर करें",
  "earningsSection.bullet3": "जब चाहें अपनी कमाई CSV में एक्सपोर्ट करें",

  // ─── Solo 3: dashboard ──────────────────────────────────────────────────
  "dashboard.eyebrow": "डैशबोर्ड",
  "dashboard.headingLead": "आपका",
  "dashboard.headingAccent": "कमांड सेंटर",
  "dashboard.headingTail": "एक ही नज़र में",
  "dashboard.subhead":
    "देखें कि कितनी पोस्ट शेड्यूल हैं, आज कितनी लाइव हुईं, और कोई फ़ेल हुई तो वह भी, सब एक ही डैशबोर्ड से. लाइव आँकड़े, हाल की गतिविधि और काम के इनसाइट, बिना मेन्यू खंगाले.",
  "dashboard.bullet1": "शेड्यूल, पब्लिश और फ़ेल हुई पोस्ट की गिनती",
  "dashboard.bullet2": "हाल की पोस्ट गतिविधि, लाइव स्टेटस के साथ",
  "dashboard.bullet3": "फ़ेल होते ही अलर्ट, ताकि कुछ छूटे नहीं",
  "dashboard.mock.totalPosted": "कुल पोस्ट",
  "dashboard.mock.scheduled": "शेड्यूल",
  "dashboard.mock.totalViews": "कुल व्यूज़",
  "dashboard.mock.earnings": "कमाई",
  "dashboard.mock.thisWeek": "इस हफ़्ते",
  "dashboard.mock.failed": "फ़ेल",

  // ─── Solo 4: Google Drive auto-schedule ─────────────────────────────────
  "drive.eyebrow": "ऑटो शेड्यूल",
  "drive.headingLine1": "वीडियो Drive में डालिए,",
  "drive.headingLine2Lead": "बाकी सब",
  "drive.headingLine2Accent": "हम संभालेंगे",
  "drive.subhead":
    "किसी भी UGC डील से एक Google Drive फ़ोल्डर जोड़ दें. जब भी आप नया वीडियो डालेंगे, RippleUGC उसे अपने आप पहचानेगा, अपलोड करेगा और आपके अकाउंट पर शेड्यूल कर देगा, आपके रोज़ के पोस्टिंग टारगेट के हिसाब से समय फैलाकर.",
  "drive.bullet1": "हर 2 मिनट में नए वीडियो अपने आप पहचानता है",
  "drive.bullet2": "आपके रोज़ के पोस्ट टारगेट के हिसाब से स्मार्ट शेड्यूलिंग",
  "drive.bullet3":
    "फ़ाइल का नाम कैप्शन बनता है, साथ में UGC डील के डिफ़ॉल्ट हैशटैग",
  "drive.bullet4": "निजी और शेयर किए गए, दोनों Google Drive फ़ोल्डर चलते हैं",
  "drive.mock.connected": "जुड़ा हुआ",
  "drive.mock.slot": "{time} · अपने आप शेड्यूल",

  // ─── And more (carousel) ────────────────────────────────────────────────
  "more.eyebrow": "और भी बहुत कुछ",
  "more.headingLead": "बाकी",
  "more.headingAccent": "सब कुछ",
  "more.headingTail": "जो आपको चाहिए",
  "more.subhead": "दमदार टूल जो आपके कंटेंट वर्कफ़्लो को पूरा करते हैं.",

  "more.calendar.title": "विज़ुअल कंटेंट कैलेंडर",
  "more.calendar.desc":
    "अपना पूरा कंटेंट शेड्यूल एक नज़र में देखें. महीना, हफ़्ता या दिन का व्यू. समय बदलने के लिए ड्रैग एंड ड्रॉप.",
  "more.calendar.placeholder":
    "विज़ुअल कंटेंट कैलेंडर, महीने के व्यू में शेड्यूल की गई Instagram और TikTok पोस्ट दिखाता हुआ",
  "more.calendar.monthLabel": "अप्रैल 2026",
  "more.calendar.week": "हफ़्ता",
  "more.calendar.month": "महीना",

  "more.scraper.title": "वीडियो इंस्पिरेशन स्क्रैपर",
  "more.scraper.desc":
    "कॉम्पिटिटर अकाउंट स्क्रैप करके देखें कि क्या वायरल हो रहा है. व्यू, लाइक, एंगेजमेंट. पता करें कि क्या चलता है.",
  "more.scraper.placeholder":
    "वीडियो इंस्पिरेशन स्क्रैपर, कॉम्पिटिटर के TikTok और Instagram वीडियो व्यू और एंगेजमेंट के साथ दिखाता हुआ",
  "more.scraper.trending": "ट्रेंडिंग वीडियो",

  "more.library.title": "क्लाउड वीडियो लाइब्रेरी",
  "more.library.desc":
    "एक बार अपलोड करें, हमेशा इस्तेमाल करें. आपके सारे वीडियो सुरक्षित रखे रहते हैं, किसी भी अकाउंट पर शेड्यूल करने के लिए तैयार.",
  "more.library.placeholder":
    "क्लाउड वीडियो लाइब्रेरी, सोशल अकाउंट पर शेड्यूल के लिए तैयार अपलोड किए गए UGC वीडियो के साथ",
  "more.library.yourVideos": "आपके वीडियो",
  "more.library.fileCount": "{count} फ़ाइलें",

  "more.batch.title": "Google Drive से बैच अपलोड",
  "more.batch.desc":
    "Drive फ़ोल्डर का लिंक पेस्ट करें, सारे वीडियो स्कैन करें, और अपने आप फैले हुए समय के साथ एक साथ शेड्यूल कर दें.",
  "more.batch.placeholder":
    "Google Drive से बैच अपलोड, अपने आप फैले हुए शेड्यूल समय के साथ",
  "more.batch.mockTitle": "बैच अपलोड",
  "more.batch.uploadCta": "अपलोड और शेड्यूल करें ({count})",

  "more.inspiration.title": "इंस्पिरेशन लाइब्रेरी और रिसर्च एजेंट",
  "more.inspiration.desc":
    "ट्रेंडिंग वीडियो अपनी लाइब्रेरी में सेव करें और AI रिसर्च एजेंट से पूछें कि इस समय क्या चल रहा है: असली क्रिएटर से निकाले गए जीतने वाले फ़ॉर्मैट, हुक और निश.",
  "more.inspiration.placeholder":
    "सेव किए गए ट्रेंडिंग वीडियो की इंस्पिरेशन लाइब्रेरी, साथ में AI रिसर्च एजेंट बता रहा है कि क्या चल रहा है",
  "more.inspiration.aiBadge": "AI",
  "more.inspiration.agent": "रिसर्च एजेंट",
  "more.inspiration.views": "{count} व्यू",
  "more.inspiration.quote":
    "पहले 2 सेकंड का हुक और उसके साथ सवाल वाला कैप्शन, अभी आपकी निश में सबसे ज़्यादा सेव दिला रहा है.",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.headingLead": "असल में आप कितना",
  "pricing.headingAccent": "कमा रहे हैं",
  "pricing.flowSubhead":
    "आपके वीडियो, आपकी पे और आपके घंटों पर चार सवाल. न साइन अप, न पहले कुछ पढ़ना.",
  "pricing.costEyebrow": "और इसकी कीमत क्या है",
  "pricing.lockedHeading": "इसे देखने के लिए चारों सवाल पूरे करें.",
  "pricing.lockedCta": "मुझे सवालों पर ले चलें",
  "pricing.monthly": "मासिक",
  "pricing.yearly": "सालाना",
  "pricing.saveUpTo": "{percent}% तक बचाएँ",
  "pricing.toggleAria": "सालाना बिलिंग चालू या बंद करें",
  "pricing.trialCtaMax": "अपना फ़्री ट्रायल शुरू करें",
  "pricing.trialNoCard": "कार्ड की ज़रूरत नहीं.",
  "pricing.trialFinePrint":
    "{days} दिन तक फ़्री. जब चाहें बंद कर दें.",
  "pricing.badgeMostPopular": "सबसे लोकप्रिय",
  "pricing.badgePowerCreator": "पावर क्रिएटर",
  "pricing.ugcVideos": "UGC वीडियो",
  "pricing.perMonthUnit": "/माह",
  "pricing.perMonth": "${price}/माह",
  "pricing.yearlyBilling": "${total}/साल, सालाना बिल · {percent}% छूट",
  "pricing.billedMonthly": "हर महीने बिल",
  "pricing.priceExplainer":
    "{count} वीडियो से आपको कितना मिलता है, यह वीडियो की लिमिट नहीं है",
  "pricing.choose": "{plan} चुनें",

  // ─── Final CTA ──────────────────────────────────────────────────────────
  "finalCta.headingLead": "हाथ से पोस्ट करना बंद करने को",
  "finalCta.headingAccent": "तैयार हैं",
  "finalCta.subhead":
    "उन क्रिएटर के साथ जुड़ें जो RippleUGC से अपनी UGC कंटेंट पाइपलाइन ऑटोमेट कर रहे हैं.",
  "finalCta.button": "फ़्री में शुरू करें",
  "finalCta.fineprint": "क्रेडिट कार्ड की ज़रूरत नहीं · जब चाहें बंद करें",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "अपना UGC कंटेंट वर्कफ़्लो ऑटोमेट करें.",
  "footer.product": "प्रोडक्ट",
  "footer.features": "फ़ीचर",
  "footer.pricing": "कीमत",
  "footer.howItWorks": "यह कैसे काम करता है",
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
  "flow.question.posted": "महीने में कितने वीडियो आपके लिए पोस्ट हों?",
  "flow.hint.posted": "हर ब्रांड, हर प्लेटफ़ॉर्म, सब जोड़कर.",
  "flow.question.edited": "इनमें से कितने आपके लिए एडिट हों?",
  "flow.hint.edited":
    "कट्स, कैप्शन, साउंड, एक्सपोर्ट. यह काम आप नहीं करते, हमें सौंप देते हैं.",
  "flow.question.boosted":
    "कितने वीडियो वॉर्म अप करके आपके लिए पोस्ट किए जाएँ?",
  "flow.hint.boosted":
    "हमारी टीम असली फ़ोन पर आपके अकाउंट वॉर्म अप करती है, फिर आपके लिए पोस्ट करती है.",
  "flow.question.deals": "आप एक साथ कितनी UGC डील चलाते हैं?",
  "flow.hint.deals": "वे ब्रांड जिनके साथ अभी आपका कॉन्ट्रैक्ट है.",
  "flow.field.videos.suffix": "वीडियो / महीना",
  "flow.field.exact": "सटीक संख्या",

  "flow.plan.heading": "आपके महीने पर फिट बैठने वाला प्लान",
  "flow.plan.pick": "{plan} सही रहेगा.",
  "flow.plan.needPosts": "महीने में {posts} पोस्ट, दिन में {perDay}",
  "flow.plan.needEdits": "{edits} आपके लिए एडिट होंगे",
  "flow.plan.needBoosted": "{boosted} बूस्टेड, {deals} बूस्टेड डील में",
  "flow.plan.needDeals": "{deals} UGC डील",
  "flow.plan.needCredits": "महीने में {credits} क्रेडिट",
  "flow.plan.col.deals": "UGC डील",
  "flow.plan.col.posts": "दिन में पोस्ट",
  "flow.plan.col.boosted": "बूस्टेड डील",
  "flow.plan.col.editing": "आपके लिए एडिटिंग",
  "flow.plan.col.credits": "शामिल क्रेडिट",
  "flow.plan.unlimited": "अनलिमिटेड",
  "flow.plan.none": "इस प्लान में नहीं",
  "flow.plan.yes": "शामिल है",
  "flow.plan.recommended": "सुझाया गया",
  "flow.plan.fits": "आपका महीना कवर करता है",
  "flow.plan.doesNotFit": "आपका महीना कवर नहीं करता",
  "flow.plan.topUp":
    "आपके पास {short} क्रेडिट कम हैं. {pack} टॉप-अप {credits} जोड़ देता है और काम बन जाता है.",
  "flow.plan.assumption":
    "बूस्टेड डील का हिसाब आपके उन वीडियो के हिस्से से लगाया जाता है जिन्हें आप बूस्ट कराना चाहते हैं, और हर बूस्टेड पोस्ट की कीमत {platforms} प्लेटफ़ॉर्म पर लगाई जाती है.",

  "flow.reveal.withEyebrow": "Ripple के साथ आप {plan} पर जो कमाएँगे",
  "flow.reveal.delta": "हर महीने {amount} ज़्यादा",
  "flow.reveal.eyebrow": "आज आप जो कमाते हैं, Ripple से पहले",
  "flow.reveal.hoursLine":
    "यह वह पैसा है जो आप पहले से कमाते हैं, और इसमें आपके {hours} घंटे लगते हैं.",
  "flow.reveal.videosLine":
    "{days} दिनों में {videos} वीडियो, हर एक {minutes} मिनट का.",
  "flow.reveal.impossibleDay":
    "यह एक दिन में एक दिन से ज़्यादा के काम जितना है. अपने मिनट एक बार देख लें?",
  "flow.reveal.takes": "उन {total} मिनटों में से {saved} मिनट Ripple ले लेता है.",
  "flow.reveal.savingsHeading": "हर प्लान आपका कितना बचाता है",
  "flow.reveal.savingsRow": "हर महीने {hours} घंटे की बचत, यानी {amount}.",
  "flow.reveal.savingsWarmup":
    "साथ में करीब {minutes} मिनट का अकाउंट वॉर्म अप, जो आपको कभी लगाना ही नहीं पड़ता.",
  "flow.reveal.savingsTie":
    "जब तक आप दिन में {posts} से ज़्यादा पोस्ट नहीं करते, Max से कमाई Pro जितनी ही रहती है. उससे ऊपर Pro की सीमा आ जाती है और Max चलता रहता है.",
  "flow.reveal.seePlans": "देखें कि हर प्लान से आपको क्या मिलता है",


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
  "plan.tagline.lite":
    "ऑटो-पोस्टिंग और पूरी इंस्पिरेशन लाइब्रेरी. न क्रेडिट, न बूस्टेड UGC डील.",
  "plan.tagline.pro":
    "बूस्टेड UGC डील, साथ में हाथों-हाथ पोस्टिंग और एडिटिंग के लिए क्रेडिट.",
  "plan.tagline.max":
    "API पोस्टिंग की वह छत जो Pro पर पैसे से भी नहीं मिलती: दिन के 100.",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.
  "plan.inherit": "{plan} का सब कुछ, साथ में:",

  "plan.included.lite.0": "हर दिन {posts} वीडियो अपलोड",
  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.
  "plan.included.lite.1": "{deals} UGC डील",
  "plan.included.lite.2":
    "Instagram, TikTok, YouTube और Facebook पर ऑटो पोस्ट",
  "plan.included.lite.3": "हर दिन {refreshes} व्यू रिफ़्रेश",
  "plan.included.lite.4": "Google Drive से बैच इम्पोर्ट",
  "plan.included.lite.5": "वीडियो इंस्पिरेशन स्क्रैपर",

  "plan.included.pro.0": "हर दिन {posts} API पोस्ट, बिना क्रेडिट के",
  "plan.included.pro.1": "{deals} UGC डील, बूस्टेड या नॉर्मल",
  "plan.included.pro.2":
    "{boosted} बूस्टेड UGC डील शामिल, {deals} में से अधिकतम {ceiling} बूस्टेड हो सकती हैं",
  "plan.included.pro.3": "हर दिन {refreshes} व्यू रिफ़्रेश",
  "plan.included.pro.4":
    "प्रीमियम पोस्टिंग और एडिटिंग के लिए हर महीने {credits} क्रेडिट",
  "plan.included.pro.5": "Google Drive से बैच इम्पोर्ट",
  "plan.included.pro.6": "वीडियो इंस्पिरेशन स्क्रैपर",

  "plan.included.max.0": "हर दिन {posts} API पोस्ट, बिना क्रेडिट के",
  "plan.included.max.1": "बेहिसाब UGC डील, बूस्टेड या नॉर्मल",
  "plan.included.max.2":
    "{boosted} बूस्टेड UGC डील शामिल, उसके बाद जितनी चाहें जोड़ें",
  "plan.included.max.3": "हर दिन {refreshes} व्यू रिफ़्रेश",
  "plan.included.max.4":
    "प्रीमियम पोस्टिंग और एडिटिंग के लिए हर महीने {credits} क्रेडिट",
  "plan.included.max.5": "Google Drive से बैच इम्पोर्ट",
  "plan.included.max.6": "वीडियो इंस्पिरेशन स्क्रैपर",
  "plan.included.max.7": "AI रिसर्च एजेंट",
  "plan.included.max.8":
    "प्लानर की चार गुना लंबी रनवे: हर UGC डील पर 120 खुले स्लॉट, 30 नहीं",

  "plan.notIncludedLite.0": "वीडियो एडिटिंग (ऑटो-एडिटिंग और एडिटर रिक्वेस्ट)",
  "plan.notIncludedLite.1": "बूस्टेड UGC डील (आपके लिए वॉर्म अप और पोस्ट)",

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
} satisfies Namespace;
