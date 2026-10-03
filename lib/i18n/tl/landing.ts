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
  "nav.autoPosting": "Awtomatikong pag-post",
  "nav.autoWarmup": "Awtomatikong warmup",
  "nav.editing": "Pag-edit",
  "nav.pricing": "Presyo",
  "nav.forEditors": "Para sa mga editor",
  "nav.signIn": "Mag-sign in",
  "nav.getStarted": "Magsimula na",
  "nav.toggleMenu": "Buksan o isara ang menu",

  // ─── Hero ──────────────────────────────────────────────────────────────────
  "hero.heading": "10x ang UGC workflow mo",
  "hero.paragraph":
    "Pagod ka nang maging alipin ng UGC? Si papa na ang bahala. Wa-warm up ng Ripple ang mga account mo, magpo-post sa lahat ng platform, at kahit ang editing. Kung ginagawa mo pa rin lahat ng ito mag-isa, luto ka na *whip sounds*",
  "hero.cta": "Simulan ang libreng trial mo",

  // ─── The word stack (the second section) ────────────────────────────────
  "wordStack.heading": "Apat na ginagawa ng Ripple habang nagshu-shoot ka",
  "wordStack.editing": "pag-edit",
  "wordStack.warmup": "warmup",
  "wordStack.posting": "pag-post",
  "wordStack.inspo": "inspo",
  "statement.heading": "Ikaw ang bahala sa filming, kami na sa…",
  "statement.l1": "ikaw ang bahala sa",
  "statement.accent": "pag-film",
  "statement.l2": ", kami na",
  "statement.l3": "sa…",

  // ─── The Hall of Fame (body is the owner's lorem-ipsum placeholder) ─────
  "hallOfFame.h1": "Ginawa para sa mga UGC creator",
  "hallOfFame.h2": "ng isang UGC",
  "hallOfFame.accent": "creator",
  // A different lorem passage from the English one on purpose: the Filipino
  // catalogue test rejects any sentence copied verbatim from English, and a
  // placeholder is still a placeholder in another passage.
  "hallOfFame.body":
    "Yo, ako si Eason. Apat na buwan na akong UGC creator, at sa simula ay hirap akong maglabas ng mga video nang tuloy-tuloy at gumawa ng magagandang video. Alam ko ang pakiramdam ng pakikipagbuno sa workflow at pagharap sa lahat ng problemang ito. Kung makikita mo ang larawan mo sa kaliwa, parangal lang iyon. Gusto kong parangalan ang mga UGC creator na handang ilabas ang sarili at gumawa ng mga rage-bait at nakakalokang video lol.\n\nMalamang libu-libong oras na ang ginugol ko sa pagpino ng tool na ito para maging madali at intuitive itong gamitin ng mga UGC creator sa pag-optimize ng bawat bahagi ng workflow nila. Napakaraming bagay ang pinag-isipan ko para sa produktong ito, at gusto kong ito ang maging pinakamahusay na creator workflow product. Kung may kahit anong feedback ka, malaking bagay iyon. Para sa iyo ang produktong ito. Alay ito ng passion ko sa pagtulong sa mga UGC creator. Subukan mo.",
  "hallOfFame.fieldLabel": "Mga larawan ng mga UGC creator na gawa sa mga particle",
  "hallOfFame.fieldTag": "UGC Hall of Fame",

  // ─── The word stack's phone screens ─────────────────────────────────────
  "wordStack.scene.newPost": "Bagong post",
  "wordStack.scene.post": "I-post",
  "wordStack.scene.posted": "Na-post na",
  "wordStack.scene.caption": "3 araw sa Tulum, puro phone ang gamit",
  "wordStack.scene.saved": "Naka-save",
  // ─── The interludes: the owner's three paragraphs (see en/landing/page.ts) ──
  "wordStack.interlude.ideation.heading": "Ripple Ideation",
  "wordStack.interlude.ideation.body": "Gusto mo bang tumigil sa doomscrolling para lang makahanap ng ideas? May library ang Ripple ng viral na UGC formats, videos, at creators na nagre-refresh araw-araw, may auto generated scripts pa, kaya madaling makahanap ng viral videos para sa UGC deal mo, sa niche mo, o mag-test ng ibang formats.",
  "wordStack.interlude.editing.heading": "Ripple Auto Editing",
  "wordStack.interlude.editing.body": "Alam kong nakahiga ka sa kama mo habang nag-e-edit ng videos tapos inaabot ka ng ilang oras. Literal na ako 'yan 4 months ago. Alam mong sobrang sayang ng oras pero ginagawa mo pa rin. Paalam na sa ganung kalokohan. May network ang Ripple ng editors na specialized sa UGC. Ipadala mo lang ang clips mo, ibang resources, at isang reference video, at ibabalik nila sa'yo within 24 hours.",
  "wordStack.interlude.warmupPosting.heading": "Ripple Auto Warmup + Posting",
  "wordStack.interlude.warmupPosting.body": "Pwede ba kitang sipain? Oh.. hindi? E bakit mo hinahayaang gawin 'yan sa'yo ng UGC. Alam kong sobrang oras ang ginugugol mo sa warmup at posting araw-araw. TikTok, Instagram, YouTube, at ngayon Facebook pa rinnnn? Bakit ba kailangan kong mag-post ng brainrot para sa mga boomer na 'to?? Anyway, ang Ripple ang una at nag-iisang software na nag-a-auto warmup at posting mula sa phone farms para sa UGC na walang epekto sa views, hindi tulad ng ibang platforms na gumagamit ng API. Mas ligtas ito at mas maganda ang performance kaysa sa pag-post gamit ang API, dahil lahat ay nangyayari sa totoong mga telepono.",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  "brandRibbon.label": "ginagamit ng mga creator sa:",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.costEyebrow": "At kung magkano ang halaga",
  "pricing.trialCtaMax": "Simulan ang libreng trial mo",
  "pricing.trialNoCard": "Walang kailangang card.",
  "pricing.trialFinePrint":
    "Libre sa loob ng {days} araw. Kasama ang 5 video, editing, account warm-up, at pag-post.",
  "pricing.badgeMostPopular": "PINAKASIKAT",
  "pricing.badgePowerCreator": "POWER CREATOR",
  "pricing.perMonthUnit": "/buwan",
  "pricing.yearlyBilling": "o ${monthly}/buwan kung taunan ang bayad, ${total} sa isang taon, {percent}% off",
  "pricing.choose": "Piliin ang {plan}",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "I-automate ang UGC content workflow mo.",
  "footer.product": "Produkto",
  "footer.pricing": "Presyo",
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
  "flow.question.edited":
    "Ilang video kada buwan ang gusto mong i-edit para sa iyo?",
  "flow.hint.edited":
    "Mga cut, caption, tunog, export. Ipinapasa sa amin, hindi ikaw ang gagawa.",
  "flow.question.boosted":
    "Ilang video kada buwan ang gusto mong i-warm-up at i-post para sa iyo?",
  "flow.hint.boosted":
    "Pinapainit ng team namin ang mga account mo sa totoong telepono, tapos kami na ang nagpo-post para sa iyo.",
  "flow.question.deals": "Ilang UGC deal ang sabay mong hawak?",
  "flow.hint.deals": "Mga brand na may kontrata ka ngayon.",
  "flow.field.videos.suffix": "video kada buwan",
  "flow.field.exact": "Eksaktong bilang",

  "flow.plan.heading": "Ang plan na kasya sa buwan mo",
  "flow.plan.pick": "{plan} ang bagay sa iyo.",
  "flow.plan.why":
    "Nagpo-post ang {plan} ng hanggang {posts} kada araw, sakto sa {videos} kada araw na dadalhin nito sa iyo.",
  "flow.plan.whyMax":
    "Hihigit ka sa {proPosts} kada araw na limitasyon ng Pro, kaya Max.",
  "flow.plan.whyMaxDeals":
    "May {deals} kang UGC deal at humihinto ang Pro sa {proDeals}, kaya Max.",
  "flow.plan.whyMaxBoosted":
    "May {deals} kang boosted deal. Kasama na sa Max ang {maxIncluded}, kasama sa Pro ang {proIncluded} at may bayad na {credits} credit kada buwan sa bawat sobra, mula sa parehong credit na pambayad sa pag-edit mo.",
  "flow.plan.whyMaxCredits":
    "Kailangan ng buwan mo ng {needed} credit at {proIncluded} lang ang kasama sa Pro, kaya Max ito.",
  "flow.plan.whyMaxEdits":
    "Kasya ang buwan mo sa Pro, pero dadalhin ka ng Max sa {maxVideos} video kada araw, hindi {proVideos}.",
  "flow.plan.fig.posts": "video kada buwan",
  "flow.plan.fig.edited": "ie-edit para sa iyo",
  "flow.plan.fig.boosted": "boosted",
  "flow.plan.fig.deals": "deal",
  "flow.plan.fig.credits": "credit",
  "flow.plan.col.deals": "Max na UGC deal",
  "flow.plan.col.posts": "Post kada araw",
  "flow.plan.col.boosted": "Kasamang boosted deal",
  "flow.plan.col.editing": "Pag-edit na ginagawa para sa iyo",
  "flow.plan.col.credits": "Credit kada buwan",
  "flow.plan.dealsRoom": "Kasya ang {possible}, {asked} ang hawak mo",
  "flow.plan.creditsEdits": "Mag-eedit ng {edits} sa {asked} mo",
  "flow.plan.creditsEditsPack":
    "Mag-eedit ng {edits} sa {asked} mo, +{credits} mula sa pack",
  "flow.plan.unlimited": "Walang limitasyon",
  "flow.plan.none": "Wala sa plan na ito",
  "flow.plan.yes": "Kasama",
  "flow.plan.boostedTipLabel": "Ano ang boosted deal?",
  "flow.plan.boostedTip":
    "Ang boosted deal ay UGC deal na Ripple ang nagpapatakbo para sa iyo: ang team namin ang nagwa-warm up ng mga account mo sa totoong phone at nagpo-post ng mga video mo, kaya pag-film lang ang gagawin mo. Hiwalay ang pag-edit — kasama ito sa Pro at Max, hindi sa boost.",
  // 2026-09-04, owner: "next to the credits have an i that breaks down how
  // many videos those credits will get you". Every {token} is derived by
  // lib/pricing/credit-breakdown.ts; no percent, because pack prices live in
  // Stripe. See en/landing/pricing.ts.
  "flow.plan.creditsTipLabel": "Ano ang nabibili ng credits mo",
  "flow.plan.creditsTip.full":
    "{full} video na na-edit, na-warm up at na-post sa {platforms} platform",
  "flow.plan.creditsTip.boostOnly":
    "{boostOnly} video na na-warm up at na-post, walang editing",
  "flow.plan.creditsTip.free":
    "Libre ang normal na pag-post, hanggang {posts} kada araw",
  "flow.plan.recommended": "Rekomendado",
  "flow.plan.fits": "Kasya ang buwan mo",
  "flow.plan.doesNotFit": "Hindi kasya ang buwan mo",
  "flow.plan.boostedHeading":
    "Ano ang boosted deal",
  "flow.plan.boosted.what":
    "Ang team namin ang nagwa-warm up ng totoong mga telepono at inilalabas ang video mo sa {platforms} platform nang sabay.",
  "flow.plan.boosted.notYours":
    "Ang mga telepono namin ang nagwa-warm up at naglalabas ng video mo sa {platforms} platform, {credits} credit kada video. Wala kang hiniling sa ngayon.",
  "flow.plan.boosted.yours": "{boosted} boosted kada buwan, {credits} credit",
  "flow.plan.creditsHeading":
    "Para saan ang credits",
  "flow.plan.credits.edits":
    "Sa {plan}, ine-edit ng credits mo ang {covered} sa mga video mo kada buwan.",
  "flow.plan.credits.editsPack":
    "Sa {plan}, ine-edit ng credits mo ang {covered} sa mga video mo kada buwan, at sasagutin ng {credits} credit na pack ang natitira.",
  "flow.plan.credits.packs":
    "Kulang pa? Mas malaki ang credit pack, mas mura kada credit.",

  "flow.plan.credits.nothing":
    "Walang credit na nagagamit ang buwan mo. Libre ang normal na pag-post.",
  "flow.reveal.withEyebrow": "Ang kikitain mo sa Ripple, sa {plan}",
  "flow.reveal.delta": "{amount} na dagdag bawat buwan",
  "flow.reveal.eyebrow": "Ang kinikita mo ngayon, bago ang Ripple",
  "flow.reveal.impossibleDay":
    "Mas marami pa iyon kaysa sa isang buong araw na trabaho kada araw. Pakisuri ang mga minuto mo?",
  "flow.reveal.takes": "Kinukuha ng Ripple ang {saved} sa {total} minutong iyon.",
  "flow.reveal.savingsTie":
    "Para sa buwang inilarawan mo, pareho ang oras na ibinabalik ng Max at ng Pro. Hanggang {posts} post kada araw lang ang Pro; lampas doon, Max na ang kailangan mo.",
  "flow.plan.maxEdits":
    "Nag-eedit ang Max ng {edits} pang video kada buwan para sa iyo kaysa sa Pro.",
  "flow.plan.proEnough":
    "Mag-eedit ang Max ng {edits} pa para sa iyo kada buwan, pero {videos} pa rin kada araw ang gagawin mo. Sapat na ang Pro.",
  "flow.plan.noEditingTie":
    "Hindi ka humingi ng editing, kaya pareho ang oras na ibinabalik ng Pro at Max.",
  "flow.result.jump": "Ngayon, at kasama ang Ripple",
  "flow.result.plan":
    "Ang plan mo",
  "flow.result.cards": "Magkano ito",
  "flow.plan.vaHeading": "VA kontra Ripple",
  "flow.plan.va.other": "VA / API",
  "flow.plan.va.ripple": "Ripple",
  "flow.plan.va.row.post": "Bawat post",
  "flow.plan.va.other.post": "{rate} / platform",
  "flow.plan.va.ripple.post": "{rate} lahat ng {platforms}",
  "flow.plan.va.row.month": "Buwan mo",
  "flow.plan.va.row.vpn": "VPN drop",
  "flow.plan.va.other.vpn": "Shadowban",
  "flow.plan.va.ripple.vpn": "Ligtas",

  "flow.result.next.plan":
    "Aling plan ang bagay",
  "flow.result.next.cards":
    "Tingnan lahat ng plan",
  "flow.jump.cap":
    "{cap} kada araw ang posting limit ng {plan}, at hindi kami mangangako ng bilang na walang plan na kayang ilabas.",
  "flow.plan.diagram.video":
    "Ang video mo",
  "flow.plan.diagram.phones":
    "Mga telepono ng Ripple",
  "flow.plan.diagram.instagram":
    "Instagram",
  "flow.plan.diagram.tiktok":
    "TikTok",
  "flow.plan.diagram.youtube":
    "YouTube",
  "flow.plan.diagram.facebook":
    "Facebook",
  "flow.plan.diagram.perPlatform":
    "{credits} credits",
  "flow.plan.diagram.perVideo":
    "{credits} credits kada video",
  "flow.plan.tile.edit":
    "Isang edit",
  "flow.plan.tile.editCost":
    "{credits} credits kada video",
  "flow.plan.tile.boost":
    "Isang boosted post",
  "flow.plan.tile.boostCost":
    "{credits} credits kada platform",
  "flow.plan.bar.edits":
    "{count} edit",
  "flow.plan.bar.boosted":
    "{count} boosted video",
  "flow.plan.bar.deals": "{count} dagdag na boosted deal",
  "flow.plan.bar.left":
    "Natitira: {edits} pang edit o {boosted} pang boosted video",
  "flow.plan.bar.topUp":
    "{credits} mula sa credit pack",
  "flow.plan.bar.topUpVideos":
    "{credits} mula sa credit pack, {videos} pa kada araw",
  "flow.plan.bar.included":
    "{credits} kasama na",
  "flow.plan.freePosting":
    "Libre ang normal na pag-post, hanggang {posts} kada araw.",
  "flow.jump.checkMinutes":
    "Tingnan mo ulit ang minuto mo.",
  "flow.capacity.scenario": "Sa parehong dami: {same}/buwan. Sa {deals} aktibong Deal ({videos} video/araw), kung pareho ang dami ng video bawat Deal, bayad, at oras bawat video: halimbawang {scenario}/buwan. {limit}",
  "flow.capacity.proLimit": "Hanggang 5 Deal ang Pro.",
  "flow.capacity.maxLimit": "Walang limitasyon sa Deal ang Max; halimbawa lang ang 10 Deal, hindi garantiya.",
  "flow.jump.timeHeading":
    "Saan napupunta ang oras ng isang video",
  "flow.jump.leg.ideate":
    "Maghanap ng ideya",
  "flow.jump.leg.film":
    "Mag-film",
  "flow.jump.leg.edit":
    "Mag-edit",
  "flow.jump.leg.post":
    "Warm up at pag-post",
  "flow.jump.minutes":
    "{minutes} min",
  "flow.jump.rowToday":
    "Ngayon",
  "flow.jump.rowPlan":
    "Sa {plan}",
  "flow.jump.rippleDoes":
    "Ito ang ginagawa ng Ripple",
  "flow.jump.timeSummary":
    "{today} minuto ang isang video sa iyo ngayon. Sa {plan}, {planMinutes} na lang.",
  "flow.jump.videosHeading":
    "Video kada araw",
  "flow.jump.capMark":
    "Hanggang {cap} lang",
  "flow.jump.hoursBack":
    "{hours} oras na bumabalik kada buwan.",
  "flow.jump.dealsHeading": "Mga UGC deal na kaya mong hawakan",
  "flow.jump.dealsMore": "May puwang pa para sa {count} sa {plan}, sa sarili mong ritmo.",
  "flow.jump.dealsSame":
    "Kaya ng {plan} ang mga deal na hawak mo ngayon, may puwang pang mag-post nang mas marami sa bawat isa.",
  "flow.jump.dealsNone":
    "Sabihin mo ang bilang ng deal mo para makita kung ilan pa ang kaya mo.",
  "flow.jump.dealsMoreTiles": "+{count} pa",
  "flow.jump.editedOf": "{covered} sa {requested} ang ie-edit para sa iyo.",
  "flow.jump.editedNone":
    "Hindi ka humingi ng pag-edit, kaya sa iyo pa rin ito. Ie-edit ito ng {plan} para sa iyo kahit kailan mo gusto.",
  "flow.jump.asked": "{count} ang hiniling",
  "flow.cards.lead":
    "{plan} ang pinili namin para sa buwan mo. Narito ang tatlo.",
  "flow.cards.billedYearly":
    "Taunang bayad, ${total} kada taon, {percent}% tipid",
  "flow.cards.monthly":
    "Buwanan",
  "flow.cards.yearly":
    "Taunan",
  "flow.cards.intervalAria":
    "Ipakita ang taunang presyo sa halip na buwanan",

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
  "plan.line.lite.0": "{posts} upload kada araw",
  "plan.line.lite.1": "{deals} UGC deal",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "{refreshes} view refresh kada araw",
  "plan.line.lite.4": "Batch import mula sa Google Drive",
  "plan.line.pro.0": "{posts} API post kada araw",
  "plan.line.pro.1": "{deals} UGC deal, {boosted} Boosted phone post kasama",
  "plan.line.pro.2": "Video editing na gawa para sa iyo",
  "plan.line.pro.3": "{credits} credits kada buwan",
  "plan.line.pro.4": "Inspiration library",
  "plan.line.max.0": "{posts} API post kada araw",
  "plan.line.max.1": "Unlimited UGC deal, {boosted} Boosted phone post",
  "plan.line.max.2": "Video editing na gawa para sa iyo",
  "plan.line.max.3": "{credits} credits kada buwan",
  "plan.line.max.4": "AI research agent",
  "plan.not.lite.0": "Video editing",
  "plan.not.lite.1": "Boosted phone posting",
  "plan.not.pro.0": "AI research agent",
  "plan.getHeading": "Ang makukuha mo",
  "plan.notHeading": "Hindi kasama",
  "plan.recommendedForYou": "Inirerekomenda para sa iyo",
  "plan.railsTipLabel": "Tungkol sa pag-post gamit ang phone at walang phone",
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
  // ─── Testimonials (the band between the still deep and the floor) ───────
  // The five quotes themselves are NOT here: a testimonial is a quotation and
  // is rendered lang="en". See lib/i18n/en/landing/testimonials.ts.
  "compare.heading": "Mga VA at scheduler kontra Ripple",
  "compare.row.post": "Isang video",
  "compare.row.edit": "Edit",
  "compare.row.warmup": "Warmup",
  "compare.row.vpn": "VPN drop",
  "compare.va.post": "Mano-mano",
  "compare.va.edit": "Dagdag na bayad",
  "compare.va.warmup": "Mano-mano",
  "compare.va.vpn": "Panganib sa VPN",
  "compare.buffer.post": "Iskedyul",
  "compare.repurpose.post": "Kopya",
  "compare.ripple.post": "Isang post",
  "compare.no": "Hindi",
  "compare.yes": "Oo",
  "compare.buffer.vpn": "Panganib sa API",
  "compare.repurpose.vpn": "Panganib sa API",
  "compare.ripple.vpn": "Ligtas",
  "testimonials.heading": "Mga creator na umaandar sa Ripple",
  "testimonials.role": "Creator ng UGC",
  "testimonials.readMore": "Basahin ang iba pa",
  "testimonials.readLess": "Bawasan ang ipinapakita",
  // ─── FAQ (above the floor): see lib/i18n/en/landing/faq.ts ───────────
  "faq.eyebrow": "FAQ",
  "faq.heading": "Mga tanong, sinagot.",
  "faq.lede": "Paano gumagana ang posting, warmup at editing, at magkano ang mga ito. Para sa iba pa, gamitin ang Contact sa ibaba.",
  "faq.group.start": "Pagsisimula",
  "faq.group.posting": "Posting at warmup",
  "faq.group.editing": "Editing",
  "faq.group.plans": "Mga plan at credit",
  "faq.group.accounts": "Mga account at suporta",
  "faq.start.what.q": "Ano ang Ripple?",
  "faq.start.what.a": "Ang Ripple ay workflow tool para sa mga UGC creator. Iiskedyul mo ang mga video mo at ipo-post ito ng Ripple sa sarili mong mga account. Ipapadala mo ang raw clips sa mga editor at babalik sa iyo ang tapos na video. Makikita mo ang views at kita mo sa iisang lugar.",
  "faq.start.platforms.q": "Saang mga platform nagpo-post ang Ripple?",
  "faq.start.platforms.a": "Instagram, TikTok, YouTube at Facebook. Ikinokonekta mo ang bawat isa sa Accounts panel, gamit ang sariling login ng platform na iyon.",
  "faq.posting.how.q": "Paano gumagana ang posting?",
  "faq.posting.how.a": "Mag-upload ng video, isulat ang caption, piliin ang mga account at oras. Ipo-post ito ng Ripple para sa iyo sa oras na iyon. Kasama ang normal posting sa bawat plan at hindi ito kailanman gumagastos ng credit, hanggang sa daily limit ng plan mo.",
  "faq.posting.warmup.q": "Paano gumagana ang warmup?",
  "faq.posting.warmup.a": "Kasama ng boosted posting ang warmup. Ang Ripple team ang nagwa-warm up ng mga account mo sa totoong mga phone at nagpo-post para sa iyo, kaya wala kang kailangang iiskedyul o i-publish. Ang boosted UGC deal ay deal na tumatakbo sa boosted posting. Kasama sa Pro ang {proBoosted} boosted UGC deal at sa Max ang {maxBoosted}. Walang warmup ang normal posting, kaya kailangan nito ng account na naka-warm up na.",
  "faq.editing.how.q": "Paano gumagana ang editing?",
  "faq.editing.how.a": "Ilagay ang raw clips mo sa isang post at ipadala sa mga Ripple editor, o sa sarili mong assigned editor. Magpadala ng isang video, o marami nang sabay. Babalik ang tapos na video sa post, at libre at walang limit ang revisions. Ang Ripple editors ay {editCredits} credit bawat video, na kinukuha pagpadala mo ng job. Walang credit ang assigned editor mo.",
  "faq.editing.time.q": "Gaano katagal ang isang edit?",
  "faq.editing.time.a": "Kapag may editor nang kumuha ng job mo, babalik ang tapos na video sa loob ng {deliveryHours} oras. Kung walang editor na kumuha nito sa loob ng {claimHours} oras, kakanselahin ito at babalik ang mga credit mo.",
  "faq.plans.price.q": "Magkano ang Ripple?",
  "faq.plans.price.a": "Ang Lite ay {lite} kada buwan, ang Pro ay {pro} at ang Max ay {max}. Kasama sa bawat plan ang normal posting sa lahat ng apat na platform. Dagdag ng Pro at Max ang editing at boosted posting. Walang libreng plan.",
  "faq.plans.credits.q": "Ano ang mga credit?",
  "faq.plans.credits.a": "Ang isang credit ay isang US dollar. Dalawang bagay lang ang binabayaran ng credits: ang Ripple editors, {editCredits} credit bawat video, at boosted posting, {boostedCredits} credit sa bawat platform na pupuntahan ng video. May {proCredits} credit kada buwan ang Pro at {maxCredits} ang Max. Hindi nag-e-expire ang credits. Walang credits ang Lite.",
  "faq.plans.trial.q": "May libreng trial ba?",
  "faq.plans.trial.a": "Oo. {days} araw ng buong Max access, hindi kailangan ng card. May kasama itong sapat na credits para sa {posts} video na na-edit at na-post gamit ang boosted posting. Pagkatapos ng {days} araw, pipili ka ng plan para magpatuloy. Walang awtomatikong singil.",
  "faq.plans.cancel.q": "Puwede ba akong mag-cancel kahit kailan?",
  "faq.plans.cancel.a": "Oo. Buksan ang Billing, pindutin ang Cancel subscription at kumpirmahin sa Stripe page na bubukas. Doon mo rin mapapalitan o mada-downgrade ang plan mo.",
  "faq.accounts.safe.q": "Ligtas ba ang account ko?",
  "faq.accounts.safe.a": "Hindi kailanman hihingin ng Ripple ang mga password mo sa social media. Nagla-log in ka sa sariling page ng bawat platform, kaya hindi umaabot sa amin ang password mo. Naka-encrypt gamit ang AES-256-GCM ang mga access token na hawak namin.",
  "faq.accounts.support.q": "Paano ako makakakuha ng tulong?",
  "faq.accounts.support.a": "Bawat creator ay may private Discord channel kasama ang Ripple team. Nasa Support page ng app ang mabilis na mga sagot at isang click papunta sa channel na iyon. Hindi pa naka-sign up? Gamitin ang Contact sa ibaba.",
} satisfies Namespace;
