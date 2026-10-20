/**
 * HINDI — the `earnings` namespace. A translation of
 * `lib/i18n/en/earnings.ts`; the English file stays the source of truth for
 * which keys exist.
 *
 * ⛔ Never translated, and so never touched here: Ripple, Wise / PayPal, Stripe,
 * Discord, the IRS, W-9, W-8BEN and W-8BEN-E, currency codes, money amounts and
 * file-format names.
 *
 * ⚠️ MONEY IS FORMATTED BY THE CALLER. `${amount}`, `${minimum}`, `${held}` and
 * friends carry their own symbol, so nothing here adds one or reorders a
 * figure; only the words around the token are Hindi.
 *
 * ⚠️ The `Error: ` prefix is CODE, not copy (EditorEarningsView colours its
 * banner by `startsWith("Error")`). It lives at the call site and is not a key,
 * so translating it is not possible from this file, which is the point.
 */
import type { Namespace } from "../catalogue";

export const earnings = {
  // ═══ THE BALANCE AND THE ASK (EditorEarningsView) ════════════════════════
  "withdraw.loading": "आपकी कमाई लोड हो रही है",
  "withdraw.loadFailed": "आपकी कमाई लोड नहीं हुई। फिर कोशिश करने के लिए रिफ़्रेश करें।",
  "withdraw.available.title": "निकालने के लिए उपलब्ध",
  // ⚠️ BOTH UNITS, ALWAYS: an editor earns credits but is paid dollars.
  "withdraw.available.rate": "{credits} क्रेडिट · 1 क्रेडिट = $1.00",
  "withdraw.minimum.shortfall": "कम से कम ${minimum}। ${shortfall} और चाहिए।",
  "withdraw.minimum.met": "${minimum} की न्यूनतम राशि से ऊपर।",
  "withdraw.amount.label": "कितना (क्रेडिट)",
  "withdraw.amount.hint.floor": "माँगने के लिए कम से कम ${minimum}।",
  "withdraw.amount.hint.range": "${minimum} से ${available} तक, ज़्यादा से ज़्यादा दो दशमलव।",
  "withdraw.cta": "${amount} माँगें",
  "withdraw.requesting": "माँगा जा रहा है",
  // ⛔ Never "your money is on its way": a person pays by hand, when they get to it.
  "withdraw.notInstant":
    "माँगने से पैसा नहीं भेजा जाता। कोई व्यक्ति आपके Wise / PayPal पर हाथ से पेमेंट करता है और उसे पूरा मार्क करता है।",
  "withdraw.banner.requested":
    "${amount} माँग लिया गया। Ripple से आपको पेमेंट करने के लिए कह दिया गया है। पेमेंट {masked} पर हाथ से की जाएगी, इसलिए यह तुरंत नहीं होती।",
  "withdraw.error.requestFailed": "वह अनुरोध भेजा नहीं जा सका",
  "withdraw.error.network": "नेटवर्क में दिक्कत, कुछ भी नहीं माँगा गया।",

  // ═══ THE ONE OPEN REQUEST ════════════════════════════════════════════════
  "withdraw.open.asked": "आपने ${amount} माँगे हैं।",
  "withdraw.open.requestedOn":
    "{date} को माँगा गया · {masked} पर जाएगा। पेमेंट हाथ से होती है, इसलिए तुरंत नहीं होती।",
  // The honest arithmetic: a dead button with no explanation reads as broken.
  "withdraw.open.held":
    "आपका बैलेंस अब भी ${available} है। इसमें से कुछ नहीं काटा गया है। इसी में से ${held} Ripple की मंज़ूरी और पेमेंट के इंतज़ार में है, और यह पेमेंट होने पर ही कटेगा। एक समय पर सिर्फ़ एक अनुरोध खुला रह सकता है: पेमेंट होते ही या रद्द होते ही आप बाकी माँग सकते हैं।",

  // ═══ THE LEDGER (EditorEarningsView) ═════════════════════════════════════
  "history.title": "निकासी की हिस्ट्री",
  "history.empty": "अभी तक कोई निकासी का अनुरोध नहीं।",
  // One WHOLE line per outcome: the date and the verb swap places in Hindi.
  "history.requestedOn": "{date} को माँगा गया",
  "history.requestedAndPaid": "{date} को माँगा गया · {settled} को हाथ से पेमेंट हुई",
  "history.requestedAndCancelled": "{date} को माँगा गया · {cancelled} को रद्द हुआ",
  "history.reason": "वजह: {reason}",

  // ═══ WHERE THE MONEY GOES (EditorPayoutDestinationCard) ══════════════════
  "payout.title": "पेमेंट कहाँ आएगी",
  "payout.change": "बदलें",
  "payout.method.label": "भुगतान का तरीका",
  "payout.email.label": "आपका {method} ईमेल",
  "payout.save": "सेव करें",
  "payout.saving": "सेव हो रहा है",
  "payout.cancel": "रद्द करें",
  // ⚠️ Both facts are load-bearing: the mask, and the typo warning.
  "payout.maskNote":
    "यह हमेशा आधा छिपा दिखाया जाता है, आपको भी। पेमेंट हाथ से भेजी जाती है, इसलिए एक टाइपो का मतलब है कि आपका पैसा किसी और को चला जाएगा।",
  "payout.banner.saved": "सेव हो गया। पेमेंट {masked} पर भेजी जाएगी।",
  "payout.error.saveFailed": "वह पता सेव नहीं हो सका",
  "payout.error.network": "नेटवर्क में दिक्कत, कुछ भी सेव नहीं हुआ।",

  // ═══ THE TAX CERTIFICATE (EditorTaxFormCard) ═════════════════════════════
  "tax.title": "आपका टैक्स फ़ॉर्म",
  "tax.loadFailed": "आपके टैक्स फ़ॉर्म का स्टेटस लोड नहीं हुआ। फिर कोशिश करने के लिए रिफ़्रेश करें।",
  "tax.status.onFile": "{label} फ़ाइल पर है",
  "tax.status.onFileSince": "{label} {date} से फ़ाइल पर है",
  "tax.status.none":
    "अभी कोई फ़ॉर्म फ़ाइल पर नहीं है। आप कमाते रह सकते हैं, पर तब तक पैसे निकालना बंद रहेगा।",
  "tax.status.mismatch":
    "इसे भरने के बाद आपने US-व्यक्ति वाले सवाल का जवाब बदल दिया है। कृपया वह फ़ॉर्म अपलोड करें जो आपके नए जवाब से मेल खाता हो। पहले हो चुकी पेमेंट के लिए पुराना फ़ॉर्म फ़ाइल पर ही रहेगा।",
  // ⚠️ WHY, BEFORE WHAT. An editor in Mumbai asked for an IRS form reasonably
  // reads it as "you want me to pay US tax". Every clause answers that.
  "tax.why":
    "आपकी पहली पेमेंट से पहले एक साइन किया हुआ फ़ॉर्म फ़ाइल पर होना ज़रूरी है, बाद में नहीं। US के बाहर वह फ़ॉर्म W-8BEN है: यह बताता है कि आप US व्यक्ति नहीं हैं, यह कभी IRS को नहीं भेजा जाता, और Ripple बस इसे अपने पास रखता है।",
  "tax.needDestination":
    "पहले अपना Wise / PayPal ईमेल जोड़ें: टैक्स का सवाल पेमेंट कहाँ आएगी, यह तय करने का ही हिस्सा है।",
  "tax.usPerson.question": "क्या आप US व्यक्ति हैं?",
  "tax.usPerson.hint": "(US नागरिक, US निवासी, या US कंपनी)",
  "tax.usPerson.yes": "US व्यक्ति",
  "tax.usPerson.no": "US व्यक्ति नहीं",
  "tax.step1.title": "1 · खाली फ़ॉर्म लें और उस पर साइन करें",
  "tax.form.blankLink": "फ़ॉर्म {label} (PDF, IRS से)",
  "tax.form.instructions": "निर्देश",
  // ⛔ Ripple hosts no blank form and says so.
  "tax.form.irsNote":
    "ये IRS की अपनी वेबसाइट खोलते हैं। Ripple टैक्स फ़ॉर्म न तो रखता है न भरता है, और टैक्स की सलाह नहीं दे सकता।",
  "tax.step2.title": "2 · अपनी साइन की हुई कॉपी अपलोड करें",
  "tax.form.filing": "मैं {label} भर रहा हूँ",
  "tax.upload.label": "अपना साइन किया हुआ टैक्स फ़ॉर्म अपलोड करें",
  // ⚠️ The formats and the privacy rule, beside the control they apply to.
  "tax.upload.note":
    "एक PDF, या साइन किए हुए पेज की साफ़ फ़ोटो (JPEG, PNG या HEIC)। Ripple इसे आपको वापस नहीं दिखाता: सिर्फ़ स्टाफ़ इसे खोल सकता है, हर बार खोलने का रिकॉर्ड रहता है, और नया अपलोड करने पर पुराना बदल जाता है।",
  "tax.working": "चल रहा है",
  "tax.workingEllipsis": "चल रहा है…",
  "tax.banner.received":
    "मिल गया। आपका साइन किया हुआ फ़ॉर्म फ़ाइल पर है। न्यूनतम राशि पार करते ही आप पैसे निकालने का अनुरोध कर सकते हैं।",
  "tax.error.answerFailed": "वह जवाब सेव नहीं हो सका",
  "tax.error.uploadStartFailed": "वह अपलोड शुरू नहीं हो सका",
  "tax.error.uploadFailed": "अपलोड पूरा नहीं हुआ। फिर कोशिश करें।",
  "tax.error.saveFormFailed": "वह फ़ॉर्म सेव नहीं हो सका",
  "tax.error.networkSave": "नेटवर्क में दिक्कत, कुछ भी सेव नहीं हुआ।",
  "tax.error.networkUpload": "नेटवर्क में दिक्कत, कुछ भी अपलोड नहीं हुआ।",

  // ═══ THE MONTH OF PAY (EditorEarningsCalendar) ═══════════════════════════
  "calendar.loading": "कमाई का कैलेंडर लोड हो रहा है",
  "calendar.loadFailed": "आपकी कमाई का कैलेंडर लोड नहीं हुआ",

  // ═══ BEING STAFFED (EditorManager — ALSO the org leader's team page) ═════
  "staff.title": "वीडियो एडिटर",
  "staff.blurb":
    "एक एडिटर को न्योता दें और वे स्टूडेंट असाइन करें जिनके एडिटिंग वीडियो पर वे काम करेंगे। एडिटर को सिर्फ़ अपने असाइन किए हुए स्टूडेंट के वीडियो एडिटिंग फेज़ में दिखते हैं, पैसे कभी नहीं।",
  "staff.assignments.title": "स्टूडेंट असाइनमेंट",
  "staff.invite.title": "एक एडिटर को न्योता दें",
  "staff.invite.namePlaceholder": "नाम (ज़रूरी नहीं)",
  "staff.invite.cta": "न्योता भेजें",
  "staff.preferences.title": "स्टूडेंट की एडिटर पसंद",
  "staff.preferences.blurb":
    "पुरानी सेव की हुई पसंद (अगर कोई हो)। एडिटर लीडर असाइन करते हैं, क्रिएटर उन्हें नहीं चुनते।",
  "staff.preferences.unknownEditor": "एडिटर पता नहीं",
  "staff.empty.rosterTab": "अभी कोई एडिटर नहीं। शुरू करने के लिए Roster टैब पर एक को न्योता दें।",
  "staff.empty.above": "अभी कोई एडिटर नहीं। शुरू करने के लिए ऊपर एक को न्योता दें।",
  // TWO KEYS, ONE TERNARY AT THE CALL SITE. See lib/i18n/catalogue.ts.
  "staff.editor.studentCount.one": "{count} स्टूडेंट",
  "staff.editor.studentCount.many": "{count} स्टूडेंट्स",
  "staff.editor.noStudents": "कोई स्टूडेंट असाइन नहीं है।",
  "staff.editor.unassign": "स्टूडेंट हटाएँ",
  "staff.editor.assignPlaceholder": "एक स्टूडेंट असाइन करें…",
  "staff.error.loadFailed": "लोड नहीं हो सका ({status})",
  "staff.error.generic": "कुछ गड़बड़ हो गई",
  "staff.error.inviteFailed": "एडिटर को न्योता नहीं भेजा जा सका",
  "staff.error.assignFailed": "असाइन नहीं हो सका",
  "staff.error.unassignFailed": "हटाया नहीं जा सका",

  // ═══ /editor/assignments ═════════════════════════════════════════════════
  "assignments.title": "स्टूडेंट असाइनमेंट",
  "assignments.blurb": "अपनी टीम के एडिटर को क्रिएटर असाइन करें।",
  // ── The month grid, its stats and the two tabs ───────────────────────────
  "calendar.title": "कमाई का कैलेंडर",
  "calendar.subtitle": "हर दिन की जमा कमाई · {month}",
  "calendar.error.loadFailed": "कैलेंडर लोड नहीं हुआ",
  "calendar.tabs.ariaLabel": "कमाई का व्यू",
  "calendar.tab.calendar": "कैलेंडर",
  "calendar.tab.overTime": "समय के साथ",
  "calendar.pager.ariaLabel": "महीना",
  "calendar.pager.prev": "पिछला महीना",
  "calendar.pager.next": "अगला महीना",
  // ⚠️ THE `$0` IS AN EXAMPLE, NOT AN AMOUNT: it is the figure we refuse to
  // print for a day nobody measured, so it stays inside the sentence.
  "calendar.legend":
    "पेमेंट वाले दिनों पर पैसे वाला रंग होता है। आज पर मुख्य रिंग होती है। जिस दिन का आँकड़ा नहीं है, वहाँ एक डैश दिखता है, $0 नहीं।",
  // The narrow weekday initials, CLDR's hi forms: Sunday first.
  "calendar.weekday.sun": "र",
  "calendar.weekday.mon": "सो",
  "calendar.weekday.tue": "मं",
  "calendar.weekday.wed": "बु",
  "calendar.weekday.thu": "गु",
  "calendar.weekday.fri": "शु",
  "calendar.weekday.sat": "श",
  "calendar.dayCount.jobs": "{count} जॉब",
  "calendar.dayCount.posts": "{count} पोस्ट",
  "calendar.stat.lostThisMonth": "इस महीने गँवाए",
  "calendar.stat.lostIn": "{month} में गँवाए",
  "calendar.day.lostCue": "गँवाए",
  "calendar.day.lossAria": "{amount} गँवाए",
  "calendar.nudge.today": "आज {count} और पोस्ट करें, वरना {amount} गँवाएँगे",
  "calendar.loss.estimate": "हर डील पर आपकी प्रति वीडियो औसत कमाई से अनुमानित। इतिहास न हो तो डील की शर्तें, आपकी दूसरी डील या Ripple का औसत लिया जाता है।",
  "calendar.stat.jobsToday": "आज की जॉब",
  "calendar.stat.postsToday": "आज प्रकाशित",
  "calendar.stat.viewsToday": "आज के व्यूज़",
  "calendar.stat.avgPerJob": "औसत / जॉब",
  "calendar.stat.avgPerVideo": "औसत / वीडियो",
  "calendar.projected.label": "अनुमानित आय",
  "calendar.projected.hint": "अगर आप रोज़ के लक्ष्य पूरे करें",
  "calendar.projected.hintPast": "{month} कितना दे सकता था",
  "calendar.earned.label": "अब तक की कमाई",
  "calendar.earned.hint": "इस महीने अब तक कमाया",
  "calendar.earned.hintPast": "{month} में कमाया",
  "calendar.bestDay.label": "सबसे अच्छा दिन",
  "calendar.bestDay.empty": "अभी पेमेंट वाला कोई दिन नहीं",
  "calendar.bestWeek.label": "सबसे अच्छा हफ़्ता",
  "calendar.bestWeek.hint": "लगातार सबसे अच्छे 7 दिन",
  "calendar.bestWeek.empty": "अभी 7 दिन का कोई दौर नहीं",
  "calendar.bestWeek.range": "{start} से {end} तक",
  "calendar.byDeal.title": "{month} में UGC डील के हिसाब से",
  "calendar.byDeal.empty": "किसी डील से कमाई नहीं।",
  "calendar.overTime.title": "समय के साथ कमाई",
  "calendar.overTime.subtitle": "हफ़्ते की कमाई",
  "calendar.overTime.empty": "इस दायरे में कोई कमाई नहीं",
  "calendar.overTime.emptyHint": "पुरानी पोस्ट तक पहुँचने के लिए दायरा बढ़ाएँ।",

  // ═══ ADDED 2026-08-28 — see the note in this locale's workspace.ts. ═══════

  "withdraw.status.REQUESTED": "लंबित",
  "withdraw.status.SETTLED": "भुगतान हो गया",
  "withdraw.status.CANCELLED": "रद्द",
  "tax.who.W9": "एक US person (US नागरिक, निवासी, या US में बनी संस्था)।",
  "tax.who.W8BEN": "ऐसा व्यक्ति जो US person नहीं है।",
  "tax.who.W8BENE": "ऐसी कंपनी या अन्य संस्था जो US person नहीं है।",

  "orgCharge.title": "संगठन का शुल्क",
  "orgCharge.blurb":
    "संगठन के काम के लिए Ripple आपको क्रेडिट नहीं देता। एक डिफ़ॉल्ट दर सेट करें, फिर जिस वीडियो में मेहनत कम या ज़्यादा हो उसे बदलें। कुल हर वीडियो की अपनी दर से बनता है।",
  "orgCharge.creditsPerVideo": "डिफ़ॉल्ट क्रेडिट",
  "orgCharge.usdPerVideo": "डिफ़ॉल्ट USD",
  "orgCharge.save": "दरें सहेजें",
  "orgCharge.saving": "सहेजा जा रहा है",
  "orgCharge.saved":
    "सहेज लिया। ये दरें इस बात का हिसाब लगाने के लिए हैं कि संगठन कितना देता है। Ripple यह रकम नहीं देता।",
  "orgCharge.error.saveFailed": "वे दरें सहेजी नहीं जा सकीं",
  "orgCharge.error.network": "नेटवर्क में दिक्कत, कुछ भी नहीं सहेजा गया।",
  "orgCharge.creator": "क्रिएटर",
  "orgCharge.videos": "एडिट किए गए वीडियो",
  "orgCharge.creditsDue": "क्रेडिट",
  "orgCharge.usdDue": "USD",
  "orgCharge.emptyCreators": "इस संगठन के लिए अभी कोई पूरा वीडियो नहीं है।",
  "orgCharge.totals": "कुल",
  "orgCharge.rateHint": "1 क्रेडिट = $1.00. डिफ़ॉल्ट हर पूरे वीडियो पर लगता है, जब तक आप उस वीडियो पर अलग दर न सेट करें।",


  "orgCharge.defaultTitle": "डिफ़ॉल्ट प्रति वीडियो",
  "orgCharge.perVideoTitle": "हर वीडियो",
  "orgCharge.perVideoHint":
    "कम मेहनत वाला वीडियो डिफ़ॉल्ट से सस्ता हो सकता है। अलग दर चाहिए तभी पंक्ति बदलें।",
  "orgCharge.useDefault": "डिफ़ॉल्ट लगाएँ",
  "orgCharge.saveVideo": "सहेजें",
  "orgCharge.videoSaved":
    "उस वीडियो की दर सहेज ली। Ripple यह रकम नहीं देता।",
  "orgCharge.usesDefault": "डिफ़ॉल्ट",
  "orgCharge.customRate": "अलग",

} satisfies Namespace;
