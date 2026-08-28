/**
 * HINDI — the `jobs` namespace. A translation of `lib/i18n/en/jobs.ts`; the
 * English file stays the source of truth for which keys exist.
 *
 * Register: plain workplace Hindi, the way editors actually talk. English
 * loanwords in Devanagari (वीडियो, क्लिप, फ़ाइल, अपलोड, डाउनलोड, जॉब, राउंड)
 * are DELIBERATE, not laziness: an over-Sanskritised UI reads as foreign to the
 * people who use this all day.
 *
 * ⛔ Brand and platform names stay in Latin script: Ripple, Discord.
 * ⚠️ Every `{token}` is spelled exactly as in English. `interpolate()` leaves an
 * unmatched token visible on screen, so a typo here ships as literal `{coutn}`.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── components/editing/EditingJobsList.tsx ────────────────────────────────
  // `{step}` and `{steps}` arrive already formed in English from
  // lib/editing/jobs-list.ts, which is outside this group's files.
  "list.stepper.aria": "{step}. स्टेप: {steps}.",
  "list.row.noCampaign": "कोई कैंपेन नहीं",
  "list.row.unknownClient": "क्लाइंट पता नहीं",
  // Four keys rather than a suffixed "s": a plural is a whole word in Hindi.
  "list.row.assets.oneClipOneRef": "{clips} क्लिप · {refs} रेफ",
  "list.row.assets.oneClipManyRefs": "{clips} क्लिप · {refs} रेफ्स",
  "list.row.assets.manyClipsOneRef": "{clips} क्लिप्स · {refs} रेफ",
  "list.row.assets.manyClipsManyRefs": "{clips} क्लिप्स · {refs} रेफ्स",
  "list.row.open.aria": "{headline} खोलें",
  "list.row.showDetails.aria": "{headline} की डिटेल दिखाएँ",
  "list.error.title": "हम आपके एडिटिंग जॉब लोड नहीं कर पाए।",
  "list.error.retry": "फिर कोशिश करें",
  "list.loading": "आपके जॉब लोड हो रहे हैं",
  "list.filters.aria": "एडिटिंग जॉब फ़िल्टर करें",
  "list.sort.label": "क्रम",
  "list.summary.none": "अभी आप पर कुछ भी बाकी नहीं है।",
  "list.summary.singleJob": "{total} में से {yours} जॉब आप पर बाकी है।",
  "list.summary.oneOfMany": "{total} में से {yours} जॉब आप पर बाकी है।",
  "list.summary.manyOfMany": "{total} में से {yours} जॉब आप पर बाकी हैं।",
  "list.filterEmpty": "{filter} में कुछ नहीं है।",

  // ── components/editor/JobCountdown.tsx ─────────────────────────────────────
  "countdown.claim.unknown": "क्लेम विंडो पता नहीं",
  "countdown.deliver.inProgress": "चल रहा है",
  "countdown.claim.closed": "क्लेम विंडो बंद: यह अभी एक्सपायर होने वाला है",
  "countdown.deliver.pastDue": "समय निकल गया: यह वापस पूल में जाएगा",
  "countdown.claim.left": "क्लेम करने के लिए {duration} बचे",
  "countdown.deliver.left": "डिलीवर करने के लिए {duration}",

  // ── components/editor/EditorClipAssets.tsx: IN ────────────────────────────
  "assets.kind.video": "क्लिप",
  "assets.kind.image": "फ़ोटो",
  "assets.kind.audio": "साउंड",
  "assets.kind.other": "फ़ाइल",
  "assets.loading": "लोड हो रहा है",
  "assets.empty": "इसमें कोई एक्स्ट्रा फ़ाइल नहीं है। क्रिएटर ने सिर्फ़ वीडियो भेजा है।",
  "assets.meta": "{kind} · {size}",
  "assets.download": "डाउनलोड",
  "assets.download.aria": "{filename} डाउनलोड करें",
  "assets.linkUnavailable": "लिंक उपलब्ध नहीं",
  "assets.total.one": "{count} फ़ाइल · {size}",
  "assets.total.many": "{count} फ़ाइलें · {size}",

  // ── components/editor/EditorClipAssets.tsx: OUT ───────────────────────────
  "delivery.heading": "आपकी भेजी हुई फ़ाइलें",
  "delivery.empty": "अभी कुछ वापस नहीं भेजा गया। कट और उसके साथ की चीज़ें जोड़ें।",
  // A whole line per key: a trailing clause is not a separate sentence in Hindi.
  "delivery.round": "राउंड {round} · {size}",
  "delivery.round.unfinished": "राउंड {round} · {size} · पूरा नहीं हुआ",
  "delivery.remove.aria": "{filename} हटाएँ",
  "delivery.working": "चल रहा है",
  "delivery.busy.attaching": "जोड़ रहे हैं",
  "delivery.busy.removing": "हटा रहे हैं",
  "delivery.add": "डिलीवरी फ़ाइलें जोड़ें",
  "delivery.error.attach": "वे फ़ाइलें जोड़ी नहीं जा सकीं।",
  "delivery.error.remove": "वह फ़ाइल हटाई नहीं जा सकी।",

  // ── components/editing/EditorJobsView.tsx ─────────────────────────────────
  "view.discord.note": "पेमेंट के अनुरोध और बाकी सब कुछ Discord पर होता है।",
  "view.discord.cta": "अपना सेटअप पूरा करें",
  "view.action.start": "एडिटिंग शुरू करें",
  "view.action.pause": "रोकें",
  "view.action.resume": "फिर शुरू करें",
  "view.action.finish": "पूरा करें",
  "view.action.working": "चल रहा है",
  "view.action.error.notYours": "यह जॉब आपको नहीं दी गई है।",
  "view.action.error.failed": "यह नहीं हो पाया। फिर कोशिश करें।",
  "view.action.error.network": "नेटवर्क में दिक्कत। फिर कोशिश करें।",
  "view.load.error.status": "सर्वर ने {status} जवाब दिया।",
  "view.load.error.unknown": "कुछ गड़बड़ हो गई।",
  "view.title": "जॉब",
  "view.capacity": "{max} में से {active} एक्टिव जॉब",
  "view.assigned.heading": "आपको दी गई जॉब",
  "view.empty.title": "अभी कोई जॉब नहीं",
  "view.empty.body": "आपको दिया गया क्लाइंट का काम यहाँ आता है।",

  // ── components/editor/EditorJobAlertCard.tsx ──────────────────────────────
  "alert.headline.none": "अभी कोई ओपन जॉब नहीं है",
  "alert.headline.one": "मार्केटप्लेस में {count} ओपन जॉब",
  "alert.headline.many": "मार्केटप्लेस में {count} ओपन जॉब्स",
  "alert.detail.noneEmail":
    "क्लेम के लिए कुछ भी बाकी नहीं है। नई जॉब आने पर हम आपको ईमेल करेंगे।",
  "alert.detail.none": "क्लेम के लिए कुछ भी बाकी नहीं है।",
  "alert.detail.atCapacity":
    "आपके पास {max} में से {active} एक्टिव जॉब हैं, इसलिए एक डिलीवर करने तक आप नई जॉब नहीं ले सकते।",
  "alert.detail.race": "जो एडिटर पहले जॉब क्लेम करता है, जॉब उसी की होती है।",
  "alert.cta": "मार्केटप्लेस खोलें",
  "alert.email.toggle": "नई जॉब आने पर मुझे ईमेल करें",
} satisfies Namespace;
