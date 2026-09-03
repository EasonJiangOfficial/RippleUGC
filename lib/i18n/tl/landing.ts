/**
 * TAGALOG / FILIPINO — the `landing` namespace. A full translation of
 * lib/i18n/en/landing/{page,demo,pricing}.ts flattened into ONE file: same
 * keys, same `{token}`s, Filipino values.
 *
 * REGISTER: conversational Taglish, the way a Filipino UGC creator or video
 * editor actually writes. English technical nouns stay English because that is
 * what people say out loud (video, content, schedule, caption, account,
 * dashboard, platform, upload, views, earnings, credits, deal, hook, niche).
 * The CONNECTIVE prose around them is Tagalog: verbs, headlines, hints and
 * CTAs. Second person is "mo/ka", never the stiff "inyo".
 *
 * ⛔ NEVER TRANSLATED, in every locale: RippleUGC, Ripple, Instagram, TikTok,
 * YouTube, Facebook, Google Drive, PayPal, Discord, the plan tier names (Lite,
 * Pro, Max), the container formats (MP4, MOV, WebM), `rippleugc.com` and the
 * hashtag strings.
 *
 * DELIBERATELY LEFT IN ENGLISH BEYOND THAT LIST, because the Tagalog coinage
 * is not a word anyone uses: the format acronyms and format names creators
 * publish under (GRWM, Unboxing, Meal Prep, Date Night), the niche labels
 * (Skincare, Beauty, Fashion), the unit abbreviations (7d / 30d / 90d, min),
 * and the pure-token money string `${amount}`.
 *
 * ⚠️ NO EM DASHES IN ANY VALUE, same as the English files. Colon, comma or
 * full stop.
 */
import type { Namespace } from "../catalogue";

export const landing = {
  // ─── Nav ────────────────────────────────────────────────────────────────
  "nav.features": "Mga feature",
  "nav.howItWorks": "Paano ito gumagana",
  "nav.pricing": "Presyo",
  "nav.forEditors": "Para sa mga editor",
  "nav.signIn": "Mag-sign in",
  "nav.getStarted": "Magsimula na",
  "nav.toggleMenu": "Buksan o isara ang menu",

  // ─── Hero ───────────────────────────────────────────────────────────────
  // Binabasa kasama ang hero.headlineLine1 at hero.headlineLine2:
  // "I-automate ang UGC content workflow mo."
  "hero.morph1": "I-automate",
  "hero.morph2": "Palakihin",
  "hero.morph3": "Pasimplehin",
  "hero.morph4": "Pagkakitaan",
  "hero.pill": "Nagpo-post na sa Instagram, TikTok, YouTube at Facebook",
  "hero.headlineLine1": "ang UGC",
  "hero.headlineLine2": "content workflow mo.",
  "hero.subhead":
    "I-schedule ang mga video mo sa Instagram, TikTok, YouTube at Facebook sa lahat ng account mo. Mag-upload nang isang beses, piliin ang oras, at ang RippleUGC na ang bahala sa iba, kahit tulog ka.",
  "hero.cta": "Simulan ang libreng trial mo",

  // ─── Logo bar ───────────────────────────────────────────────────────────
  "logos.heading": "Ginagamit ng mga creator mula sa mga brand na ito",

  // ─── Workflow strip ─────────────────────────────────────────────────────
  "workflow.eyebrow": "WORKFLOW",
  "workflow.headingLead": "Ikaw ang gumagawa. Kami ang bahala sa",
  "workflow.headingAccent": "iba pa.",
  "workflow.subhead":
    "Ina-automate ng RippleUGC ang bawat hakbang ng content workflow mo maliban sa creative na parte, para makapokus ka sa mahalaga.",
  "workflow.ofSix": "sa 6",
  "workflow.hrs": "oras",
  "workflow.automatedShort": "naka-automate",
  "workflow.savedShort": "naitipid / buwan",
  "workflow.extraShort": "dagdag / buwan",
  "workflow.maxNote":
    "Max plan: {brands} brand × {perDay}/araw. Hindi pa kasama ang view bonuses.",
  "workflow.stepsAutomated": "hakbang na naka-automate",
  "workflow.savedPerMonth": "naitipid kada buwan",
  "workflow.extraEarning": "posibleng dagdag kita/buwan",
  "workflow.maxEarningsNote":
    "Pinakamataas na kita: {brands} brand × {perBrandPerDay} video/araw = {perDay}/araw. Ang auto upload at auto posting ay nakakatipid ng humigit-kumulang {minutes} min kada video. Kung ibabalik mo iyon sa pag-film, mga {extraVideos} pang video kada buwan sa halagang ${pay} bawat isa. Hindi pa kasama ang view bonuses.",
  "workflow.step.inspiration": "Paghahanap ng Inspirasyon",
  "workflow.step.filming": "Pag-film",
  "workflow.step.editing": "Pag-edit",
  "workflow.step.warmup": "Pag-warm Up ng Account",
  "workflow.step.posting": "Pag-post",
  "workflow.step.payment": "Pagsubaybay sa Bayad",
  "workflow.postingNote": "Walang epekto sa views",
  "workflow.tagAutomated": "Naka-automate",
  "workflow.tagYou": "Ikaw",

  // ─── Solo 1: scheduling ─────────────────────────────────────────────────
  "scheduling.eyebrow": "PAG-SCHEDULE",
  "scheduling.headingLead": "I-schedule nang isang beses, i-publish",
  "scheduling.headingAccent": "kahit saan",
  "scheduling.body":
    "Ikonekta ang lahat ng Instagram, TikTok, YouTube at Facebook account mo. Piliin ang video, isulat ang caption, piliin ang oras, at kusang ipo-post iyon ng RippleUGC sa bawat account na pipiliin mo. I-drag and drop sa calendar para agad ma-reschedule. Dumadaan ang mga post sa opisyal na API ng mga platform, kaya ang auto-posting ay",
  "scheduling.bodyEmphasis": "walang epekto sa view count o reach mo",
  "scheduling.bullet1":
    "Ang auto-posting ay walang epekto sa view count o reach mo",
  "scheduling.bullet2": "Mag-post sa maraming account nang sabay-sabay",
  "scheduling.bullet3": "Visual na calendar na may month, week at day view",
  "scheduling.bullet4": "I-drag and drop para i-reschedule ang mga post",
  "scheduling.bullet5": "Kusang sinusubukan ulit kapag pansamantalang nabigo",
  "scheduling.mock.newPost": "Bagong Post",
  "scheduling.mock.caption": "Caption",
  "scheduling.mock.captionHint":
    "Ito ang ipo-post bilang caption sa Instagram, TikTok, YouTube at Facebook",
  "scheduling.mock.captionPlaceholder": "Sumulat ng nakaka-engganyong caption...",
  "scheduling.mock.script": "Script",
  "scheduling.mock.scriptHint":
    "Personal na notes lang, hindi kasama kapag nag-post",
  "scheduling.mock.scriptPlaceholder": "Mga sasabihin mo, notes sa script...",
  "scheduling.mock.hashtags": "# Hashtags",
  "scheduling.mock.hashtagsHint":
    "Idinudugtong sa description sa oras ng pag-post",
  "scheduling.mock.video": "Video",
  "scheduling.mock.file": "File",
  "scheduling.mock.uploadCta": "I-click o i-drag para mag-upload",
  "scheduling.mock.uploadFormats": "MP4, MOV, WebM hanggang 500MB",
  "scheduling.mock.schedule": "Schedule",
  "scheduling.mock.scheduleValue": "Abr 1, 2026 nang 9:00 AM",
  "scheduling.mock.accounts": "Mga account",
  "scheduling.mock.submit": "Ipasa para Aprubahan",
  "scheduling.mock.schedulePost": "I-schedule ang Post",

  // ─── Solo 2: earnings ───────────────────────────────────────────────────
  "earningsSection.eyebrow": "KITA",
  "earningsSection.headingLead": "I-track ang",
  "earningsSection.headingAccent": "bawat",
  "earningsSection.headingTail": "dolyar na kinikita mo",
  "earningsSection.subhead":
    "Tingnan nang eksakto kung magkano na ang kinita mo: kada video, kada UGC deal, kada buwan. Kusang kinukuwenta ng RippleUGC ang base pay at ang bonus base sa views, kaya alam mo lagi kung magkano ang dapat sa iyo.",
  "earningsSection.mock.title": "Pinansya",
  "earningsSection.mock.subtitle":
    "Subaybayan ang kita mo sa lahat ng UGC deal at video.",
  "earningsSection.mock.exportCsv": "I-export sa CSV",
  "earningsSection.mock.totalEarned": "Kabuuang Kita",
  "earningsSection.mock.thisMonth": "Ngayong Buwan",
  "earningsSection.mock.avgPerVideo": "Karaniwan kada Video",
  "earningsSection.mock.totalVideos": "Kabuuang Video",
  "earningsSection.mock.chartTitle": "Kita sa Paglipas ng Panahon",
  "earningsSection.mock.week": "Linggo",
  "earningsSection.mock.month": "Buwan",
  "earningsSection.mock.year": "Taon",
  "earningsSection.mock.basePay": "Base Pay",
  "earningsSection.mock.viewBonus": "Bonus sa Views",
  "earningsSection.mock.monthOct": "Okt",
  "earningsSection.mock.monthNov": "Nob",
  "earningsSection.mock.monthDec": "Dis",
  "earningsSection.mock.monthJan": "Ene",
  "earningsSection.mock.monthFeb": "Peb",
  "earningsSection.mock.monthMar": "Mar",
  "earningsSection.mock.monthApr": "Abr",
  "earningsSection.bullet1":
    "Sinusubaybayan ang base pay at bonus sa views kada video",
  "earningsSection.bullet2": "I-filter ayon sa UGC deal, panahon o platform",
  "earningsSection.bullet3":
    "I-export ang kita mo sa CSV kahit anong oras",

  // ─── Solo 3: dashboard ──────────────────────────────────────────────────
  "dashboard.eyebrow": "DASHBOARD",
  "dashboard.headingLead": "Ang buong",
  "dashboard.headingAccent": "command center",
  "dashboard.headingTail": "mo sa isang sulyap",
  "dashboard.subhead":
    "Tingnan nang eksakto kung ilang post ang naka-schedule, ilan ang lumabas ngayong araw, at alin ang nabigo, lahat sa isang dashboard. Real-time na stats, kamakailang aktibidad at malinaw na insight nang hindi naghahalungkat sa menu.",
  "dashboard.bullet1":
    "Bilang ng naka-schedule, na-publish at nabigong post",
  "dashboard.bullet2": "Kamakailang aktibidad ng post na may live na status",
  "dashboard.bullet3":
    "Agad na alerto kapag may nabigo para walang nalulusutan",
  "dashboard.mock.totalPosted": "Kabuuang Na-post",
  "dashboard.mock.scheduled": "Naka-schedule",
  "dashboard.mock.totalViews": "Kabuuang Views",
  "dashboard.mock.earnings": "Kita",
  "dashboard.mock.thisWeek": "Ngayong Linggo",
  "dashboard.mock.failed": "Nabigo",

  // ─── Solo 4: Google Drive auto-schedule ─────────────────────────────────
  "drive.eyebrow": "AUTO-SCHEDULE",
  "drive.headingLine1": "Ilagay lang ang video sa Drive,",
  "drive.headingLine2Lead": "kami ang bahala sa",
  "drive.headingLine2Accent": "iba pa",
  "drive.subhead":
    "Ikonekta ang isang Google Drive folder sa kahit anong UGC deal. Sa tuwing magdaragdag ka ng bagong video, kusang nakikita iyon ng RippleUGC, ina-upload, at isine-schedule sa mga account mo, na may matalinong pagitan ng oras base sa dami ng target mong post kada araw.",
  "drive.bullet1": "Kusang nakikita ang bagong video kada 2 minuto",
  "drive.bullet2":
    "Matalinong scheduling base sa target mong post kada araw",
  "drive.bullet3":
    "Ginagamit ang filename bilang caption at ang default hashtags ng UGC deal",
  "drive.bullet4":
    "Sinusuportahan ang personal at shared na Google Drive folder",
  "drive.mock.connected": "Nakakonekta",
  "drive.mock.slot": "{time} · Kusang naka-schedule",

  // ─── And more (carousel) ────────────────────────────────────────────────
  "more.eyebrow": "AT MARAMI PANG IBA",
  "more.headingLead": "Lahat ng",
  "more.headingAccent": "iba pang",
  "more.headingTail": "kailangan mo",
  "more.subhead":
    "Malalakas na tool na bumubuo sa natitirang bahagi ng content workflow mo.",

  "more.calendar.title": "Visual na Content Calendar",
  "more.calendar.desc":
    "Tingnan ang buong content schedule mo sa isang sulyap. Month, week o day view. I-drag and drop para i-reschedule.",
  "more.calendar.placeholder":
    "Visual na content calendar na naka-month view at nagpapakita ng mga naka-schedule na post sa Instagram at TikTok",
  "more.calendar.monthLabel": "Abril 2026",
  "more.calendar.week": "Linggo",
  "more.calendar.month": "Buwan",

  "more.scraper.title": "Scraper ng Video na Pagkukunan ng Ideya",
  "more.scraper.desc":
    "I-scrape ang mga account ng kakumpitensya para makita kung ano ang viral. Views, likes, engagement. Hanapin kung ano ang umuubra.",
  "more.scraper.placeholder":
    "Scraper ng inspirasyon na nagpapakita ng mga TikTok at Instagram video ng kakumpitensya kasama ang views at engagement",
  "more.scraper.trending": "Mga Trending na Video",

  "more.library.title": "Cloud na Library ng Video",
  "more.library.desc":
    "Mag-upload nang isang beses, gamitin habambuhay. Ligtas na nakaimbak ang lahat ng video mo, handang i-schedule sa kahit anong account.",
  "more.library.placeholder":
    "Cloud na library ng video na may mga na-upload na UGC video na handang i-schedule sa mga social account",
  "more.library.yourVideos": "Mga Video Mo",
  "more.library.fileCount": "{count} file",

  "more.batch.title": "Batch na Upload mula sa Google Drive",
  "more.batch.desc":
    "I-paste ang link ng Drive folder, i-scan ang lahat ng video, at i-schedule nang maramihan na may kusang pagitan ng oras.",
  "more.batch.placeholder":
    "Batch na upload ng video mula sa Google Drive na may kusang pagitan ng oras ng schedule",
  "more.batch.mockTitle": "Batch na Upload",
  "more.batch.uploadCta": "I-upload at I-schedule ({count})",

  "more.inspiration.title":
    "Library ng Inspirasyon at Research Agent",
  "more.inspiration.desc":
    "I-save ang mga trending na video sa library mo at tanungin ang AI research agent kung ano ang umuubra: mga format, hook at niche na panalo, hango sa totoong mga creator.",
  "more.inspiration.placeholder":
    "Library ng inspirasyon na puno ng na-save na trending na video kasama ang AI research agent na sumasagot kung ano ang umuubra",
  "more.inspiration.aiBadge": "AI",
  "more.inspiration.agent": "Research agent",
  "more.inspiration.views": "{count} views",
  "more.inspiration.quote":
    "Ang hook sa unang 2s kasama ang caption na tanong ang pinakamaraming saves sa niche mo ngayon.",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.headingLead": "Magkano ba talaga ang",
  "pricing.headingAccent": "kita mo",
  "pricing.flowSubhead":
    "Apat na tanong tungkol sa video mo, sa bayad mo at sa oras mo. Walang sign-up, walang babasahin muna.",
  "pricing.costEyebrow": "At kung magkano ang halaga",
  "pricing.lockedHeading": "Tapusin ang apat na tanong para makita ito.",
  "pricing.lockedCta": "Dalhin ako sa mga tanong",
  "pricing.monthly": "Buwanan",
  "pricing.yearly": "Taunan",
  "pricing.saveUpTo": "makatipid ng hanggang {percent}%",
  "pricing.toggleAria": "Palitan ang taunang billing",
  "pricing.trialCtaMax": "Simulan ang libreng trial mo",
  "pricing.trialNoCard": "Walang kailangang card.",
  "pricing.trialFinePrint":
    "Libre sa loob ng {days} araw. Puwedeng i-cancel kahit kailan.",
  "pricing.badgeMostPopular": "PINAKASIKAT",
  "pricing.badgePowerCreator": "POWER CREATOR",
  "pricing.ugcVideos": "UGC na video",
  "pricing.perMonthUnit": "/buwan",
  "pricing.perMonth": "${price}/buwan",
  "pricing.yearlyBilling":
    "${total}/taon na sinisingil taun-taon · {percent}% off",
  "pricing.billedMonthly": "Sinisingil buwan-buwan",
  "pricing.priceExplainer":
    "kung magkano ang ibabayad sa iyo ng {count} video, hindi limitasyon sa video",
  "pricing.choose": "Piliin ang {plan}",

  // ─── Final CTA ──────────────────────────────────────────────────────────
  "finalCta.headingLead": "Handa ka nang itigil ang pag-post nang",
  "finalCta.headingAccent": "manu-mano",
  "finalCta.subhead":
    "Sumali sa mga creator na ina-automate ang UGC content pipeline nila gamit ang RippleUGC.",
  "finalCta.button": "Magsimula nang libre",
  "finalCta.fineprint":
    "Walang kailangang credit card · Puwedeng i-cancel kahit kailan",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "I-automate ang UGC content workflow mo.",
  "footer.product": "Produkto",
  "footer.features": "Mga feature",
  "footer.pricing": "Presyo",
  "footer.howItWorks": "Paano ito gumagana",
  "footer.company": "Kumpanya",
  "footer.contact": "Kontakin kami",
  "footer.legal": "Legal",
  "footer.privacy": "Patakaran sa Privacy",
  "footer.terms": "Mga Tuntunin ng Serbisyo",
  "footer.copyright":
    "© {year} RippleUGC. Nakalaan ang lahat ng karapatan.",

  // ─── Contact sales modal ────────────────────────────────────────────────
  "contact.title": "Kausapin ang Sales",
  "contact.sent": "Naipadala ang mensahe!",
  "contact.sentBody": "Babalikan ka namin agad.",
  "contact.close": "Isara",
  "contact.name": "Pangalan",
  "contact.namePlaceholder": "Pangalan mo",
  "contact.email": "Email",
  "contact.emailPlaceholder": "ikaw@kumpanya.com",
  "contact.company": "Kumpanya",
  "contact.companyPlaceholder": "Pangalan ng kumpanya mo",
  "contact.message": "Mensahe",
  "contact.messagePlaceholder": "Sabihin mo kung ano ang kailangan mo...",
  "contact.error": "May nagkamali. Pakisubukan ulit.",
  "contact.sending": "Ipinapadala...",
  "contact.send": "Ipadala ang Mensahe",

  // ════ DEMO: ang interactive na product mock sa hero ═════════════════════
  // ── Chrome at pinagsasaluhang bokabularyo ──────────────────────────────
  "demo.chrome.logoAlt": "Logo ng RippleUGC",
  "demo.money": "${amount}",
  "demo.range.7d": "7d",
  "demo.range.30d": "30d",
  "demo.range.90d": "90d",
  "demo.filter.all": "Lahat",
  "demo.scheduledCount": "{count} ang naka-schedule",
  "demo.status.published": "na-publish",
  "demo.status.scheduled": "naka-schedule",
  "demo.status.failed": "nabigo",
  "demo.status.scheduledBadge": "Naka-schedule",

  // ── Sidebar tabs ───────────────────────────────────────────────────────
  "demo.tab.dashboard": "Dashboard",
  "demo.tab.deals": "Mga UGC Deal",
  "demo.tab.planner": "Auto Poster",
  "demo.tab.calendar": "Kalendaryo",
  "demo.tab.inspiration": "Inspirasyon",
  "demo.tab.editing": "Pag-edit",
  "demo.tab.analytics": "Analytics",
  "demo.tab.finances": "Pinansya",

  // ── Mga araw ng linggo ─────────────────────────────────────────────────
  "demo.day.mon": "Lun",
  "demo.day.tue": "Mar",
  "demo.day.wed": "Miy",
  "demo.day.thu": "Huw",
  "demo.day.fri": "Biy",
  "demo.day.sat": "Sab",
  "demo.day.sun": "Lin",

  // ── Mga pangalan ng UGC deal sa demo ───────────────────────────────────
  "demo.dealName.summerSkincare": "Skincare sa Tag-init",
  "demo.dealName.morningRoutine": "Routine sa Umaga",
  "demo.dealName.productReviews": "Mga Review ng Produkto",
  "demo.dealName.dateNightLooks": "Mga Look para sa Date Night",
  "demo.dealName.dateNight": "Date Night",

  // ── Mga pamagat ng post sa demo ────────────────────────────────────────
  "demo.post.morningRoutineGrwm": "GRWM routine sa umaga #skincare",
  "demo.post.newSerumReview": "Review ng bagong serum ✨",
  "demo.post.dateNightHaul": "Outfit haul para sa date night",
  "demo.post.productComparison": "Video na paghahambing ng produkto",

  // ── Dashboard ──────────────────────────────────────────────────────────
  "demo.dashboard.greeting": "Magandang umaga, {name}",
  "demo.dashboard.subtitle":
    "Heto ang buod ng performance ng content mo.",
  "demo.dashboard.action.createPost": "Gumawa ng Post",
  "demo.dashboard.action.createPost.sub": "Mag-schedule ng bagong content",
  "demo.dashboard.action.deals": "Mga UGC Deal",
  "demo.dashboard.action.deals.sub": "Pamahalaan ang mga UGC deal",
  "demo.dashboard.action.accounts": "Mga Account",
  "demo.dashboard.action.accounts.sub": "Ikonekta ang mga social account",
  "demo.dashboard.stat.posted": "Na-post",
  "demo.dashboard.stat.scheduled": "Naka-schedule",
  "demo.dashboard.stat.thisWeek": "Ngayong Linggo",
  "demo.dashboard.stat.videos": "Mga Video",
  "demo.dashboard.stat.earnings": "Kita",
  "demo.dashboard.stat.failed": "Nabigo",
  "demo.dashboard.viewsByDeal": "Views kada UGC Deal",
  "demo.dashboard.engagement": "Engagement",
  "demo.dashboard.engagement.views": "Views",
  "demo.dashboard.engagement.likes": "Likes",
  "demo.dashboard.engagement.comments": "Mga komento",
  "demo.dashboard.engagement.earnings": "Kita",
  "demo.dashboard.viewsByPlatform": "Views kada Platform",
  "demo.dashboard.recentActivity": "Kamakailang Aktibidad",
  "demo.dashboard.time.hoursAgo": "{count}h ang nakalipas",
  "demo.dashboard.time.tomorrowAt": "Bukas nang {time}",

  // ── UGC Deals ──────────────────────────────────────────────────────────
  "demo.deals.subtitle":
    "Subaybayan ang mga post mo at pamahalaan ang mga UGC deal mo.",
  "demo.deals.new": "Bagong UGC Deal",
  "demo.deals.used": "{used}/{limit} UGC deal ang nagamit",
  "demo.deals.stat.totalVideos": "Kabuuang Video",
  "demo.deals.stat.published": "Na-publish",
  "demo.deals.postActivity": "Aktibidad ng Post",
  "demo.deals.yours": "Mga UGC Deal Mo",

  // ── Inspiration ────────────────────────────────────────────────────────
  "demo.inspiration.subtitle":
    "Mga trending na creator, format, at isang AI research agent para sa niche mo.",
  "demo.inspiration.agent": "Research agent",
  "demo.inspiration.agentQuery":
    "\"Ano ang trending sa skincare ngayong linggo?\"",
  "demo.inspiration.trendingFormats": "Mga trending na format",
  "demo.inspiration.format.grwm": "GRWM",
  "demo.inspiration.format.unboxing": "Unboxing",
  "demo.inspiration.format.dayInMyLife": "Isang araw sa buhay ko",
  "demo.inspiration.format.productReview": "Review ng produkto",
  "demo.inspiration.popular": "Sikat sa niche mo",
  "demo.inspiration.niche.skincare": "Skincare",
  "demo.inspiration.niche.beauty": "Beauty",
  "demo.inspiration.niche.fashion": "Fashion",

  // ── Auto Poster ────────────────────────────────────────────────────────
  "demo.planner.subtitle":
    "Planuhin ang content calendar mo at i-schedule ang mga video sa iba't ibang platform.",
  "demo.planner.videosToday": "Video ngayong araw",
  "demo.planner.performance": "Performance",
  "demo.planner.publishedThisWeek": "{count} ang na-publish ngayong linggo",
  "demo.planner.dealColumn": "UGC Deal",
  "demo.planner.done": "tapos",
  "demo.planner.sched": "naka-sched",

  // ── Calendar ───────────────────────────────────────────────────────────
  "demo.calendar.subtitle":
    "Tingnan at pamahalaan ang schedule mo ng pag-post.",
  "demo.calendar.view.month": "Buwan",
  "demo.calendar.view.week": "Linggo",
  "demo.calendar.view.day": "Araw",
  "demo.calendar.monthLabel": "Abril 2026",
  "demo.calendar.upcoming": "Mga Paparating na Post",
  "demo.calendar.upcoming.one.date": "Abr 5, 9:00 AM",
  "demo.calendar.upcoming.one.desc": "GRWM routine sa umaga",
  "demo.calendar.upcoming.two.date": "Abr 5, 12:00 PM",
  "demo.calendar.upcoming.two.desc": "Reel na review ng serum",
  "demo.calendar.upcoming.three.date": "Abr 7, 10:00 AM",

  // ── Editing ────────────────────────────────────────────────────────────
  "demo.editing.subtitle":
    "Ipadala ang raw footage, tanggapin ang na-edit nang post.",
  "demo.editing.newRequest": "Bagong Request",
  "demo.editing.stat.credits": "Credits",
  "demo.editing.stat.openRequests": "Bukas na Request",
  "demo.editing.stat.delivered": "Naihatid",
  "demo.editing.yourRequests": "Mga Request Mo",
  "demo.editing.request.one": "Skincare sa Tag-init: GRWM cut",
  "demo.editing.request.two": "Routine sa Umaga: mga hook variant",
  "demo.editing.request.three": "Date Night: pasada sa caption",
  "demo.editing.status.delivered": "Naihatid",
  "demo.editing.status.inProgress": "Ginagawa pa",
  "demo.editing.status.awaitingCredits": "Naghihintay ng credits",

  // ── Finances ───────────────────────────────────────────────────────────
  "demo.finances.subtitle":
    "Subaybayan ang kita mo sa lahat ng UGC deal.",
  "demo.finances.refreshViews": "I-refresh ang Views",
  "demo.finances.exportCsv": "I-export sa CSV",
  "demo.finances.stat.totalEarned": "Kabuuang Kita",
  "demo.finances.stat.thisMonth": "Ngayong Buwan",
  "demo.finances.stat.avgPerVideo": "Karaniwan kada Video",
  "demo.finances.earningsOverTime": "Kita sa Paglipas ng Panahon",
  "demo.finances.filter.allDeals": "Lahat ng UGC Deal",
  "demo.finances.filter.allTime": "Lahat ng Panahon",
  "demo.finances.filter.mostRecent": "Pinakabago",
  "demo.finances.recentEarnings": "Kamakailang Kita",

  // ── Mga reel card sa likod ng demo ─────────────────────────────────────
  "demo.reel.views": "{count} views",
  "demo.reel.morningRoutine": "Routine sa Umaga",
  "demo.reel.grwmDateNight": "GRWM para sa Date Night",
  "demo.reel.productReview": "Review ng Produkto",
  "demo.reel.dayInMyLife": "Isang Araw sa Buhay Ko",
  "demo.reel.skincareHaul": "Haul ng Skincare",
  "demo.reel.studyWithMe": "Mag-aral Tayo",
  "demo.reel.outfitInspo": "Inspo sa Outfit",
  "demo.reel.cookingHack": "Hack sa Pagluluto",
  "demo.reel.apartmentTour": "Tour ng Apartment",
  "demo.reel.getReady": "Maghanda Tayo",
  "demo.reel.workoutVlog": "Vlog ng Workout",
  "demo.reel.unboxing": "Unboxing",
  "demo.reel.dateNight": "Date Night",
  "demo.reel.haulVideo": "Haul na Video",
  "demo.reel.roomTour": "Tour ng Kwarto",
  "demo.reel.mealPrep": "Meal Prep",

  // ════ PRICING FLOW ══════════════════════════════════════════════════════
  // ── EarningsFlow ────────────────────────────────────────────────────────
  "flow.step": "Hakbang {n} sa {total}",

  "flow.question.volume": "Ilang video ang nagagawa mo kada araw?",
  "flow.hint.volume": "Sa lahat ng brand na katrabaho mo.",
  "flow.question.pay": "Magkano ang base pay mo kada video?",
  "flow.hint.pay":
    "Ang patakang bayad ng brand para sa isang video, bago ang anumang bonus.",
  "flow.question.time": "Gaano katagal ka talaga sa isang video?",
  "flow.hint.time": "Minuto sa bawat hakbang, simula hanggang matapos.",

  "flow.leg.ideate": "Pag-isip nito",
  "flow.leg.film": "Pag-film nito",
  "flow.leg.edit": "Pag-edit nito",
  "flow.leg.post": "Pag-post nito",

  "flow.field.videosPerDay": "Video kada araw",
  "flow.field.videosPerDay.suffix": "= {count} kada buwan",
  "flow.field.basePay": "Base pay kada video",
  "flow.field.minutes.suffix": "min",

  "flow.reveal.heading": "Heto ang buwan mo.",
  "flow.reveal.summary":
    "{videos} video sa loob ng {days} araw, sa {pay} base pay bawat isa.",

  "flow.earn.label": "Kita mo ngayon",
  "flow.earn.footnote": "para sa {hours} oras na trabaho: {minutes} min kada video",

  "flow.capability.edit": "Auto-editing",
  "flow.capability.post": "Auto-posting",
  "flow.capability.warmup": "Auto-warm-up",
  "flow.capability.ideate": "Pag-iisip ng ideya",
  "flow.capability.saved": "−{minutes} min",
  "flow.capability.warmupSaved": "−{minutes} min / account",

  "flow.filming":
    "Sa iyo pa rin ang pag-film: {minutes} minuto kada video. Mga {warmup} minuto ang aabutin ng manu-manong pag-warm up ng isang account; ang Ripple ang gumagawa nito, kaya hindi na kailanman sa iyo mapupunta ang oras na iyon.",

  "flow.stat.hoursBack": "oras na nabawi / buwan",
  "flow.stat.moreVideos": "dagdag na video na kaya mong gawin",
  "flow.stat.allIn": "kada buwan, lahat na",

  "flow.reconciliation":
    "{today} oras → {withRipple} oras. Ang nabawing {saved} oras ay pinapahalagahan sa bilis mo ngayon, {minutesToday} min kada video, hindi sa {minutesWithRipple} na iniiwan ng Ripple. Kailangan mo pa ring may campaign na pupuno sa mga ito.",
  // ── Ang typeform stage ─────────────────────────────────────────────────
  "flow.stage.label": "Alamin kung magkano ang kikitain mo",
  "flow.progress": "Tanong {n} sa {total}: {question}",
  "flow.progressResult": "Ang resulta mo",
  "flow.other": "Iba pa",
  "flow.otherLabel": "Minuto",

  "flow.question.ideate": "Pag-isip nito.",
  "flow.hint.ideate": "Paggawa ng konsepto, ng hook, ng script.",
  "flow.question.film": "Pag-film nito.",
  "flow.hint.film": "Bukas ang camera, sara ang camera.",
  "flow.question.edit": "Pag-edit nito.",
  "flow.hint.edit": "Mga cut, caption, tunog, export.",
  "flow.question.post": "Pag-post nito.",
  "flow.hint.post":
    "Pag-upload, paglagay ng caption at pag-schedule sa bawat platform.",

  "flow.graphic.filmStays": "sa iyo pa rin",

  // ── Ang reveal ─────────────────────────────────────────────────────────
  // ── Ang kabanata ng plan, at ang rekomendasyong hinuhugot dito ──────────
  "flow.question.plan": "Ano ang gusto mong gawin ng Ripple para sa iyo?",
  "flow.question.posted":
    "Ilang video kada buwan ang gusto mong i-post para sa iyo?",
  "flow.hint.posted": "Lahat ng brand, lahat ng platform, pinagsama-sama.",
  "flow.question.edited": "Ilan doon ang gusto mong i-edit para sa iyo?",
  "flow.hint.edited":
    "Mga cut, caption, tunog, export. Ipinapasa sa amin, hindi ikaw ang gagawa.",
  "flow.question.boosted":
    "Ilan ang gusto mong i-warm-up at i-post para sa iyo?",
  "flow.hint.boosted":
    "Pinapainit ng team namin ang mga account mo sa totoong telepono, tapos kami na ang nagpo-post para sa iyo.",
  "flow.question.deals": "Ilang UGC deal ang sabay mong hawak?",
  "flow.hint.deals": "Mga brand na may kontrata ka ngayon.",
  "flow.field.videos.suffix": "video kada buwan",
  "flow.field.exact": "Eksaktong bilang",

  "flow.plan.heading": "Ang plan na kasya sa buwan mo",
  "flow.plan.pick": "{plan} ang bagay sa iyo.",
  "flow.plan.needPosts": "{posts} post kada buwan, {perDay} kada araw",
  "flow.plan.needEdits": "{edits} ang ie-edit para sa iyo",
  "flow.plan.needBoosted": "{boosted} ang boosted, sa {deals} boosted deal",
  "flow.plan.needDeals": "{deals} UGC deal",
  "flow.plan.needCredits": "{credits} credit kada buwan",
  "flow.plan.col.deals": "UGC deal",
  "flow.plan.col.posts": "Post kada araw",
  "flow.plan.col.boosted": "Boosted deal",
  "flow.plan.col.editing": "Pag-edit para sa iyo",
  "flow.plan.col.credits": "Kasamang credit",
  "flow.plan.unlimited": "Walang limitasyon",
  "flow.plan.none": "Wala sa plan na ito",
  "flow.plan.yes": "Kasama",
  "flow.plan.recommended": "Rekomendado",
  "flow.plan.fits": "Kasya ang buwan mo",
  "flow.plan.doesNotFit": "Hindi kasya ang buwan mo",
  "flow.plan.topUp":
    "Kulang ka ng {short} credit. Nagdaragdag ng {credits} ang {pack} top-up at sapat na iyon.",
  "flow.plan.assumption":
    "Ang boosted deal ay hinahango sa bahagi ng mga video mong gusto mong i-boost, at ang bawat boosted post ay pinepresyo sa {platforms} platform.",

  "flow.reveal.withEyebrow": "Ang kikitain mo sa Ripple, sa {plan}",
  "flow.reveal.delta": "{amount} na dagdag bawat buwan",
  "flow.reveal.eyebrow": "Ang kinikita mo ngayon, bago ang Ripple",
  "flow.reveal.hoursLine":
    "Pera iyon na kinikita mo na, at {hours} oras ang halaga nito sa iyo.",
  "flow.reveal.videosLine":
    "{videos} video sa loob ng {days} araw, {minutes} minuto bawat isa.",
  "flow.reveal.impossibleDay":
    "Mas marami pa iyon kaysa sa isang buong araw na trabaho kada araw. Pakisuri ang mga minuto mo?",
  "flow.reveal.takes": "Kinukuha ng Ripple ang {saved} sa {total} minutong iyon.",
  "flow.reveal.savingsHeading": "Kung magkano ang natitipid mo sa bawat plan",
  "flow.reveal.savingsRow":
    "{hours} oras na natitipid kada buwan, katumbas ng {amount}.",
  "flow.reveal.savingsWarmup":
    "Dagdag pa, mga {minutes} minuto ng pag-warm up ng account na hindi mo na gugugulin.",
  "flow.reveal.savingsTie":
    "Pareho lang ang kita sa Max at sa Pro hangga't hindi ka nagpo-post nang higit sa {posts} kada araw. Lampas doon, may hangganan ang Pro at tuloy pa rin ang Max.",
  "flow.reveal.seePlans": "Tingnan kung ano ang makukuha mo sa bawat plan",


  "flow.back": "Bumalik",
  "flow.next": "Susunod",
  "flow.seeResult": "Tingnan kung magkano ang kikitain mo",
  "flow.startOver": "Ulitin mula sa simula",

  // ── PlanEarningsBadge ───────────────────────────────────────────────────
  "badge.cta": "Kumita ng hanggang {amount}+/buwan",
  "badge.why": "Bakit {amount}+/buwan?",
  "badge.assumption":
    "{plan}: {videosPerDay} video/araw × {minutesSaved} min na naka-automate × {days} araw = {hoursBack} oras na nabawi, ibinalik sa {minutesPerVideo} min kada video at {basePay} base pay.",
  "badge.bound.postingCap":
    "Nakabatay sa posting cap ng plan na ito. Magaspang na tantiya; kailangan mo pa rin ng mga campaign.",
  "badge.bound.workingDay":
    "Nakabatay sa 8-oras na araw. Magaspang na tantiya; kailangan mo pa rin ng mga campaign.",
  "badge.bound.brands":
    "Nakabatay sa mga brand na ginamit sa modelo. Magaspang na tantiya; kailangan mo pa rin ng mga campaign.",
  // ── Ang personalisadong badge, matapos ang typeform ────────────────────
  "badge.personal.cta": "Kikita ka ng {amount}/buwan sa {plan}",
  "badge.personal.why": "Paano namin narating ang {amount} na dagdag sa {plan}",
  "badge.personal.today":
    "{videosPerDay} video ang ginagawa mo kada araw, kaya {videosPerMonth} kada buwan sa loob ng {days} araw na ginagamit namin sa modelo. Sa {basePay} bawat isa, iyon ang {monthlyBasePay} na kinikita mo na, para sa {hours} oras na trabaho sa {minutes} minuto kada video.",
  "badge.personal.automates":
    "Kinukuha ng {plan} ang {saved} sa {minutes} minutong iyon. Sa iyo pa rin ang pag-film. Iyon ay {hoursBack} oras kada buwan na nabawi.",
  "badge.personal.reinvest":
    "Pinapahalagahan namin ang mga oras na iyon sa bilis mo ngayon, {minutes} minuto kada video, hindi sa {withRipple} na iniiwan ng Ripple. Iyon ay {extraVideos} pang video, o {extraEarnings}.",
  "badge.personal.noUplift":
    "Walang mapaglalagyan ang mga oras na naitipid sa plan na ito, kaya wala kaming binibilang na dagdag na video ni dagdag na kita.",
  "badge.cap.none":
    "Nagpo-post ang {plan} ng hanggang {postsPerDay} kada araw, {postsPerMonth} kada buwan, at {used} ang gagamitin mo, kaya walang nililimitahan ang plan dito.",
  "badge.cap.headroom":
    "Nagpo-post ang {plan} ng hanggang {postsPerDay} kada araw. {used} na roon ang gagamitin mo, kaya {allowed} pang video lang ang kayang bilhin ng nabawing oras, hindi ang {wanted} na may oras ka sana.",
  "badge.cap.clipped":
    "Nagpo-post ang {plan} ng {postsPerDay} kada araw at {videosPerDay} ang ginagawa mo. Ang mga talagang mailalathala lang ang binilang namin, at wala nang puwang para i-post ang anumang mabibili ng naitipid na oras.",
  "badge.cap.missingLeg":
    "Ina-automate ng {plan} ang {saved} sa {minutes} minuto mo. Sa iyo pa rin ang natitira, at kinukuha rin ng mga plan sa itaas ang pag-edit at pag-isip ng ideya.",
  "badge.personal.caveat":
    "Magaspang na tantiya: kailangan mo pa rin ng mga campaign na pupuno sa mga oras.",
  "badge.personal.warmup":
    "Nakakatipid pa ng mga {minutes} minuto kada buwan ang auto-warm-up, at hindi iyon kasama sa bilang sa itaas.",

  // ── Ang clip lines sa card na umabot na sa hangganan nito ──────────────
  "plan.clip.postingCap":
    "Nagpo-post ang {plan} ng {postsPerDay} kada araw. {videosPerDay} ang sabi mo, kaya {manual} kada araw ang mananatiling manu-mano.",
  "plan.clip.headroom":
    "Puno na sa {used} ang {postsPerDay} kada araw ng {plan}. May puwang pa para sa {allowed}, hindi para sa {wanted} na may oras ka sana.",
  "plan.clip.missingLeg":
    "Ina-automate ng {plan} ang {saved} sa {minutes} minuto mo. Sa iyo pa rin ang pag-edit at pag-isip ng ideya.",
  "plan.clip.full":
    "Sa {videosPerDay} kada araw, puno na ang {plan}. Walang mapaglalagyan ang oras na naitipid nito.",
  "plan.clip.upgrade": "Nagpo-post ang {plan} ng {postsPerDay} kada araw.",
  "plan.clip.ceiling": "Ang Max ang hangganan namin, {postsPerDay} kada araw.",
  "plan.sameAsPro":
    "Pareho lang sa Pro sa dami na ito. Nagbibigay ang Max ng {extraPosts} pang post kada araw para sa araw na kulangin ka na, at nagwa-warm up ito ng {maxAccounts} account set kumpara sa {proAccounts} ng Pro.",


  // ── Ang pinagsasaluhang pricing prose ──────────────────────────────────
  "plan.tagline.lite":
    "Auto-posting at ang buong inspiration library. Walang credits, walang boosted UGC Deal.",
  "plan.tagline.pro":
    "Mga boosted UGC Deal, kasama ang credits para sa hands-on na pag-post at pag-edit.",
  "plan.tagline.max":
    "Ang API-posting na hangganan na hindi mabibili sa Pro: 100 kada araw.",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.
  "plan.inherit": "Lahat ng nasa {plan}, plus:",

  "plan.included.lite.0": "{posts} video upload kada araw",
  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.
  "plan.included.lite.1": "{deals} UGC Deal",
  "plan.included.lite.2":
    "Auto-post sa Instagram, TikTok, YouTube at Facebook",
  "plan.included.lite.3": "{refreshes} view refresh kada araw",
  "plan.included.lite.4": "Batch import mula sa Google Drive",
  "plan.included.lite.5": "Scraper ng video na pagkukunan ng ideya",

  "plan.included.pro.0": "{posts} API post kada araw, walang credit",
  "plan.included.pro.1": "{deals} UGC Deal, boosted o normal",
  "plan.included.pro.2":
    "{boosted} boosted UGC Deal na kasama na, hanggang {ceiling} sa {deals} ang puwedeng boosted",
  "plan.included.pro.3": "{refreshes} view refresh kada araw",
  "plan.included.pro.4":
    "{credits} credits kada buwan para sa premium na pag-post at pag-edit",
  "plan.included.pro.5": "Batch import mula sa Google Drive",
  "plan.included.pro.6": "Scraper ng video na pagkukunan ng ideya",

  "plan.included.max.0": "{posts} API post kada araw, walang credit",
  "plan.included.max.1": "Walang limitasyong UGC Deal, boosted o normal",
  "plan.included.max.2":
    "{boosted} boosted UGC Deal na kasama na, magdagdag pa nang walang limitasyon",
  "plan.included.max.3": "{refreshes} view refresh kada araw",
  "plan.included.max.4":
    "{credits} credits kada buwan para sa premium na pag-post at pag-edit",
  "plan.included.max.5": "Batch import mula sa Google Drive",
  "plan.included.max.6": "Scraper ng video na pagkukunan ng ideya",
  "plan.included.max.7": "AI research agent",
  "plan.included.max.8":
    "Apat na beses ang runway ng planner: 120 bukas na slot kada UGC Deal, hindi 30",

  "plan.notIncludedLite.0":
    "Pag-edit ng video (auto-editing at mga request sa editor)",
  "plan.notIncludedLite.1":
    "Mga boosted UGC Deal (wina-warm up at ipino-post para sa iyo)",

  "plan.railsSummary":
    "Libre ang automatic na pag-post sa bawat plan, at kailangan nito ng account na naka-warm up na, dahil hindi nito wina-warm up ang account para sa iyo. Ang Ripple team ang nagwa-warm up ng mga account mo sa totoong mga telepono at nagpo-post para sa iyo. Para lang sa hands-on na pag-post at sa pag-edit ang credits.",

  "trial.limitSentence": "Matatapos ang trial mo pagkatapos ng {days} araw.",
  "trial.shortLabel": "{days}-araw na libreng trial",
  "trial.includesSentence": "Buong Max access, walang kailangang card.",

  // ─── /editors (pahina ng pag hire ng editor) ────────────────────────────
  "editors.nav.home": "Home ng Ripple",
  "editors.nav.forCreators": "Para sa mga creator",
  "editors.nav.signIn": "Mag sign in",
  "editors.nav.apply": "Mag apply",
  "editors.cta.apply": "Mag apply bilang editor",
  "editors.hero.eyebrow": "Marketplace ng mga editor ng Ripple",
  "editors.hero.titleLine1": "Kunin ang trabaho.",
  "editors.hero.titleLine2": "I edit mo. Bayad ka.",
  "editors.hero.body":
    "Nagpapasa ang mga creator ng Ripple ng short form na footage na kailangan ng editor. Ikaw ang pumipili ng trabaho mula sa live na pila, naghahatid ka bago matapos ang window, at kumikita ka ng credits na nawi withdraw bilang dolyar.",
  "editors.hero.seeNumbers": "Tingnan ang mga numero",
  "editors.specs.heading": "Ang trabaho, nakasulat",
  "editors.specs.pay": "Bayad kada naihatid na edit",
  "editors.specs.credit": "Isang credit",
  "editors.specs.claims": "Aktibong claim, pinakamarami",
  "editors.specs.delivery": "Window ng paghahatid",
  "editors.specs.deliveryValue": "{hours} MULA SA CLAIM",
  "editors.trace.label": "Pila ng edit / live na trace",
  "editors.loop.idx": "01 / Ang siklo",
  "editors.loop.title": "Apat na hakbang, walang meeting",
  "editors.loop.note":
    "Walang brief na hahabulin at walang kliyenteng sisingilin. Ang pila na ang buong relasyon.",
  "editors.steps.apply.title": "Mag apply nang isang beses",
  "editors.steps.apply.body":
    "Mag sign up sa Ripple at mag apply sa iisang pahina. May taong nagrerepaso sa bawat aplikasyon, kaya manual ang approval, hindi instant.",
  "editors.steps.claim.title": "Kumuha mula sa pila",
  "editors.steps.claim.body":
    "Nagpapasa ang mga creator ng footage na kailangan ng editor at napupunta ang mga trabaho sa isang shared na pila. Kunin ang bagay sa iyo, hanggang {max} nang sabay sabay.",
  "editors.steps.deliver.title": "Ihatid sa loob ng {hours} oras",
  "editors.steps.deliver.body":
    "Nagsisimula ang orasan kapag kinuha mo ang trabaho, hindi kapag na post ito. Nakasulat na ang deadline sa trabaho sa sandaling kunin mo ito.",
  "editors.steps.balance.title": "Panoorin ang paggalaw ng balanse",
  "editors.steps.balance.body":
    "Bawat naihatid na edit ay nagdaragdag ng {credits} credits sa balanse mo bilang editor, at ang isang credit ay isang dolyar.",
  "editors.money.idx": "02 / Ang pera",
  "editors.money.title": "Isang edit, hati hati",
  "editors.money.note":
    "Apat na linya lang ang buong price list, at bawat pigura ay ang numerong talagang ipinatutupad ng sistema.",
  "editors.rate.heading": "Rate card / kada edit",
  "editors.rate.creatorPays": "Binabayaran ng creator",
  "editors.rate.youEarn": "Kinikita mo",
  "editors.rate.rippleKeeps": "Napupunta sa Ripple",
  "editors.rate.oneCredit": "1 credit",
  "editors.rate.creditValue": "{value} USD",
  "editors.rate.withdrawal":
    "Naiipon ang credits sa balanse mo bilang editor habang naghahatid ka. Kapag gusto mo ng cash, humihiling ka ng withdrawal. Ang paghiling ay hindi nagpapadala ng pera. Manu mano binabayaran ng Ripple ang PayPal mo, kaya hindi ito instant. Walang auto pay, walang SLA. Ang minimum ay {minimum} credits. Kailangan munang naka file ang tax form (W-9 sa US, W-8BEN sa labas nito).",
  "editors.discipline.idx": "03 / Ang disiplina",
  "editors.discipline.title": "Ang pila ang nagbabantay ng oras",
  "editors.discipline.note":
    "Ang mahigpit na limitasyon ang gumagawang totoo sa trabaho: bawat trabaho sa pila ay pondado, may deadline, at pwedeng i refund.",
  "editors.rules.claims.title": "Aktibong claim nang sabay",
  "editors.rules.claims.body":
    "Maghatid ng isa para makakuha ng isa pa. Sinisigurado ng limitasyon na bawat kinuhang trabaho ay talagang natatapos.",
  "editors.rules.claimWindow.title": "Window ng claim",
  "editors.rules.claimWindow.body":
    "Ang trabahong walang kumukuha ay kinakansela at isinasauli ang bayad sa creator. Hindi nababarahan ang pila ng patay na trabaho.",
  "editors.rules.delivery.title": "Deadline ng paghahatid",
  "editors.rules.delivery.body":
    "Sinusukat mula sa pagkuha mo. Kapag lumagpas ka, babalik ang trabaho sa pila, kaya kunin lang ang kaya mong tapusin.",
  "editors.rules.parity.title": "Credits patungong dolyar",
  "editors.rules.parity.body":
    "Ang isang credit ay isang US dolyar. Ang rate sa trabaho ay ang rate sa balanse mo, walang kailangang unawain pa.",
  "editors.closing.title": "Bukas ang pila.",
  "editors.closing.alreadyApproved": "Aprubado ka na?",
  "editors.footer.wordmark": "Ripple / mga editor",
  "editors.footer.privacy": "Privacy",
  "editors.footer.terms": "Mga tuntunin",
} satisfies Namespace;
