/**
 * HINDI — the `marketplace` namespace. A translation of
 * `lib/i18n/en/marketplace.ts`; the English file stays the source of truth for
 * which keys exist.
 *
 * ⛔ Brand, platform and software names stay in Latin script: Ripple, Discord,
 * PayPal, Instagram, TikTok, YouTube, Drive, CapCut, Premiere Pro, After
 * Effects, DaVinci Resolve, Final Cut Pro. MP4 and MOV are container format
 * names, not words, so they never move either.
 *
 * ⚠️ `{pay}` arrives ALREADY FORMATTED with its currency symbol ("$4"), and
 * `{duration}` / `{date}` are formatted by the caller. Nothing here adds a
 * symbol or reformats a number: only the words around the token are translated.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {
  sendCreditPrice: "एडिटर को भेजने पर {credits} क्रेडिट लगते हैं। सिर्फ़ योजना बनाना मुफ़्त है।",
  sendCreditPriceOne: "एडिटर को भेजने पर {credits} क्रेडिट लगते हैं। सिर्फ़ योजना बनाना मुफ़्त है।",
  "creatorRequest.back": "एडिटिंग पर वापस जाएँ",
  "creatorRequest.title": "एडिटर अनुरोध",
  "creatorRequest.loading": "आपका अनुरोध लोड हो रहा है…",
  "creatorRequest.retry": "फिर कोशिश करें",
  "creatorRequest.notes": "आपके मूल नोट्स",
  "creatorRequest.reference": "रेफ़रेंस वीडियो",
  "creatorRequest.referenceMissing": "मूल रेफ़रेंस लिंक उपलब्ध नहीं है।",
  "creatorRequest.referenceOpen": "रेफ़रेंस वीडियो खोलें",
  "creatorRequest.finished": "पूरा हुआ एडिट",
  "creatorRequest.openFinished": "पूरा हुआ वीडियो खोलें",
  "creatorRequest.deliveredVideos.one": "{count} तैयार वीडियो डिलीवर हुआ",
  "creatorRequest.deliveredVideos.many": "{count} तैयार वीडियो डिलीवर हुए",
  "creatorRequest.finishedVideo": "तैयार वीडियो {count}",
  "creatorRequest.downloadVideo": "वीडियो {count} डाउनलोड करें",
  "creatorRequest.previewDownload": "देखें / डाउनलोड करें",
  "creatorRequest.viewPlanner": "प्लानर में देखें",
  "creatorRequest.addPlanner": "प्लानर में जोड़ें",
  "creatorRequest.deal": "आपके तैयार वीडियो के लिए UGC Deal",
  "creatorRequest.chooseDeal": "UGC Deal चुनें",
  "creatorRequest.planner": "प्लानर में खोलें",
  "creatorRequest.listError": "आपके अन्य एडिटर अनुरोध लोड नहीं हो सके।",
  "creatorRequest.listTitle": "अन्य एडिटर अनुरोध",
  "creatorRequest.listHelp": "अपने मूल नोट्स और तैयार एडिट देखने के लिए अनुरोध खोलें।",
  "creatorRequest.listLimit": "यहाँ आपके 100 नवीनतम अनुरोध दिख रहे हैं। पुराने अनुरोधों के लिंक से उनके विवरण अब भी खुलेंगे।",
  "creatorRequest.loadError": "यह एडिटर अनुरोध लोड नहीं हो सका।",
  "creatorRequest.actionError": "यह कार्रवाई पूरी नहीं हो सकी।",
  "creatorRequest.deliveryError": "तैयार वीडियो नहीं खुल सका।",
  "creatorRequest.AVAILABLE": "एडिटर का इंतज़ार है",
  "creatorRequest.CLAIMED": "एडिटर काम कर रहा है",
  "creatorRequest.DELIVERED": "डिलीवर हो गया",
  "creatorRequest.TIMED_OUT_UNCLAIMED": "रिफ़ंड हुआ: किसी ने नहीं लिया",
  "creatorRequest.TIMED_OUT_UNDELIVERED": "रिफ़ंड हुआ: एडिटर ने डिलीवर नहीं किया",
  "creatorRequest.WITHDRAWN": "वापस लिया गया",
  "creatorRequest.CANCELLED": "रद्द किया गया",

  "translation.label": "अनुवादित",
  "translation.viewOriginal": "मूल देखें",
  "translation.viewTranslation": "अनुवाद देखें",
  "translation.unavailable": "मूल पाठ दिखाया जा रहा है। अनुवाद उपलब्ध नहीं है।",
  "translation.retry": "फिर से अनुवाद करें",

  // ── The board shell ──────────────────────────────────────────────────────
  "board.title": "एडिटिंग मार्केटप्लेस",
  "board.description":
    "यहाँ की हर रिक्वेस्ट आपके स्कोप के सभी एडिटर के लिए खुली है। जो एडिटर पहले जॉब क्लेम करता है, जॉब उसी की होती है। फिर तैयार कट यहीं अपलोड करके डिलीवर करें।",
  "board.openJobs.title": "ओपन जॉब",
  "board.openJobs.emptyTitle": "अभी कोई ओपन जॉब नहीं है",
  "board.openJobs.emptyText":
    "जैसे ही कोई क्रिएटर नई रिक्वेस्ट भेजता है, वह यहाँ दिखती है, और जो एडिटर पहले क्लेम करता है जॉब उसी की होती है।",
  "board.lapsed.title": "पिछले 7 दिनों में छूटी हुई",
  "board.lapsed.subtitle":
    "वे जॉब जो पूल पूरी नहीं कर पाया। यहाँ दो अलग बातें होती हैं, और दोनों एक जैसी दिक्कत नहीं हैं।",

  // ── Q15 scope: where this editor may work, and who changes that ──────────
  "scope.none": "मार्केटप्लेस का एक्सेस नहीं",
  "scope.global": "पूरे Ripple के लिए एडिटिंग",
  "scope.brand": "आपके ब्रांड के लिए एडिटिंग",
  "scope.inactive.title": "आप अभी एडिटिंग मार्केटप्लेस में नहीं हैं",
  "scope.inactive.body":
    "मार्केटप्लेस का एक्सेस Ripple का एडमिन देता है, इसे यहाँ से नहीं माँगा जाता। आपका चल रहा प्रति-क्रिएटर एडिटिंग काम इससे नहीं बदलता। सिर्फ़ साझा रिक्वेस्ट पूल पर रोक है।",

  // ── The 6-job cap, always on screen ──────────────────────────────────────
  "capacity.count": "{max} में से {active} एक्टिव जॉब",
  "capacity.atLimit":
    "आप {max} एक्टिव जॉब की लिमिट पर हैं। स्लॉट खाली करने के लिए एक डिलीवर करें: ओपन जॉब पूल में रहती हैं, पर कोई दूसरा एडिटर उन्हें पहले क्लेम कर सकता है।",
  "capacity.headroom.one":
    "आप {remaining} और जॉब क्लेम कर सकते हैं। डिलीवर हो चुकी जॉब नहीं गिनी जातीं: कट वापस देते ही स्लॉट खाली हो जाता है।",
  "capacity.headroom.many":
    "आप {remaining} और जॉब क्लेम कर सकते हैं। डिलीवर हो चुकी जॉब नहीं गिनी जातीं: कट वापस देते ही स्लॉट खाली हो जाता है।",

  // ── The job heading and its creator byline ───────────────────────────────
  "request.untitled": "बिना नाम की एडिट रिक्वेस्ट",
  "request.anonymousCreator": "एक Ripple क्रिएटर",
  "request.ingredients.one": "{count} चीज़",
  "request.ingredients.many": "{count} चीज़ें",
  "request.ingredients.none": "कोई चीज़ नहीं जोड़ी गई",
  "request.finishedVideos.one": "{count} तैयार वीडियो",
  "request.finishedVideos.many": "{count} तैयार वीडियो",
  "request.ripplePayEstimate": "Ripple द्वारा भुगतान वाले काम के लिए: {credits} क्रेडिट",
  "request.payEarned": "{credits} क्रेडिट अर्जित",

  // ── The reference video ──────────────────────────────────────────────────
  "reference.title": "रेफरेंस वीडियो",
  "reference.titleForPlatform": "{platform} रेफरेंस वीडियो",
  "reference.openAria": "{title} खोलें",

  // ── The creator's post time ──────────────────────────────────────────────
  "schedule.none": "पोस्ट का समय अभी तय नहीं",
  "schedule.posts": "पोस्ट होगा",
  "schedule.passed": "समय निकल गया, पोस्ट रोका गया",
  "schedule.beatThis": "इससे पहले करें, डेडलाइन से नहीं",
  "schedule.in": "{duration} में",

  // ── The pool card ────────────────────────────────────────────────────────
  "pool.reoffered": "वापस पूल में: पिछला एडिटर डिलीवर नहीं कर पाया",
  "job.openCta": "देखें और ब्रीफ पढ़ें",

  // ── Claiming, and its three outcomes ─────────────────────────────────────
  "claim.cta": "यह जॉब क्लेम करें",
  "claim.busy": "क्लेम हो रहा है…",
  "claim.atLimitTitle": "आप {max} एक्टिव जॉब की अपनी लिमिट पर हैं।",
  "claim.holding":
    "आपके पास {max} में से {active} एक्टिव जॉब हैं। इसे क्लेम करने के लिए एक डिलीवर करें।",
  "claim.refusedCap":
    "आप {max} एक्टिव जॉब की अपनी लिमिट पर हैं। यह जॉब पूल में ही है, जब आपका स्लॉट खाली हो तब ले लें।",
  "claim.lost": "इसे किसी दूसरे एडिटर ने पहले क्लेम कर लिया।",
  "claim.failed": "यह जॉब क्लेम नहीं हो सकी।",

  // ── /editor/queue's marketplace section ──────────────────────────────────
  "claimed.heading": "मार्केटप्लेस जॉब",
  "claimed.deadlineNote":
    "डेडलाइन चूकने पर क्रिएटर तय करेगा: काम किसी दूसरे एडिटर के लिए फिर से खोले या उसे रद्द करे और अपने क्रेडिट वापस ले। दोनों ही स्थितियों में आपको उस काम का भुगतान नहीं मिलेगा।",
  "claimed.empty": "आपने अभी तक कोई मार्केटप्लेस जॉब क्लेम नहीं की है।",
  "claimed.emptyLink": "ओपन पूल देखें",
  "claimed.handBack": "वापस करें",
  "claimed.deliverCta": "कट डिलीवर करें",

  // ── The brief, in the slide-out ──────────────────────────────────────────
  "slideout.untitled": "एडिट रिक्वेस्ट",
  "slideout.caption": "कैप्शन",
  "brief.heading": "क्रिएटर ने क्या माँगा है",
  "brief.round": "राउंड {count}",
  "brief.revisionNote": "इस बार क्या बदलना है",

  // ── The creator's material ───────────────────────────────────────────────
  "assets.none": "कोई मटीरियल नहीं जोड़ा गया",
  "assets.heading.one": "क्रिएटर का मटीरियल · {count} फ़ाइल",
  "assets.heading.many": "क्रिएटर का मटीरियल · {count} फ़ाइलें",
  "assets.loading": "लोड हो रहा है",
  "assets.download": "डाउनलोड",
  "assets.downloadAll": "सभी {count} डाउनलोड करें",
  "assets.outputTitle": "तैयार वीडियो {count}",
  "assets.sharedMaterial": "साझा सामग्री",
  "assets.unavailable": "उपलब्ध नहीं",
  "assets.forbidden": "वे फ़ाइलें आपके लिए उपलब्ध नहीं हैं।",
  "assets.loadFailed": "फ़ाइलों की लिस्ट लोड नहीं हुई। फिर कोशिश करें।",

  // ── Delivering the finished cut ──────────────────────────────────────────
  "deliver.heading": "तैयार कट डिलीवर करें",
  "deliver.multiIntro": "इस काम के लिए {count} तैयार वीडियो अपलोड करें। कच्चे क्लिप सामग्री हैं, तैयार वीडियो नहीं।",
  "deliver.multiSlot": "तैयार वीडियो {count}",
  "deliver.keepPrevious": "पिछला कट रखें",
  "deliver.multiNotePlaceholder": "क्रिएटर के लिए नोट (वैकल्पिक)",
  "deliver.multiUploading": "तैयार वीडियो अपलोड हो रहे हैं · {progress}%",
  "deliver.cancelUpload": "अपलोड रद्द करें",
  "deliver.multiCta": "{count} तैयार वीडियो डिलीवर करें",
  "deliver.dropzone": "तैयार कट यहाँ छोड़ें, या फ़ाइल चुनें",
  "deliver.formats": "MP4, MOV या कोई भी वीडियो फ़ाइल",
  "deliver.notePlaceholder":
    "क्रिएटर के लिए नोट, अगर हो (वर्जन, हुक की पसंद…)",
  "deliver.progressAria": "डिलीवरी अपलोड की प्रोग्रेस",
  "deliver.cancelAria": "अपलोड रद्द करें",
  "deliver.cta": "डिलीवर करें",
  "deliver.done": "डिलीवर हो गया। क्रिएटर को बता दिया गया है।",
  "deliver.failed": "यह जॉब डिलीवर नहीं हो सकी।",

  // ── The terminal, delivered section ──────────────────────────────────────
  "delivered.heading": "आपके डिलीवर किए हुए",
  "delivered.lede":
    "वे तैयार कट जो आपने वापस दिए। डिलीवर हो चुकी जॉब आपकी एक्टिव-जॉब लिमिट में नहीं गिनी जातीं: कट वापस देते ही स्लॉट खाली हो जाता है। क्रिएटर के पोस्ट करने के बाद कोई भी खोलकर देखें कि वह कैसा चला।",
  "delivered.badge": "डिलीवर हुआ",
  "delivered.on": "{date} को डिलीवर हुआ",
  "delivered.yourNote": "आपका नोट:",
  "delivered.seePerformance": "परफ़ॉर्मेंस देखें",

  // ── Q17: how the delivered cut did ───────────────────────────────────────
  "performance.heading": "परफ़ॉर्मेंस",
  "performance.checking": "देख रहे हैं कि यह पोस्ट हुआ है या नहीं…",
  "performance.failed": "इस जॉब की परफ़ॉर्मेंस लोड नहीं हुई।",
  "performance.notPosted":
    "डिलीवर हो गया। क्रिएटर ने इसे अभी पोस्ट नहीं किया है। उनके पब्लिश करते ही परफ़ॉर्मेंस यहाँ दिखेगी।",
  "performance.noPost":
    "इस डिलीवरी को कभी पोस्ट के लिए शेड्यूल नहीं किया गया, इसलिए अभी बताने को कुछ नहीं है।",

  // ── Q14: the two timeout outcomes, kept apart ────────────────────────────
  "lapse.claimTimeout.label": "एक्सपायर: किसी ने क्लेम नहीं किया",
  "lapse.claimTimeout.note":
    "यह पूल में तब तक पड़ी रही जब तक इसकी क्लेम विंडो खत्म नहीं हो गई। किसी एडिटर ने इसे नहीं लिया, और क्रिएटर को रिफंड मिल गया।",
  "lapse.deliveryTimeout.label": "छूट गई: क्लेम हुई, डिलीवर नहीं हुई",
  "lapse.deliveryTimeout.note.mine":
    "आपने इसे क्लेम किया था और वापस आने से पहले डिलीवरी विंडो खत्म हो गई। यह रद्द हो गई और क्रिएटर को रिफंड मिल गया।",
  "lapse.deliveryTimeout.note.other":
    "एक एडिटर ने इसे क्लेम किया था और डिलीवरी विंडो खत्म हो गई। यह रद्द हो गई और क्रिएटर को रिफंड मिल गया।",
  "lapse.fallback.label": "रद्द",
  "lapse.fallback.note": "यह रिक्वेस्ट रद्द कर दी गई थी।",
  "lapse.yourClaim": "यह आपका क्लेम था।",

  // ── Handing a job back, and flagging one ─────────────────────────────────
  "issue.untitled": "बिना नाम की रिक्वेस्ट",
  "issue.why": "क्यों?",
  "issue.note.required": "बताएँ क्या हुआ (ज़रूरी)",
  "issue.note.optional": "कुछ और जोड़ना है? (ज़रूरी नहीं)",
  "issue.cancel": "रद्द करें",
  "issue.release.title": "यह जॉब वापस करनी है?",
  "issue.release.lede":
    "यह किसी दूसरे एडिटर के लिए वापस ओपन पूल में चली जाएगी, और आपका एक एक्टिव स्लॉट खाली हो जाएगा। इस जॉब की {pay} पेमेंट आपको नहीं मिलेगी।",
  "issue.release.confirm": "वापस कर दें",
  "issue.release.failure": "वह जॉब वापस नहीं की जा सकी।",
  "issue.release.toast": "जॉब वापस कर दी गई। आपने {pay} पेमेंट छोड़ दी।",
  "issue.release.toastWithSlots":
    "जॉब वापस कर दी गई। आपने {pay} पेमेंट छोड़ दी। अब आप {max} में से {active} जॉब पर हैं।",
  "issue.escalate.title": "इस रिक्वेस्ट को फ़्लैग करें",
  "issue.escalate.lede":
    "जॉब में कुछ नहीं बदलता: इससे Ripple की टीम को देखने के लिए कहा जाता है। इस पर काम करते रहें, या अलग से वापस कर दें।",
  "issue.escalate.confirm": "समीक्षा के लिए फ़्लैग करें",
  "issue.escalate.failure": "वह रिक्वेस्ट फ़्लैग नहीं की जा सकी।",
  "issue.escalate.toast":
    "समीक्षा के लिए फ़्लैग कर दिया। हम देखकर आपको बताएँगे।",

  // ── The transport half (EditorMarketplaceView) ───────────────────────────
  "view.loadFailed": "मार्केटप्लेस लोड नहीं हुआ। थोड़ी देर बाद फिर कोशिश करें।",
  "view.networkError": "नेटवर्क में दिक्कत। कृपया फिर कोशिश करें।",
  "view.presignFailed": "अपलोड तैयार नहीं हो सका।",
  "view.uploadFailed": "अपलोड पूरा नहीं हुआ। फिर कोशिश करें।",
  // ── Loading, and the delivery upload's live states ───────────────────────
  "board.loading": "मार्केटप्लेस लोड हो रहा है",
  "claimed.loading": "आपकी मार्केटप्लेस जॉब लोड हो रही हैं",
  "deliver.chosenFile": "चुना हुआ कट",
  "deliver.ready": "डिलीवर करने के लिए तैयार",
  "deliver.replace": "बदलें",
  "deliver.retry": "फिर कोशिश करें",
  "deliver.removeAria": "जोड़ी हुई फ़ाइल हटाएँ",
  "deliver.uploadingAria": "कट अपलोड हो रहा है",
  // `{sent}` and `{total}` are byte counts already formatted by the caller.
  "deliver.sentOf": "{total} में से {sent}",
  "deliver.uploadFailedKept": "अपलोड नहीं हुआ। फ़ाइल अब भी जुड़ी हुई है।",
  "deliver.busy": "डिलीवर हो रहा है…",
  "deliver.finishing": "डिलीवरी पूरी हो रही है",
  "deliver.finishingBusy": "पूरा हो रहा है…",
} satisfies Namespace;
