/**
 * HINDI — the `workspace` namespace. A translation of
 * `lib/i18n/en/workspace.ts`; the English file stays the source of truth for
 * which keys exist.
 *
 * ⚠️ THE APPLICATION IS READ BEFORE ANY LOCALE IS KNOWN. An applicant has no
 * `User.editorLocale` yet, so the `application.*`, `become.*` and `summary.*`
 * strings render in English by definition. They are translated here for
 * completeness and for the day that changes; do not expect them on screen yet.
 *
 * ⛔ Never translated: Ripple, Discord, Drive, Google, PayPal, the country
 * names and language endonyms in lib/i18n/locales.ts, and the IANA timezone
 * example "Europe/London".
 *
 * ⚠️ NO EM DASHES in any value here, matching the English file.
 *
 * ⚠️ Two strings ("application.email.notice", "orgs.joined") put a token where
 * the design drops a styled <span>; the call site splits on the token, so the
 * token may move within the Hindi sentence but must keep its exact spelling.
 */
import type { Namespace } from "../catalogue";

export const workspace = {
  "editorContact.waiting": "एडिटर का इंतज़ार है",
  "editorContact.editor": "एडिटर",
  "editorContact.unavailable": "Discord उपयोगकर्ता नाम उपलब्ध नहीं है",
  "editorContact.copyLabel": "एडिटर का Discord मेंशन कॉपी करें",
  "editorContact.copied": "कॉपी किया गया",
  "editorContact.copy": "मेंशन कॉपी करें",

  "handOffNote.fieldLabel": "आपके एडिटर के लिए नोट्स (वैकल्पिक)",
  "handOffNote.fieldPlaceholder": "आपके एडिटर को जो कुछ भी जानना चाहिए: हुक, पेसिंग, म्यूज़िक, क्या काटना है।",
  "handOffNote.fromCreator": "क्रिएटर के नोट्स",

  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "डैशबोर्ड",
  "shell.nav.jobs": "जॉब",
  "shell.nav.marketplace": "बाज़ार",
  "shell.nav.joinTeam": "टीम जॉइन करें",
  "shell.nav.earnings": "कमाई",
  "shell.nav.resources": "संसाधन",
  "shell.nav.assignments": "असाइनमेंट",
  "shell.nav.clients": "आपके क्लाइंट",
  "shell.role.editor": "एडिटर",
  "shell.role.headEditor": "मुख्य एडिटर",

  // ─── SHARED FAILURE COPY (two files say exactly this) ───────────────────
  "common.error.load": "लोड नहीं हो सका ({status})",
  "common.error.generic": "कुछ गड़बड़ हो गई",

  // ─── THE APPLICATION FORM (EditorApplicationForm.tsx) ───────────────────
  "application.question.optional": "ज़रूरी नहीं",
  "application.email.notice":
    "मंज़ूरी मिलते ही हम {email} पर ईमेल भेजते हैं। यही आपके Ripple अकाउंट का पता है। इसे Settings में बदलें, यहाँ नहीं।",
  "application.email.fallback": "आपके Ripple अकाउंट का ईमेल",
  "application.selectPrompt": "चुनें…",

  "application.country.label": "आप कहाँ रहते हैं?",
  "application.country.help":
    "इससे तय होता है कि आपका एडिटर वर्कस्पेस किस भाषा में खुलेगा। भाषा आप कभी भी Settings में बदल सकते हैं।",
  "application.country.placeholder": "देश चुनें",
  "application.country.US": "संयुक्त राज्य अमेरिका",
  "application.country.IN": "भारत",
  "application.country.PH": "फ़िलीपींस",
  "application.country.PK": "पाकिस्तान",
  "application.country.ID": "इंडोनेशिया",

  "application.portfolio.label": "पोर्टफोलियो या रील के लिंक",
  "application.portfolio.help":
    "सबसे ज़्यादा यही मायने रखता है। एक रील, एक Drive फ़ोल्डर, एक चैनल: कहीं भी जहाँ आपका पूरा किया काम देखा जा सके। ज़्यादा से ज़्यादा {max}।",
  "application.portfolio.linkLabel": "पोर्टफोलियो लिंक {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "लिंक {index} हटाएँ",
  "application.portfolio.addLink": "एक और लिंक जोड़ें",

  "application.years.label": "शॉर्ट-फ़ॉर्म वीडियो एडिटिंग के कितने साल",
  "application.years.UNDER_1": "एक साल से कम",
  "application.years.ONE_TO_TWO": "1 से 2 साल",
  "application.years.THREE_TO_FIVE": "3 से 5 साल",
  "application.years.FIVE_PLUS": "5 साल या उससे ज़्यादा",

  "application.software.label": "मुख्य सॉफ़्टवेयर",
  "application.software.otherLabel": "कौन सा दूसरा सॉफ़्टवेयर",
  "application.software.otherPlaceholder": "कौन सा?",
  // Product names. Identical in all five catalogues on purpose.
  "application.software.CAPCUT": "CapCut",
  "application.software.PREMIERE_PRO": "Premiere Pro",
  "application.software.AFTER_EFFECTS": "After Effects",
  "application.software.DAVINCI_RESOLVE": "DaVinci Resolve",
  "application.software.FINAL_CUT": "Final Cut Pro",
  "application.software.OTHER": "अन्य",

  "application.capacity.label": "हफ़्ते में कितने वीडियो पूरे कर सकते हैं",
  "application.capacity.help":
    "सही-सही बताएँ: हम इसी के हिसाब से जॉब देते हैं। इससे अलग, Ripple आपको एक साथ {max} जॉब रखने देता है, इसलिए यहाँ बड़ा नंबर का मतलब है तेज़ काम, लंबी कतार नहीं।",
  "application.capacity.option": "{count} हर हफ़्ते",

  "application.turnaround.label": "एक वीडियो पर आम तौर पर कितना समय",
  "application.turnaround.help":
    "जॉब लेने से डिलीवर करने तक। Ripple की अपनी डेडलाइन {hours} घंटे है। सच बताएँ, हमें अभी जान लेना बेहतर लगेगा।",

  "application.turnaround.UNDER_24H": "24 घंटे से कम",
  "application.turnaround.ONE_TO_TWO_DAYS": "1 से 2 दिन",
  "application.turnaround.TWO_TO_THREE_DAYS": "2 से 3 दिन",
  "application.turnaround.MORE_THAN_THREE_DAYS": "3 दिन से ज़्यादा",

  "application.discord.label": "Discord हैंडल",
  "application.discord.help":
    "Ripple के एडिटर Discord से काम करते हैं। मंज़ूरी के बाद आपको अपना Discord अकाउंट जोड़ना ही होगा, इसलिए सर्वर में हम आपको ऐसे ही ढूँढेंगे।",
  "application.discord.placeholder": "yourhandle",

  "application.niches.label": "आपकी सबसे मज़बूत निच या स्टाइल",
  "application.niches.help":
    "फ़िटनेस, फ़ाइनेंस, टॉकिंग-हेड, गेमप्ले, फ़ेसलेस: जिसमें आप सबसे तेज़ हैं।",
  "application.niches.placeholder": "जैसे फ़िटनेस, टॉकिंग-हेड, मीम एडिट",

  "application.timezone.label": "टाइमज़ोन",

  "application.notes.label": "और कुछ जो हमें पता होना चाहिए",
  "application.notes.placeholder": "ज़रूरी नहीं। छोटा रखें।",

  "application.submit.create": "मेरा आवेदन भेजें",
  "application.submit.update": "मेरा आवेदन अपडेट करें",
  "application.footnote":
    "हर आवेदन एक व्यक्ति पढ़ता है। यहाँ कुछ भी सार्वजनिक नहीं है।",

  "application.error.portfolioRequired": "अपने काम का कम से कम एक लिंक जोड़ें।",
  "application.error.portfolioScheme":
    "लिंक http:// या https:// से शुरू होने चाहिए",
  "application.error.countryRequired": "चुनें कि आप कहाँ रहते हैं।",
  "application.error.pickOne": "एक चुनें।",
  "application.error.softwareRequired": "कम से कम एक चुनें।",
  "application.error.softwareOther": "बताएँ कौन सा सॉफ़्टवेयर।",
  "application.error.discordRequired": "हमें आपका Discord हैंडल चाहिए।",

  // ─── THE APPLICATION CARD (BecomeEditorCard.tsx) ────────────────────────
  "become.heading.none": "Ripple के लिए एडिटिंग करें",
  "become.heading.pending": "आवेदन मिल गया",
  "become.heading.approved": "आप Ripple एडिटर हैं",
  "become.heading.revoked": "एडिटर एक्सेस बंद है",
  "become.heading.rejected": "हम आगे नहीं बढ़ रहे",
  "become.none.intro":
    "Ripple पर एडिटर पूरे प्लेटफ़ॉर्म के क्रिएटर से एडिटिंग जॉब लेते हैं। इनके जवाब दें, एक व्यक्ति इन्हें हाथ से पढ़ता है, आम तौर पर एक दिन के अंदर। बाद में आप आम पूल के साथ-साथ किसी खास ब्रांड या कम्युनिटी से भी जुड़ सकते हैं।",
  "become.pending.body":
    "आपका आवेदन हमारे पास है। हर एडिटर को हाथ से मंज़ूरी मिलती है, इसलिए इसमें थोड़ा समय लगता है। मंज़ूरी मिलते ही आपको एडिटर वर्कस्पेस का एक्सेस मिल जाएगा। उसी समय Ripple Discord में आपका Editor रोल भी जुड़ जाएगा। तब तक Discord में आप क्रिएटर के रूप में दिखेंगे।",
  "become.pending.sentLabel": "आपने क्या भेजा",
  "become.pending.edit": "मेरे जवाब बदलें",
  "become.approved.body": "आप मंज़ूर हो गए हैं और आम Ripple पूल में हैं। छोटा ब्रीफ़ पूरा करें और आपकी जॉब क्यू खुल जाएगी।",
  "become.approved.cta": "अपनी ऑनबोर्डिंग खोलें",
  "become.revoked.body":
    "इस अकाउंट पर एडिटर एक्सेस बंद है। अगर आपको लगता है कि यह गलती है, तो किसी भी Ripple ईमेल का जवाब दें और हम देख लेंगे।",
  "become.rejected.body": "आवेदन करने के लिए शुक्रिया। हम इसे अभी आगे नहीं ले जा रहे हैं।",
  "become.backToDashboard": "अपने डैशबोर्ड पर वापस जाएँ",
  "become.error.alreadyApproved": "आप पहले से मंज़ूर Ripple एडिटर हैं, इसलिए यह आवेदन बदला नहीं जा सकता।",
  "become.error.alreadyReviewed": "इस आवेदन की समीक्षा हो चुकी है, इसलिए इसे बदला नहीं जा सकता। किसी भी Ripple ईमेल का जवाब दें और हम देख लेंगे।",
  "become.error.generic": "कुछ ग़लत हो गया। दोबारा कोशिश करें।",
  "become.loading": "लोड हो रहा है",

  // ─── THE ANSWERS, READ BACK (EditorApplicationSummary.tsx) ──────────────
  "summary.empty":
    "कोई आवेदन फ़ाइल पर नहीं है। इस एडिटर को एडमिन ने सीधे जोड़ा था।",
  "summary.row.portfolio": "पोर्टफोलियो",
  "summary.row.experience": "अनुभव",
  "summary.row.software": "सॉफ़्टवेयर",
  "summary.row.capacity": "क्षमता",
  "summary.row.turnaround": "टर्नअराउंड",
  "summary.row.discord": "Discord",
  "summary.row.niches": "निच",
  "summary.row.timezone": "टाइमज़ोन",
  "summary.row.notes": "नोट",
  "summary.portfolio.none": "कोई काम का लिंक नहीं।",
  // Two keys, one per plural form, chosen by the call site.
  "summary.portfolio.droppedOne":
    "{count} लिंक http(s) नहीं था, इसलिए नहीं दिखाया गया।",
  "summary.portfolio.droppedMany":
    "{count} लिंक http(s) नहीं थे, इसलिए नहीं दिखाए गए।",
  "summary.software.other": "अन्य",
  "summary.capacity.one": "{count} वीडियो / हफ़्ता",
  "summary.capacity.many": "{count} वीडियो / हफ़्ता",

  // ─── DRIVE FOLDERS (DriveFoldersCard.tsx) ───────────────────────────────
  "drive.title": "Drive फ़ोल्डर",
  "drive.intro":
    "बदलें कि इस क्रिएटर के लिए ऑटो-पोस्टर किन Google Drive फ़ोल्डर पर नज़र रखे। READY फ़ोल्डर से वीडियो इंपोर्ट होते हैं; RAW फ़ोल्डर से कभी इंपोर्ट नहीं होता।",
  "drive.empty": "इस क्रिएटर की अभी कोई Drive-वॉच वाली UGC डील नहीं है।",
  "drive.loading": "Drive फ़ोल्डर लोड हो रहे हैं",
  "drive.status.active": "ऑटो-इंपोर्ट चालू",
  "drive.status.paused": "ऑटो-इंपोर्ट रुका हुआ",
  "drive.status.notConnected": "Drive जुड़ा नहीं है, सेव की पुष्टि नहीं हुई",
  "drive.field.mainId": "मुख्य फ़ोल्डर ID",
  "drive.field.mainName": "मुख्य फ़ोल्डर का नाम",
  "drive.field.readyId": "READY फ़ोल्डर ID (इंपोर्ट का स्रोत)",
  "drive.field.readyName": "READY फ़ोल्डर का नाम",
  "drive.field.rawId": "RAW फ़ोल्डर ID (कभी इंपोर्ट नहीं होता)",
  "drive.field.rawName": "RAW फ़ोल्डर का नाम",
  "drive.save": "फ़ोल्डर सेव करें",
  "drive.saved": "Drive फ़ोल्डर अपडेट हो गए",
  "drive.error.save": "Drive फ़ोल्डर सेव नहीं हो सके",

  // ─── JOIN A TEAM (EditorOrgsView.tsx) ───────────────────────────────────
  "orgs.title": "टीम जॉइन करें",
  "orgs.description":
    "अपने ब्रांड या कम्युनिटी का दिया हुआ टीम कोड डालकर उनके वर्कस्पेस में जुड़ें।",
  "orgs.joined":
    "आप {name} में जुड़ गए हैं। जब तक कोई एडमिन इसे नहीं बदलता, आपका एक्टिव वर्कस्पेस आपका असली ऑर्ग ही रहेगा।",
  "orgs.code.title": "आपके पास टीम कोड है?",
  "orgs.code.subtitle":
    "सीधे उनकी टीम में जुड़ने के लिए अपने ब्रांड या कम्युनिटी का दिया हुआ कोड डालें।",
  "orgs.code.label": "टीम कोड",
  "orgs.code.submit": "जॉइन करें",
  "orgs.error.invalidCode":
    "यह कोड सही नहीं है। अपनी टीम से एक बार और जाँच लें।",
  "orgs.error.codeExpired":
    "यह कोड एक्सपायर हो चुका है। अपनी टीम से नया कोड माँगें।",
  "orgs.error.codeRevoked":
    "यह कोड अब चालू नहीं है। अपनी टीम से नया कोड माँगें।",
  "orgs.error.codeExhausted": "यह कोड अपनी इस्तेमाल की लिमिट तक पहुँच चुका है।",
  "orgs.error.alreadyMember": "आप उस टीम के सदस्य पहले से हैं।",
  "orgs.error.crossOrgConflict":
    "आपके पास पहले से किसी दूसरी Ripple टीम में सीट है और आप एक ही एडिटर वर्कस्पेस रख सकते हैं। पहले किसी एडमिन से अपनी सीटें ठीक करवाएँ।",
  "orgs.error.joinFailed": "उस कोड से जॉइन नहीं हो सका। फिर कोशिश करें।",
  "orgs.error.network": "नेटवर्क में दिक्कत। कृपया फिर कोशिश करें।",

  // ─── ONBOARDING (EditorOnboardingView.tsx + /editor/onboarding) ─────────
  "onboarding.loading": "आपकी ऑनबोर्डिंग चेकलिस्ट लोड हो रही है",
  "onboarding.error.body":
    "आपकी ऑनबोर्डिंग चेकलिस्ट लोड नहीं हुई। फिर कोशिश करने के लिए रिफ़्रेश करें।",
  "onboarding.error.retry": "फिर कोशिश करें",
  "onboarding.checklist.title": "आपकी चेकलिस्ट",
  "onboarding.checklist.complete":
    "सब तैयार है: अब आप मार्केटप्लेस से जॉब क्लेम कर सकते हैं।",
  "onboarding.checklist.incomplete":
    "मार्केटप्लेस से जॉब क्लेम करने से पहले नीचे दी गई सब चीज़ें पूरी करें।",
  "onboarding.discord.title": "Ripple Discord जॉइन करें",
  "onboarding.discord.done":
    "आप Ripple Discord में हैं। आपका एडिटर रोल और प्राइवेट चैनल तैयार हैं।",
  "onboarding.page.title": "Ripple एडिटर के तौर पर तैयार हो जाएँ",
  "onboarding.page.intro":
    "नीचे दिए चार कार्ड पढ़ें, फिर चेकलिस्ट पूरी करें। चेकलिस्ट पूरी होते ही आप जॉब क्लेम कर सकते हैं।",
  "onboarding.page.stepsLabel": "Ripple पर एडिटिंग कैसे चलती है",
  "onboarding.page.loading": "लोड हो रहा है",
  "onboarding.page.acknowledged": "आपने इसे पढ़ लिया है।",
  "onboarding.page.acknowledge": "मैंने इसे पढ़ लिया है",
  "onboarding.page.error": "कुछ गड़बड़ हो गई। फिर कोशिश करें।",

  // ─── PUT THE PAGE AWAY / BRING IT BACK ──────────────────────────────────
  // "onboarding.title" is ALSO the nav row label and the Settings card
  // heading, so it stays one word.
  "onboarding.title": "ऑनबोर्डिंग",
  "onboarding.putAway.body":
    "हर स्टेप पूरा हो गया। जब आपका काम हो जाए तो इस पेज को हटा दें। इसे सेटिंग्स से कभी भी वापस ला सकते हैं।",
  "onboarding.putAway.action": "ऑनबोर्डिंग हटाएँ",
  "onboarding.bringBack.body":
    "आपने ऑनबोर्डिंग हटा दी थी। अपना सेटअप देखने के लिए इसे वापस लाएँ।",
  "onboarding.bringBack.action": "वापस लाएँ",

  // ─── ONE CREATOR'S PLANNER (app/editor/[creatorId]/page.tsx) ────────────
  "creator.error.notAssigned": "यह स्टूडेंट आपको असाइन नहीं है।",
  "creator.loading": "यह स्टूडेंट लोड हो रहा है",
  "creator.tile.inEditing": "एडिटिंग में",
  "creator.tile.videosEdited": "एडिट किए वीडियो (30 दिन)",
  "creator.tile.avgEditTime": "औसत एडिट समय",
  "creator.tile.inEditingNow": "अभी एडिटिंग में",

  // ─── SETTINGS (EditorSettingsView.tsx) ──────────────────────────────────
  "settings.title": "सेटिंग्स",
  "settings.description":
    "आपकी भाषा, आपका Discord कनेक्शन और आपकी नोटिफ़िकेशन पसंद।",

  // ─── THE EDITOR COURSE (app/editor/course/page.tsx) ─────────────────────
  "course.loading": "कोर्स लोड हो रहा है",
  // ─── THE DASHBOARD (EditorDashboardView.tsx) ────────────────────────────
  "dashboard.greeting.morning": "सुप्रभात, {name}",
  "dashboard.greeting.afternoon": "नमस्ते, {name}",
  "dashboard.greeting.evening": "शुभ संध्या, {name}",
  "dashboard.subtitle":
    "आपका एडिटिंग वर्कस्पेस: थ्रूपुट और कतार एक नज़र में।",
  "dashboard.period.label": "समय अवधि",
  "dashboard.period.7d": "7 दिन",
  "dashboard.period.30d": "30 दिन",
  "dashboard.period.90d": "90 दिन",
  "dashboard.empty.noDataForPeriod": "इस अवधि का कोई डेटा नहीं",
  "dashboard.error.dashboard": "डैशबोर्ड लोड नहीं हुआ ({status})",
  "dashboard.error.performance": "परफ़ॉर्मेंस लोड नहीं हुई ({status})",
  "dashboard.error.students": "स्टूडेंट लोड नहीं हुए ({status})",

  "dashboard.section.record.eyebrow": "रिकॉर्ड",
  "dashboard.section.record.title": "आपने क्या पूरा किया है",
  "dashboard.section.throughput.eyebrow": "थ्रूपुट",
  "dashboard.section.throughput.title": "एडिट और कतार",
  "dashboard.section.quality.eyebrow": "क्वालिटी",
  "dashboard.section.quality.title": "समय कहाँ जाता है",
  "dashboard.section.clients.eyebrow": "क्लाइंट",
  "dashboard.section.clients.title": "असाइन किए गए क्लाइंट ({count})",

  // The four tiles. Same wording as the per-creator tiles above, on purpose.
  "dashboard.tile.videosEdited": "एडिट किए वीडियो",
  "dashboard.tile.inEditing": "एडिटिंग में",
  "dashboard.tile.avgEditTime": "औसत एडिट समय",
  "dashboard.tile.earned": "कमाई ({period})",

  // The queue is a LIVE snapshot and deliberately carries no {period}.
  "dashboard.queue.title": "कतार का स्नैपशॉट",
  "dashboard.queue.centerLabel": "कतार का कुल",
  "dashboard.queue.total": "कुल {count}",
  "dashboard.queue.notStarted": "एडिटिंग शुरू नहीं हुई",
  "dashboard.queue.emptyDefault": "कतार खाली है",
  "dashboard.queue.emptyHint":
    "जो वीडियो आप पर बाकी हैं, एडिटिंग में हैं, या बदलाव में हैं, वे आते ही यहाँ दिखते हैं।",

  "dashboard.trend.title": "पूरी हुई एडिट ({period})",
  "dashboard.trend.emptyHint":
    "जिस दिन आप कोई एडिट पूरी करते हैं, उस दिन इस लाइन पर एक पॉइंट जुड़ता है।",
  "dashboard.editTime.title": "एडिट समय का फैलाव, ब्रेक घटाकर ({period})",
  "dashboard.editTime.emptyHint":
    "हर पूरी हुई एडिट इसमें जुड़ती है, आपके लिए गए ब्रेक घटाकर।",
  "dashboard.revisions.title": "हर एडिट पर बदलाव ({period})",
  "dashboard.revisions.emptyHint":
    "क्रिएटर जब एडिट बदलाव के लिए वापस भेजने लगेंगे, तब यह भरेगा।",
  "dashboard.distribution.sampleCount": "{count} {noun}",
  "dashboard.distribution.sampleNoun": "पूरी हुई एडिट",
  "dashboard.distribution.tooltipUnit": "एडिट",
  "dashboard.distribution.thin":
    "फैलाव दिखाने के लिए अभी इतना डेटा नहीं है।",
  "dashboard.distribution.thinNeeded": "ज़रूरी {min} में से {count} {noun}",

  "dashboard.activity.title": "हाल की एक्टिविटी",
  "dashboard.activity.empty": "अभी कोई हाल की एक्टिविटी नहीं",
  "dashboard.activity.emptyHint":
    "आप जो एडिट शुरू और पूरी करते हैं, वे यहाँ दर्ज होती हैं, सबसे नई सबसे ऊपर।",
  "dashboard.byClient.title": "क्लाइंट के हिसाब से ({period})",
  "dashboard.byClient.empty": "अभी किसी क्लाइंट की एक्टिविटी नहीं",
  "dashboard.byClient.emptyHint":
    "इस दायरे में जिस भी क्रिएटर के लिए आप एडिट पूरी करते हैं, वह अपनी गिनती के साथ यहाँ दिखता है।",
  "dashboard.clients.empty": "अभी कोई क्लाइंट असाइन नहीं है",
  "dashboard.clients.emptyHint":
    "जैसे ही आपका ब्रांड या कम्युनिटी आपको कोई क्लाइंट असाइन करता है, वह यहाँ दिखता है।",
  // Lower case on purpose: it sits inside a stat row under a client's name.
  "dashboard.person.inEditing": "एडिटिंग में",
  "dashboard.person.total": "कुल",
  "dashboard.person.emptyDefault": "अभी कोई डेटा नहीं",

  // ⚠️ THE HAND-BACK CARD never follows the period selector, so `{days}`
  // comes off the payload and each sentence is one whole key rather than a
  // phrase plus a stitched-in "last N days" fragment.
  "dashboard.handback.label": "वापस की गईं (पिछले {days} दिन)",
  "dashboard.handback.count": "{decided} में से {releases} जॉब",
  "dashboard.handback.rate":
    "पिछले {days} दिनों में आपने जो जॉब पूरी या वापस कीं, उनका {pct}%।",
  "dashboard.handback.none": "अभी तक कोई जॉब पूरी या वापस नहीं की गई।",
  "dashboard.handback.note":
    "यह एक कार्ड हमेशा पिछले {days} दिन दिखाता है। यह ऊपर के अवधि सिलेक्टर के साथ नहीं बदलता।",

  // ─── THE NOTIFICATION INBOX (EditorInbox.tsx) ───────────────────────────
  "inbox.title": "नोटिफ़िकेशन",
  "inbox.bell": "नोटिफ़िकेशन",
  "inbox.loading": "नोटिफ़िकेशन लोड हो रहे हैं",
  "inbox.empty": "अभी कोई नोटिफ़िकेशन नहीं",
  "inbox.markAllRead": "सभी पढ़े हुए मार्क करें",
  "inbox.osTitle.one": "नया नोटिफ़िकेशन",
  "inbox.osTitle.many": "{count} नए नोटिफ़िकेशन",
  "overlay.close": "बंद करें",

  // ─── SETTINGS: LANGUAGE AND NOTIFICATIONS ───────────────────────────────
  "settings.language.title": "भाषा",
  "settings.language.rowLabel": "आपके एडिटर वर्कस्पेस की भाषा",
  "settings.language.help":
    "इससे सिर्फ़ आपके एडिटर पेजों के शब्द बदलते हैं। वीडियो ब्रीफ, नाम और लिंक जैसे लिखे गए थे वैसे ही रहते हैं।",
  "settings.language.notReady": "{language} (अभी अनुवाद नहीं हुआ)",
  "settings.language.error.save": "यह सेव नहीं हो सका। फिर कोशिश करें।",
  "settings.notifications.title": "नोटिफ़िकेशन",
  "settings.notifications.email.label": "नई जॉब पोस्ट होने पर मुझे ईमेल करें",
  "settings.notifications.email.help":
    "हर जॉब पर एक ईमेल, हर उस एडिटर को जो उसे क्लेम कर सकता है। ईमेल बंद करने के लिए इसे बंद कर दें, बाकी सब वैसा ही रहेगा।",
  "settings.notifications.error.load":
    "आपकी नोटिफ़िकेशन पसंद लोड नहीं हो सकीं। फिर कोशिश करने के लिए पेज रीलोड करें।",

  // ═══ ADDED 2026-08-28 — the second translation pass. Owner: *"not everything
  // is fully translated"*. Everything below was rendered in English on an
  // editor screen before this pass; the sweep that found it is a locale-vs-
  // English DIFF of the live pages, not a source scan.

  "shell.account.menu": "उपयोगकर्ता मेनू",
  "shell.account.settings": "सेटिंग्स",
  "shell.account.darkMode": "गहरा मोड",
  "shell.account.lightMode": "हल्का मोड",
  "shell.account.signOut": "साइन आउट करें",
  "shell.account.creator": "क्रिएटर",
  "shell.account.disableCreator": "क्रिएटर अकाउंट बंद करें",
  "course.empty": "अभी कोई कोर्स सामग्री नहीं है।",
  "dashboard.person.avg": "औसत",
  "onboarding.step.howWorkArrives.title": "काम आप तक कैसे पहुँचता है",
  "onboarding.step.howWorkArrives.body":
    "काम आप तक दो तरह से पहुँचता है। कोई मुख्य एडिटर आपको एक क्रिएटर सौंप सकता है: जैसे ही वह क्रिएटर अपनी क्लिप देता है, उसकी पोस्ट आपकी कतार में आ जाती हैं और आपको कुछ नहीं करना पड़ता। या आप साइडबार में बाज़ार खोलकर खुद कोई खुली जॉब ले सकते हैं। जॉब लेना तब खुलता है जब आप यह पेज और नीचे दिए सेटअप चरण पूरे कर लेते हैं।",
  "onboarding.step.theRoundTrip.title": "पूरा चक्र",
  "onboarding.step.theRoundTrip.body":
    "कोई पोस्ट खोलें, Start दबाएँ, और वह In progress में चली जाती है। जब आपका कट अपलोड हो जाए, Finish दबाएँ। इससे पोस्ट फ़ीडबैक के लिए क्रिएटर के पास लौट जाती है। जब तक आप Finish नहीं दबाते, पोस्ट रुकी रहती है और कुछ भी पब्लिश नहीं होता।",
  "onboarding.step.revisions.title": "रिवीज़न आपके पास लौटते हैं",
  "onboarding.step.revisions.body":
    "क्रिएटर रिवीज़न माँग सकता है। पोस्ट उसी जगह पर आपकी कतार में लौट आती है, उनके नोट्स के साथ। टाइमलाइन दोबारा खोलने से पहले नोट्स पढ़ लें।",
  "onboarding.step.theBar.title": "कसौटी",
  "onboarding.step.theBar.body":
    "क्रिएटर की मौजूदा शैली से मेल खाएँ, हुक पहले दो सेकंड में रखें, और उसी समय-सीमा में डिलीवर करें जो आपने अपने आवेदन में बताई थी। अगर कुछ अटका रहे, तो चुप रहने के बजाय पोस्ट पर बता दें।",
  "planner.empty.title": "अभी दिखाने को कुछ नहीं",
  "planner.empty.editor":
    "जब कोई क्रिएटर एडिटिंग के लिए वीडियो सौंपेगा, वह यहाँ दिखेगा।",
  "planner.empty.staff":
    "आपके क्रिएटर जिन पोस्ट पर काम कर रहे हैं, वे यहाँ दिखेंगी।",
  "planner.count.one": "{count} पोस्ट",
  "planner.count.many": "{count} पोस्ट",
  "planner.total": "{count} पोस्ट",
  "planner.reference.none": "कोई संदर्भ नहीं",
  "planner.openVideo": "वीडियो खोलें",
  "planner.startEditing": "एडिटिंग शुरू करें",
  "planner.starting": "शुरू हो रहा है…",
  "planner.deliver": "पूरा वीडियो भेजें",
  "planner.sending": "भेजा जा रहा है…",
  "planner.showLess": "कम दिखाएँ",
  "planner.showAll": "सभी दिखाएँ ({count})",
  "planner.openRow": "पोस्ट का विवरण खोलें: {caption}",
  "planner.brand.uncategorized": "बिना श्रेणी",
  "planner.untitled": "(बिना शीर्षक)",
  "planner.phase.NOT_STARTED": "शुरू नहीं हुई",
  "planner.phase.FILMING": "शूटिंग",
  "planner.phase.EDITING": "एडिटिंग",
  "planner.phase.FEEDBACK": "फ़ीडबैक",
  "planner.phase.ERROR": "पब्लिश में गड़बड़ी",
  "planner.phase.POSTED": "पोस्ट हो गई",
  "planner.error.notYours":
    "यह सेशन किसी और एडिटर के पास है, इसलिए इसे भेजना अब आपके हाथ में नहीं है।",
  "planner.error.save": "यह सेव नहीं हो सका ({status})। फिर कोशिश करें।",
  "planner.error.network": "नेटवर्क गड़बड़ी। फिर कोशिश करें।",
  "planner.error.load": "लोड नहीं हो सका",
  "planner.state.notStarted": "एडिटिंग शुरू नहीं हुई",
  "planner.state.inProgress": "एडिटिंग",
  "planner.state.done": "पूरा",
  "planner.revisions.none": "कोई रिवीज़न नहीं",
  "planner.revisions.one": "1 रिवीज़न",
  "planner.revisions.many": "2+ रिवीज़न",
  "discord.description":
    "अपना Discord अकाउंट जोड़ें ताकि /remind और /note इस्तेमाल करते समय Ripple बॉट जान सके कि आप कौन हैं। जोड़ने से आपके निजी चैनल नहीं खुलते। वे तब बनते हैं जब आप {joinLink}।",
  "discord.joinLink": "Ripple सर्वर से जुड़ते हैं",
  "discord.checking": "आपका Discord कनेक्शन जाँचा जा रहा है...",
  "discord.loadFailed": "हम अभी आपका Discord कनेक्शन नहीं पढ़ सके।",
  "discord.retry": "फिर कोशिश करें",
  "discord.connectedAs": "{name} के रूप में जुड़े हैं",
  "discord.connectedGeneric": "Discord अकाउंट जुड़ा हुआ है",
  "discord.connectedOn": "{date} को जुड़े",
  "discord.connectedShort": "जुड़ा हुआ",
  "discord.disconnect": "हटाएँ",
  "discord.disconnect.title": "यह Discord अकाउंट हटाएँ?",
  "discord.disconnect.body1":
    "Discord में Ripple बॉट यह जानना बंद कर देगा कि आप कौन हैं, इसलिए जब तक आप दोबारा कोई अकाउंट नहीं जोड़ते, /remind और /note आपके लिए काम नहीं करेंगे। Discord में आपका रोज़ का डाइजेस्ट और अलर्ट संदेश इससे प्रभावित नहीं होते, क्योंकि वे पूरे चैनल पर जाते हैं।",
  "discord.disconnect.body2":
    "हटाने से यह Discord अकाउंट खाली भी हो जाता है, इसलिए आप या कोई और इसे किसी Ripple अकाउंट से दोबारा जोड़ सकता है।",
  "discord.disconnect.confirm": "हाँ, हटाएँ",
  "discord.disconnect.working": "हटाया जा रहा है...",
  "discord.disconnect.cancel": "रद्द करें",
  "discord.notConfigured.title": "Discord जोड़ना अभी चालू नहीं है",
  "discord.notConfigured.body":
    "इस साइट पर अपना Discord ऐप सेट नहीं है, इसलिए अभी जोड़ने को कुछ नहीं है। गलती आपकी नहीं है।",
  "discord.notConnected":
    "जुड़ा नहीं है। हम सिर्फ़ आपकी Discord अकाउंट id रखते हैं। हम आपके नाम से पोस्ट नहीं करते, और कोई Discord टोकन नहीं रखते। निजी चैनल तब बनते हैं जब आप {joinLink}।",
  "discord.connect": "Discord जोड़ें",
  "discord.consentNotice":
    "Discord पूछेगा कि क्या हम आपकी ओर से सर्वर में शामिल हो सकते हैं। उसी अनुमति से हम आपको Ripple सर्वर में जोड़ते हैं, और हम इसका कोई दूसरा इस्तेमाल नहीं करते।",
  "discord.setupWait":
    "आप तुरंत सर्वर में आ जाते हैं। आपकी भूमिका और आपके निजी चैनल हर 10 मिनट में चलने वाली एक जाँच से बनते हैं, इसलिए कुछ मिनट रुकें।",
  "discord.joinFaster":
    "जल्दी है? ऊपर दिए गए लिंक से जुड़ने पर आपको आपकी भूमिका तुरंत मिल जाती है।",
  "discord.server.member.title":
    "आप Ripple सर्वर में हैं",
  "discord.server.member.body":
    "आपका अकाउंट जुड़ा हुआ है और आप सर्वर में हैं, इसलिए दोनों हिस्से पूरे हैं और भुगतान में यहाँ कुछ नहीं अटका है।",
  "discord.server.setup.title":
    "आप सर्वर में हैं, हम अभी आपको सेट अप कर रहे हैं",
  "discord.server.setup.body":
    "आपका अकाउंट जुड़ा हुआ है और आप Ripple सर्वर में हैं, इसलिए भुगतान में यहाँ कुछ नहीं अटका है। आपकी भूमिका और आपके निजी चैनल हर 10 मिनट में चलने वाली एक जाँच से बनते हैं। कुछ मिनट रुकें; आपको कुछ नहीं करना है।",
  "discord.server.missing.title":
    "आप अभी तक Ripple सर्वर से नहीं जुड़े हैं",
  "discord.server.missing.body":
    "आपका अकाउंट जुड़ा हुआ है, पर आप Ripple सर्वर में नहीं हैं, और जब तक आप नहीं होते तब तक भुगतान बंद रहते हैं। जुड़ने में एक क्लिक लगता है।",
  "discord.server.unknown.title":
    "हम Ripple सर्वर की जाँच नहीं कर सके",
  "discord.server.unknown.body":
    "आपका अकाउंट जुड़ा हुआ है। हम Discord से यह नहीं पूछ सके कि आप Ripple सर्वर में हैं या नहीं। यह हमारी गलती है, आपकी नहीं। थोड़ी देर बाद फिर कोशिश करें, या अभी खुद जुड़ जाएँ।",
  "resources.title": "संसाधन",
  "resources.description":
    "आपकी टीम ने जो सामग्री साझा की है। यहाँ कुछ भी खोलें या डाउनलोड करें।",
  "resources.allResources": "सभी संसाधन",
  "resources.empty.title": "अभी यहाँ कुछ नहीं",
  "resources.empty.body":
    "आपकी टीम यहाँ सामग्री जोड़ेगी। जोड़ने के बाद आप उसे इस पेज से खोल और डाउनलोड कर सकेंगे।",
  "resources.error.notFound": "वह फ़ोल्डर अब यहाँ नहीं है। सभी संसाधन पर लौटें।",

  // ─── Resources: loading, the download action and every refusal class. ───

  "resources.loading": "लोड हो रहा है…",
  "resources.download": "डाउनलोड",
  "resources.downloadTitle": "{title} डाउनलोड करें",
  "resources.retry": "फिर कोशिश करें",
  "resources.hidden.title": "संसाधन बंद हैं",
  "resources.hidden.body":
    "आपके संगठन ने आपकी भूमिका के लिए संसाधन बंद कर दिए हैं। किसी ओनर या मैनेजर से इसे फिर चालू करने को कहें।",
  "resources.error.unauthenticated":
    "आपका सेशन खत्म हो गया है। संसाधन देखने के लिए फिर साइन इन करें।",
  "resources.error.notEntitled":
    "आपके पास संसाधनों तक पहुँच नहीं है। अपने संगठन के किसी ओनर या मैनेजर से पूछें।",
  "resources.error.refused": "संसाधन नहीं खुल सके। कुछ नहीं बदला।",
  "resources.error.server":
    "हमारी तरफ़ कुछ गड़बड़ हुई। थोड़ी देर बाद कोशिश करें।",
  "resources.error.network":
    "सर्वर तक नहीं पहुँच सके। अपना कनेक्शन देखें और फिर कोशिश करें।",

  // ─── How long an edit took, and how long ago it finished. ───────────────

  "timing.took": "{duration} लगे",
  "timing.tookWithBreak": "{duration} लगे · {count} ब्रेक",
  "timing.tookWithBreaks": "{duration} लगे · {count} ब्रेक",
  "activity.justNow": "अभी-अभी",
  "activity.minutesAgo": "{count}m पहले",
  "activity.hoursAgo": "{count}h पहले",
  "activity.daysAgo": "{count}d पहले",
} satisfies Namespace;
