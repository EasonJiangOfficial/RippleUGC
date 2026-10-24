/**
 * URDU — the `landing` namespace. A translation of `lib/i18n/en/landing/`
 * (page.ts + demo.ts + pricing.ts, spread into ONE flat namespace by its
 * index). The English side stays the source of truth for which keys exist;
 * this file is ONE file per language because translation parallelises by
 * LANGUAGE, not by component.
 *
 * Register: plain, warm marketing Urdu aimed at a UGC creator or video editor
 * in Pakistan, with the loanwords people actually say (ویڈیو، کنٹینٹ،
 * شیڈول، کیپشن، اکاؤنٹ، ڈیش بورڈ، پلیٹ فارم، اپ لوڈ).
 *
 * ⛔ Latin script, untranslated: brand and product names (RippleUGC, Ripple,
 * Instagram, TikTok, YouTube, Facebook, Google Drive, Benson), plan tier names
 * (Lite, Pro, Max), container formats (MP4, MOV, WebM), API, AI, CSV, GRWM,
 * UGC, the hashtag string `#skincare` and the sample address
 * `you@company.com`.
 * ⚠️ NO em dashes in any VALUE below: __tests__/copy/no-emdash-ui.test.ts.
 * ⚠️ NO raw bidi control characters (U+200E, U+200F, U+202A-U+202E). The
 * LOGICAL order below is the correct one. `lib/i18n/catalogue.ts` already
 * wraps every interpolated value in FSI…PDI for RTL locales, which is what
 * keeps `${price}` from rendering as `price$` — so the `$` stays exactly where
 * English put it, beside its token, and is never moved by hand.
 */
import type { Namespace } from "../catalogue";

export const landing = {
  // ─── Nav ────────────────────────────────────────────────────────────────
  "nav.autoPosting": "آٹو پوسٹنگ",
  "nav.inspiration": "انسپریشن",
  "nav.editing": "ایڈیٹنگ",
  "nav.pricing": "قیمتیں",
  "nav.forEditors": "ایڈیٹرز کے لیے",
  "nav.signIn": "سائن ان",
  "nav.getStarted": "شروع کریں",
  "nav.toggleMenu": "نیویگیشن مینو کھولیں یا بند کریں",

  // ─── Hero ──────────────────────────────────────────────────────────────────
  "hero.heading": "اپنا UGC ورک فلو 10x کریں",
  "hero.paragraph": "UGC کا غلام بن کر تھک گئے؟ پاپا کو کرنے دیں۔ Ripple ہر پلیٹ فارم پر آپ کی ویڈیوز آٹو پوسٹ کرے گا، آپ کو وائرل آئیڈیاز دے گا، اور ایڈیٹنگ بھی سنبھال لے گا۔ اگر آپ یہ سب خود کر رہے ہیں تو آپ گئے کام سے *whip sounds*",
  "hero.cta": "اپنا مفت ٹرائل شروع کریں",

  // ─── The word stack (the second section) ────────────────────────────────
  "wordStack.heading": "آپ شوٹ کریں، Ripple یہ چار کام کرتا ہے",
  "wordStack.editing": "ایڈیٹنگ",
  "wordStack.views": "ویوز",
  "wordStack.posting": "پوسٹنگ",
  "wordStack.inspo": "انسپو",
  "statement.heading": "فلمنگ آپ سنبھالیں، باقی ہم…",
  "statement.l1": "آپ سنبھالیں",
  "statement.accent": "فلمنگ",
  "statement.l2": "، باقی سب",
  "statement.l3": "ہم…",

  // ─── The Hall of Fame (body is the owner's lorem-ipsum placeholder) ─────
  "hallOfFame.h1": "UGC کری ایٹرز کے لیے بنایا گیا",
  "hallOfFame.h2": "ایک UGC",
  "hallOfFame.accent": "کریئیٹر کا بنایا ہوا",
  "hallOfFame.body":
    "یو، میں Eason ہوں۔ میں 4 مہینے سے UGC کری ایٹر ہوں اور شروع میں مجھے مسلسل ویڈیوز ڈالنے اور اچھی ویڈیوز بنانے کے لیے بہت جدوجہد کرنی پڑی۔ میں جانتا ہوں ورک فلو سے لڑنا اور ان سب مسائل سے نمٹنا کیسا لگتا ہے۔ اگر بائیں طرف آپ کو اپنی تصویر نظر آئے تو یہ بس ایک اعزاز ہے۔ میں ان UGC کری ایٹرز کو خراجِ تحسین پیش کرنا چاہتا تھا جو خود کو سامنے لانے اور یہ ریج بیٹ، بے قابو ویڈیوز بنانے کی ہمت رکھتے ہیں lol.\n\nاب تک میں نے شاید ہزاروں گھنٹے اس ٹول کو بہتر بنانے میں لگائے ہیں تاکہ UGC کری ایٹرز کے لیے اپنے ورک فلو کے ہر حصے کو بہتر بنانا جتنا آسان اور فطری ہو سکے، ہو۔ اس پروڈکٹ میں میں نے بہت سی چیزوں پر سوچا ہے اور میں چاہتا ہوں کہ یہ بہترین کری ایٹر ورک فلو پروڈکٹ ہو۔ اگر آپ کی کوئی بھی رائے ہو تو وہ بہت اہم ہوگی۔ یہ پروڈکٹ آپ کے لیے ہے۔ یہ UGC کری ایٹرز کی مدد کے میرے جذبے کا نذرانہ ہے۔ برائے مہربانی اسے دیکھیں۔",
  "hallOfFame.fieldLabel": "پارٹیکلز سے بنی UGC کریئیٹرز کی تصویریں",
  "hallOfFame.fieldTag": "UGC Hall of Fame",

  // ─── The word stack's phone screens ─────────────────────────────────────
  "wordStack.scene.newPost": "نئی پوسٹ",
  "wordStack.scene.post": "پوسٹ کریں",
  "wordStack.scene.posted": "پوسٹ ہو گئی",
  "wordStack.scene.caption": "Tulum میں 3 دن، سب فون سے شوٹ کیا",
  "wordStack.scene.saved": "محفوظ شدہ",
  // ─── The interludes: the owner's three paragraphs (see en/landing/page.ts) ──
  "wordStack.interlude.ideation.heading": "Ripple آئیڈیئیشن",
  "wordStack.interlude.ideation.body": "آئیڈیاز ڈھونڈنے کے لیے doomscrolling بند کرنا چاہتے ہو؟ Ripple کے پاس وائرل UGC فارمیٹس، ویڈیوز اور کریئیٹرز کی لائبریری ہے جو ہر روز ریفریش ہوتی ہے، ساتھ آٹو جنریٹڈ اسکرپٹس، جس سے اپنی UGC ڈیل یا niche میں وائرل ویڈیوز ڈھونڈنا یا مختلف فارمیٹس آزمانا آسان ہو جاتا ہے۔",
  "wordStack.interlude.editing.heading": "Ripple آٹو ایڈیٹنگ",
  "wordStack.interlude.editing.body": "مجھے پتا ہے تم بستر پر لیٹے ویڈیوز ایڈٹ کر رہے ہو اور پھر اس میں گھنٹے لگ جاتے ہیں۔ 4 مہینے پہلے سچ میں یہ میں ہی تھا۔ تمہیں پتا ہے کہ بہت وقت ضائع ہو رہا ہے لیکن پھر بھی کرتے رہتے ہو۔ اب اس بکواس کو الوداع کہو۔ Ripple کے پاس UGC کے ماہر ایڈیٹرز کا نیٹ ورک ہے۔ بس انہیں اپنی کلپس، باقی مواد اور ایک ریفرنس ویڈیو بھیجو، اور وہ 24 گھنٹوں کے اندر تمہیں تیار ویڈیو دے دیں گے۔",
  "wordStack.interlude.posting.heading": "Ripple آٹو پوسٹنگ",
  "wordStack.interlude.posting.body": "کیا میں تمہیں ایک لات مار دوں؟ اوہ.. نہیں؟ تو پھر UGC کو اپنے ساتھ ایسا کیوں کرنے دے رہے ہو۔ مجھے پتا ہے تم ہر روز پوسٹنگ میں بہت وقت لگا رہے ہو۔ TikTok، Instagram، YouTube، اور اب Facebook بھی؟؟ مجھے ان boomers کے لیے brainrot کیوں پوسٹ کرنا پڑے؟؟ خیر، Ripple آپ کی ویڈیوز شیڈول کرتا ہے اور ہر پلیٹ فارم پر آپ کے لیے آٹو پوسٹ کرتا ہے، تاکہ آپ دوبارہ فلم بنانے پر لوٹ سکیں۔",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  "brandRibbon.label": "ان برانڈز کے کری ایٹرز استعمال کرتے ہیں:",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.costEyebrow": "اور اس کی قیمت کیا ہے",
  "pricing.trialCtaMax": "اپنا مفت ٹرائل شروع کریں",
  "pricing.trialNoCard": "کارڈ کی ضرورت نہیں۔",
  "pricing.trialFinePrint": "{days} دن مفت، {edits} ایڈٹ شدہ ویڈیوز کے ساتھ۔",
  "pricing.badgeMostPopular": "سب سے مقبول",
  "pricing.badgePowerCreator": "پاور کریئٹر",
  "pricing.perMonthUnit": "/ماہ",
  "pricing.yearlyBilling": "یا سالانہ بل پر ${monthly}/ماہ، سال کے ${total}، {percent}% رعایت",
  "pricing.choose": "{plan} منتخب کریں",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "اپنا UGC کنٹینٹ ورک فلو آٹومیٹ کریں۔",
  "footer.product": "پروڈکٹ",
  "footer.pricing": "قیمتیں",
  "footer.company": "کمپنی",
  "footer.contact": "رابطہ",
  "footer.legal": "قانونی",
  "footer.privacy": "پرائیویسی پالیسی",
  "footer.terms": "شرائطِ استعمال",
  "footer.copyright": "© {year} RippleUGC۔ جملہ حقوق محفوظ ہیں۔",

  // ─── Contact sales modal ────────────────────────────────────────────────
  "contact.title": "سیلز سے بات کریں",
  "contact.sent": "پیغام بھیج دیا گیا!",
  "contact.sentBody": "ہم جلد آپ سے رابطہ کریں گے۔",
  "contact.close": "بند کریں",
  "contact.name": "نام",
  "contact.namePlaceholder": "آپ کا نام",
  "contact.email": "ای میل",
  "contact.emailPlaceholder": "you@company.com",
  "contact.company": "کمپنی",
  "contact.companyPlaceholder": "آپ کی کمپنی کا نام",
  "contact.message": "پیغام",
  "contact.messagePlaceholder": "ہمیں اپنی ضرورت بتائیں...",
  "contact.error": "کچھ غلط ہو گیا۔ دوبارہ کوشش کریں۔",
  "contact.sending": "بھیجا جا رہا ہے...",
  "contact.send": "پیغام بھیجیں",

  // ═══ THE INTERACTIVE DEMO ═══════════════════════════════════════════════
  "demo.chrome.logoAlt": "RippleUGC لوگو",
  "demo.money": "${amount}",
  "demo.range.7d": "7 دن",
  "demo.range.30d": "30 دن",
  "demo.range.90d": "90 دن",
  "demo.filter.all": "سب",
  "demo.scheduledCount": "{count} شیڈول شدہ",
  "demo.status.published": "پبلش ہوئی",
  "demo.status.scheduled": "شیڈول شدہ",
  "demo.status.failed": "ناکام",
  "demo.status.scheduledBadge": "شیڈول شدہ",

  "demo.tab.dashboard": "ڈیش بورڈ",
  "demo.tab.deals": "UGC ڈیلز",
  "demo.tab.planner": "آٹو پوسٹر",
  "demo.tab.calendar": "کیلنڈر",
  "demo.tab.inspiration": "انسپیریشن",
  "demo.tab.editing": "ایڈیٹنگ",
  "demo.tab.analytics": "اینالیٹکس",
  "demo.tab.finances": "فنانسز",

  "demo.day.mon": "پیر",
  "demo.day.tue": "منگل",
  "demo.day.wed": "بدھ",
  "demo.day.thu": "جمعرات",
  "demo.day.fri": "جمعہ",
  "demo.day.sat": "ہفتہ",
  "demo.day.sun": "اتوار",

  "demo.dealName.summerSkincare": "سمر اسکن کیئر",
  "demo.dealName.morningRoutine": "مارننگ روٹین",
  "demo.dealName.productReviews": "پروڈکٹ ریویوز",
  "demo.dealName.dateNightLooks": "ڈیٹ نائٹ لُکس",
  "demo.dealName.dateNight": "ڈیٹ نائٹ",

  "demo.post.morningRoutineGrwm": "مارننگ روٹین GRWM #skincare",
  "demo.post.newSerumReview": "نئے سیرم کا ریویو ✨",
  "demo.post.dateNightHaul": "ڈیٹ نائٹ آؤٹ فٹ ہال",
  "demo.post.productComparison": "پروڈکٹ موازنہ ویڈیو",

  "demo.dashboard.greeting": "صبح بخیر، {name}",
  "demo.dashboard.subtitle": "یہ رہا آپ کے کنٹینٹ کی کارکردگی کا خلاصہ۔",
  "demo.dashboard.action.createPost": "پوسٹ بنائیں",
  "demo.dashboard.action.createPost.sub": "نیا کنٹینٹ شیڈول کریں",
  "demo.dashboard.action.deals": "UGC ڈیلز",
  "demo.dashboard.action.deals.sub": "UGC ڈیلز سنبھالیں",
  "demo.dashboard.action.accounts": "اکاؤنٹس",
  "demo.dashboard.action.accounts.sub": "سوشل اکاؤنٹس جوڑیں",
  "demo.dashboard.stat.posted": "پوسٹ ہوئیں",
  "demo.dashboard.stat.scheduled": "شیڈول شدہ",
  "demo.dashboard.stat.thisWeek": "اس ہفتے",
  "demo.dashboard.stat.videos": "ویڈیوز",
  "demo.dashboard.stat.earnings": "کمائی",
  "demo.dashboard.stat.failed": "ناکام",
  "demo.dashboard.viewsByDeal": "UGC ڈیل کے حساب سے ویوز",
  "demo.dashboard.engagement": "اینگیجمنٹ",
  "demo.dashboard.engagement.views": "ویوز",
  "demo.dashboard.engagement.likes": "لائکس",
  "demo.dashboard.engagement.comments": "کمنٹس",
  "demo.dashboard.engagement.earnings": "کمائی",
  "demo.dashboard.viewsByPlatform": "پلیٹ فارم کے حساب سے ویوز",
  "demo.dashboard.recentActivity": "حالیہ سرگرمی",
  "demo.dashboard.time.hoursAgo": "{count} گھنٹے پہلے",
  "demo.dashboard.time.tomorrowAt": "کل {time}",

  "demo.deals.subtitle": "اپنی پوسٹس ٹریک کریں اور اپنی UGC ڈیلز سنبھالیں۔",
  "demo.deals.new": "نئی UGC ڈیل",
  "demo.deals.used": "{used}/{limit} UGC ڈیلز استعمال ہوئیں",
  "demo.deals.stat.totalVideos": "کل ویڈیوز",
  "demo.deals.stat.published": "پبلش ہوئیں",
  "demo.deals.postActivity": "پوسٹ سرگرمی",
  "demo.deals.yours": "آپ کی UGC ڈیلز",

  "demo.inspiration.subtitle":
    "ٹرینڈنگ کریئٹرز، فارمیٹس، اور آپ کے نِچ کے لیے ایک AI ریسرچ ایجنٹ۔",
  "demo.inspiration.agent": "ریسرچ ایجنٹ",
  "demo.inspiration.agentQuery": '"اس ہفتے اسکن کیئر میں کیا ٹرینڈ کر رہا ہے؟"',
  "demo.inspiration.trendingFormats": "ٹرینڈنگ فارمیٹس",
  "demo.inspiration.format.grwm": "GRWM",
  "demo.inspiration.format.unboxing": "ان باکسنگ",
  "demo.inspiration.format.dayInMyLife": "میری زندگی کا ایک دن",
  "demo.inspiration.format.productReview": "پروڈکٹ ریویو",
  "demo.inspiration.popular": "آپ کے نِچ میں مقبول",
  "demo.inspiration.niche.skincare": "اسکن کیئر",
  "demo.inspiration.niche.beauty": "بیوٹی",
  "demo.inspiration.niche.fashion": "فیشن",

  "demo.planner.subtitle":
    "اپنا کنٹینٹ کیلنڈر بنائیں اور مختلف پلیٹ فارمز پر ویڈیوز شیڈول کریں۔",
  "demo.planner.videosToday": "آج کی ویڈیوز",
  "demo.planner.performance": "کارکردگی",
  "demo.planner.publishedThisWeek": "{count} اس ہفتے پبلش ہوئیں",
  "demo.planner.dealColumn": "UGC ڈیل",
  "demo.planner.done": "مکمل",
  "demo.planner.sched": "شیڈول",

  "demo.calendar.subtitle": "اپنا پوسٹنگ شیڈول دیکھیں اور سنبھالیں۔",
  "demo.calendar.view.month": "مہینہ",
  "demo.calendar.view.week": "ہفتہ",
  "demo.calendar.view.day": "دن",
  "demo.calendar.monthLabel": "اپریل 2026",
  "demo.calendar.upcoming": "آنے والی پوسٹس",
  "demo.calendar.upcoming.one.date": "5 اپریل، صبح 9:00",
  "demo.calendar.upcoming.one.desc": "مارننگ روٹین GRWM",
  "demo.calendar.upcoming.two.date": "5 اپریل، دوپہر 12:00",
  "demo.calendar.upcoming.two.desc": "سیرم ریویو ریل",
  "demo.calendar.upcoming.three.date": "7 اپریل، صبح 10:00",

  "demo.editing.subtitle": "خام فوٹیج بھیجیں، ایڈٹ شدہ پوسٹ واپس لیں۔",
  "demo.editing.newRequest": "نئی درخواست",
  "demo.editing.stat.credits": "کریڈٹس",
  "demo.editing.stat.openRequests": "کھلی درخواستیں",
  "demo.editing.stat.delivered": "ڈیلیور ہوئیں",
  "demo.editing.yourRequests": "آپ کی درخواستیں",
  "demo.editing.request.one": "سمر اسکن کیئر: GRWM کٹ",
  "demo.editing.request.two": "مارننگ روٹین: ہک ویریئنٹس",
  "demo.editing.request.three": "ڈیٹ نائٹ: کیپشن پاس",
  "demo.editing.status.delivered": "ڈیلیور ہو گئی",
  "demo.editing.status.inProgress": "جاری ہے",
  "demo.editing.status.awaitingCredits": "کریڈٹس کا انتظار",

  "demo.finances.subtitle": "UGC ڈیلز کے حساب سے اپنی کمائی ٹریک کریں۔",
  "demo.finances.refreshViews": "ویوز ریفریش کریں",
  "demo.finances.exportCsv": "CSV ایکسپورٹ کریں",
  "demo.finances.stat.totalEarned": "کل کمائی",
  "demo.finances.stat.thisMonth": "اس مہینے",
  "demo.finances.stat.avgPerVideo": "اوسط فی ویڈیو",
  "demo.finances.earningsOverTime": "وقت کے ساتھ کمائی",
  "demo.finances.filter.allDeals": "تمام UGC ڈیلز",
  "demo.finances.filter.allTime": "ہر وقت",
  "demo.finances.filter.mostRecent": "سب سے نئی",
  "demo.finances.recentEarnings": "حالیہ کمائی",

  "demo.reel.views": "{count} ویوز",
  "demo.reel.morningRoutine": "مارننگ روٹین",
  "demo.reel.grwmDateNight": "GRWM ڈیٹ نائٹ",
  "demo.reel.productReview": "پروڈکٹ ریویو",
  "demo.reel.dayInMyLife": "میری زندگی کا ایک دن",
  "demo.reel.skincareHaul": "اسکن کیئر ہال",
  "demo.reel.studyWithMe": "میرے ساتھ پڑھیں",
  "demo.reel.outfitInspo": "آؤٹ فٹ انسپو",
  "demo.reel.cookingHack": "کوکنگ ہیک",
  "demo.reel.apartmentTour": "اپارٹمنٹ ٹور",
  "demo.reel.getReady": "تیار ہو جائیں",
  "demo.reel.workoutVlog": "ورک آؤٹ ولاگ",
  "demo.reel.unboxing": "ان باکسنگ",
  "demo.reel.dateNight": "ڈیٹ نائٹ",
  "demo.reel.haulVideo": "ہال ویڈیو",
  "demo.reel.roomTour": "روم ٹور",
  "demo.reel.mealPrep": "میل پریپ",

  // ═══ THE PRICING CARDS (the earnings typeform is gone, 2026-10-23) ═══
  // The Monthly / Yearly toggle over the landing cards, and the capacity lines
  // PlanEarningsBadge prints. Values follow en/landing/pricing.ts.
  "flow.capacity.scenario": "{deals} فعال ڈیلز ({videos} ویڈیوز/دن) پر، ہر ڈیل کی ویڈیوز، معاوضہ اور فی ویڈیو وقت یکساں رکھنے سے: {scenario}/ماہ کی مثال۔ {limit}",
  "flow.capacity.limit": "یہ {plan} کی UGC ڈیل کی حد ہے۔",
  "flow.capacity.manual": "{plan} کی روزانہ پوسٹنگ حد سے اوپر، روزانہ {manual} ہاتھ سے ہی کرنی ہوں گی۔",
  "flow.cards.billedYearly":
    "سالانہ بلنگ، ${total} فی سال، {percent}% رعایت",
  "flow.cards.monthly":
    "ماہانہ",
  "flow.cards.yearly":
    "سالانہ",
  "flow.cards.intervalAria":
    "ماہانہ کے بجائے سالانہ قیمتیں دکھائیں",

  "badge.cta": "{amount}+/ماہ تک کمائیں",
  "badge.why": "{amount}+/ماہ کیوں؟",
  "badge.assumption":
    "{plan}: {videosPerDay} ویڈیوز/دن × {minutesSaved} منٹ آٹومیٹڈ × {days} دن = {hoursBack} گھنٹے واپس، جو {minutesPerVideo} منٹ فی ویڈیو اور {basePay} بیس پے پر دوبارہ لگائے گئے۔",
  "badge.bound.postingCap":
    "اس پلان کی پوسٹنگ حد کے اندر۔ یہ ایک اندازہ ہے؛ کمپینز پھر بھی آپ کو چاہییں۔",
  "badge.bound.workingDay":
    "8 گھنٹے کے دن کے اندر۔ یہ ایک اندازہ ہے؛ کمپینز پھر بھی آپ کو چاہییں۔",
  "badge.bound.brands":
    "ماڈل کیے گئے برانڈز کے اندر۔ یہ ایک اندازہ ہے؛ کمپینز پھر بھی آپ کو چاہییں۔",
  "badge.personal.cta": "{plan} پر آپ {amount}/ماہ کمائیں گے",
  "badge.personal.why": "{plan} پر {amount} مزید تک ہم کیسے پہنچے",
  "badge.personal.today":
    "آپ روزانہ {videosPerDay} ویڈیوز بناتے ہیں، یعنی جن {days} دنوں کا ہم حساب لگاتے ہیں ان میں مہینے کی {videosPerMonth}۔ ہر ایک {basePay} کے حساب سے یہ وہی {monthlyBasePay} ہیں جو آپ پہلے ہی کماتے ہیں، {hours} گھنٹے کے کام کے بدلے، فی ویڈیو {minutes} منٹ پر۔",
  "badge.personal.automates":
    "{plan} ان {minutes} منٹوں میں سے {saved} لے لیتا ہے۔ فلمنگ آپ کی رہتی ہے۔ یعنی ہر ماہ {hoursBack} گھنٹے واپس۔",
  "badge.personal.reinvest":
    "ان گھنٹوں کی قدر ہم آپ کی آج والی رفتار پر لگاتے ہیں، فی ویڈیو {minutes} منٹ، نہ کہ {withRipple} جو Ripple کے بعد بچتے ہیں۔ یعنی {extraVideos} مزید ویڈیوز، یا {extraEarnings}۔",
  "badge.personal.noUplift":
    "اس پلان پر بچنے والے گھنٹوں کو لگانے کی کوئی جگہ نہیں، اس لیے ہم نہ کوئی اضافی ویڈیو گنتے ہیں نہ اضافی آمدنی۔",
  "badge.cap.none":
    "{plan} پر روزانہ {postsPerDay} تک اور مہینے میں {postsPerMonth} تک پوسٹس ہوتی ہیں، اور آپ {used} استعمال کر رہے ہوں گے، اس لیے یہاں پلان کی وجہ سے کچھ بھی محدود نہیں ہوتا۔",
  "badge.cap.headroom":
    "{plan} پر روزانہ {postsPerDay} تک پوسٹس ہوتی ہیں۔ ان میں سے {used} آپ پہلے ہی استعمال کر رہے ہوں گے، اس لیے واپس ملے گھنٹوں سے صرف {allowed} مزید ویڈیوز بن سکتی ہیں، نہ کہ {wanted} جن کے لیے آپ کے پاس وقت ہوتا۔",
  "badge.cap.clipped":
    "{plan} روزانہ {postsPerDay} پوسٹ کرتا ہے اور آپ {videosPerDay} بناتے ہیں۔ ہم نے صرف وہی گنی ہیں جو یہ واقعی شائع کرتا، اور بچے ہوئے وقت سے بننے والی کسی چیز کو پوسٹ کرنے کی گنجائش اس میں نہیں بچتی۔",
  "badge.cap.missingLeg":
    "{plan} آپ کے {minutes} منٹوں میں سے {saved} آٹومیٹ کرتا ہے۔ باقی آپ ہی کے پاس رہتا ہے، اور اس سے اوپر کے پلانز ایڈیٹنگ اور آئیڈیا سازی بھی لے لیتے ہیں۔",
  "badge.personal.caveat":
    "یہ ایک اندازہ ہے: ان گھنٹوں کو بھرنے کے لیے کمپینز پھر بھی آپ کو چاہییں۔",

  "plan.clip.postingCap":
    "{plan} روزانہ {postsPerDay} پوسٹ کرتا ہے۔ آپ نے {videosPerDay} بتایا، اس لیے روزانہ {manual} ہاتھ سے ہی کرنی ہوں گی۔",
  "plan.clip.headroom":
    "{plan} کی روزانہ {postsPerDay} والی گنجائش {used} پر ہی بھر جاتی ہے۔ {allowed} مزید کی جگہ ہے، نہ کہ {wanted} جن کے لیے آپ کے پاس وقت ہوتا۔",
  "plan.clip.missingLeg":
    "{plan} آپ کے {minutes} منٹوں میں سے {saved} آٹومیٹ کرتا ہے۔ ایڈیٹنگ اور آئیڈیا سازی آپ ہی کے پاس رہتی ہیں۔",
  "plan.clip.full":
    "روزانہ {videosPerDay} پر {plan} پہلے ہی بھر جاتا ہے۔ اس سے بچنے والے وقت کو لگانے کی کوئی جگہ نہیں بچتی۔",
  "plan.clip.upgrade": "{plan} روزانہ {postsPerDay} پوسٹ کرتا ہے۔",
  "plan.clip.ceiling": "Max ہماری آخری حد ہے، روزانہ {postsPerDay}۔",
  "plan.sameAsPro": "اس والیوم پر Pro جیسا ہی۔ جب آپ آگے بڑھیں تو Max روزانہ {extraPosts} مزید پوسٹس دیتا ہے۔",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.

  // ⛳ 2026-10-23: the card lines are Lite, Pro and Max, and values follow
  // en/landing/pricing.ts.

  // ── The plan cards (2026-09-04): the short lists. Owner: "It's so wordy.
  // No one wants to read all this." Mirrors PLAN_CARD_LINES via en/landing/pricing.ts.
  "plan.line.lite.0": "روزانہ {posts} اپ لوڈ",
  "plan.line.lite.1": "{deals} UGC ڈیل",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "روزانہ {refreshes} ویو ریفریش",
  "plan.line.lite.4": "Google Drive سے بیچ امپورٹ",
  "plan.not.lite.0": "ویڈیو ایڈیٹنگ",
  "plan.line.pro.0": "روزانہ {posts} پوسٹس",
  "plan.line.pro.1": "{deals} UGC ڈیلز",
  "plan.line.pro.2": "ویڈیو ایڈیٹنگ آپ کے لیے",
  "plan.line.pro.3": "انسپریشن لائبریری",
  "plan.line.max.0": "روزانہ {posts} پوسٹس",
  "plan.line.max.1": "{deals} UGC ڈیلز",
  "plan.line.max.2": "ویڈیو ایڈیٹنگ آپ کے لیے",
  "plan.line.max.3": "AI ریسرچ ایجنٹ",
  "plan.not.pro.0": "AI ریسرچ ایجنٹ",
  "plan.getHeading": "آپ کو کیا ملتا ہے",
  "plan.notHeading": "شامل نہیں",

  "trial.limitSentence": "آپ کا ٹرائل {days} دن بعد ختم ہوتا ہے۔",
  "trial.shortLabel": "{days} دن کا مفت ٹرائل",
  "trial.includesSentence": "پوری Max رسائی، کارڈ کی ضرورت نہیں۔",

  // ─── /editors (ایڈیٹر بھرتی کا صفحہ) ─────────────────────────────────────
  "editors.nav.home": "Ripple ہوم",
  "editors.nav.forCreators": "کری ایٹرز کے لیے",
  "editors.nav.signIn": "سائن اِن",
  "editors.nav.apply": "اپلائی کریں",
  "editors.cta.apply": "ایڈیٹنگ کے لیے اپلائی کریں",
  "editors.hero.eyebrow": "Ripple ایڈیٹر مارکیٹ پلیس",
  "editors.hero.titleLine1": "جاب کلیم کریں۔",
  "editors.hero.titleLine2": "ایڈٹ کریں۔ پیسے لیں۔",
  "editors.hero.body":
    "Ripple کے کری ایٹرز ایسی شارٹ فارم فوٹیج بھیجتے ہیں جسے ایڈیٹر کی ضرورت ہوتی ہے۔ آپ لائیو قطار سے اپنی پسند کی جابز لیتے ہیں، مقررہ وقت کے اندر ڈیلیور کرتے ہیں، اور ہر ڈیلیور کیے گئے ایڈٹ پر {pay} کماتے ہیں۔",
  "editors.hero.seeNumbers": "اعداد و شمار دیکھیں",
  "editors.specs.heading": "جاب، کاغذ پر",
  "editors.specs.pay": "ہر ڈیلیور شدہ ایڈٹ کی ادائیگی",
  "editors.specs.claims": "زیادہ سے زیادہ ایکٹو کلیمز",
  "editors.specs.delivery": "ڈیلیوری ونڈو",
  "editors.specs.deliveryValue": "کلیم سے {hours}",
  "editors.trace.label": "ایڈٹ قطار / لائیو ٹریس",
  "editors.loop.idx": "01 / سلسلہ",
  "editors.loop.title": "چار مراحل، کوئی میٹنگ نہیں",
  "editors.loop.note":
    "نہ بریف کے پیچھے بھاگنا، نہ کلائنٹ کو انوائس بھیجنا۔ قطار ہی سارا تعلق ہے۔",
  "editors.steps.apply.title": "ایک بار اپلائی کریں",
  "editors.steps.apply.body":
    "Ripple پر سائن اپ کریں اور ایک ہی صفحے سے اپلائی کریں۔ ہر درخواست کو ایک انسان دیکھتا ہے، اس لیے منظوری دستی ہے، فوری نہیں۔",
  "editors.steps.claim.title": "قطار سے جاب لیں",
  "editors.steps.claim.body":
    "کری ایٹرز ایسی فوٹیج بھیجتے ہیں جسے ایڈیٹر چاہیے اور وہ جابز ایک مشترکہ قطار میں آتی ہیں۔ جو آپ کو موزوں لگے وہ لیں، ایک وقت میں {max} تک۔",
  "editors.steps.deliver.title": "{hours} گھنٹوں کے اندر ڈیلیور کریں",
  "editors.steps.deliver.body":
    "گھڑی اُس وقت شروع ہوتی ہے جب آپ جاب لیتے ہیں، اُس وقت نہیں جب وہ پوسٹ ہوئی تھی۔ جس لمحے آپ جاب لیتے ہیں، ڈیڈلائن اُسی پر لکھ دی جاتی ہے۔",
  "editors.steps.balance.title": "بیلنس بڑھتا دیکھیں",
  "editors.steps.balance.body":
    "ہر ڈیلیور شدہ ایڈٹ آپ کے ایڈیٹر بیلنس میں {pay} شامل کرتا ہے۔",
  "editors.money.idx": "02 / پیسہ",
  "editors.money.title": "ایک ایڈٹ، مکمل تفصیل",
  "editors.money.note":
    "پوری قیمت کی فہرست ایک سطر کی ہے، اور عدد وہی ہے جو سسٹم واقعی نافذ کرتا ہے۔",
  "editors.rate.heading": "ریٹ کارڈ / فی ایڈٹ",
  "editors.rate.youEarn": "آپ کماتے ہیں",
  "editors.rate.withdrawal":
    "جیسے جیسے آپ ڈیلیور کرتے ہیں، کمائی آپ کے ایڈیٹر بیلنس میں جمع ہوتی جاتی ہے۔ جب آپ کو نقد چاہیے تو آپ وِد ڈرال کی درخواست کرتے ہیں۔ درخواست کرنے سے پیسہ نہیں بھیجا جاتا۔ Ripple آپ کے PayPal پر ہاتھ سے ادائیگی کرتا ہے، اس لیے یہ فوری نہیں ہوتا۔ نہ آٹو پے، نہ کوئی SLA۔ کم از کم {minimum} چاہیے۔ پہلے ٹیکس فارم (US میں W-9، باقی جگہوں پر W-8BEN) فائل پر ہونا ضروری ہے۔",
  "editors.discipline.idx": "03 / نظم",
  "editors.discipline.title": "قطار وقت کا حساب رکھتی ہے",
  "editors.discipline.note":
    "سخت حدیں ہی کام کو حقیقی بناتی ہیں: قطار کی ہر جاب فنڈ شدہ، ڈیڈلائن والی اور قابلِ واپسی ہے۔",
  "editors.rules.claims.title": "ایک وقت میں ایکٹو کلیمز",
  "editors.rules.claims.body":
    "ایک ڈیلیور کریں، تب دوسرا لیں۔ یہ حد ہر لی گئی جاب کو ایسی جاب رکھتی ہے جو واقعی مکمل ہوتی ہے۔",
  "editors.rules.claimWindow.title": "کلیم ونڈو",
  "editors.rules.claimWindow.body":
    "جو جاب کوئی نہیں لیتا وہ منسوخ ہو کر کری ایٹر کو واپس کر دی جاتی ہے۔ قطار میں کبھی مردہ کام جمع نہیں ہوتا۔",
  "editors.rules.delivery.title": "ڈیلیوری ڈیڈلائن",
  "editors.rules.delivery.body":
    "یہ آپ کے کلیم سے شمار ہوتی ہے۔ چوک گئے تو جاب واپس قطار میں چلی جاتی ہے، اس لیے اتنا ہی لیں جتنا مکمل کر سکیں۔",
  "editors.closing.title": "قطار کھلی ہے۔",
  "editors.closing.alreadyApproved": "پہلے سے منظور شدہ ہیں؟",
  "editors.footer.wordmark": "Ripple / ایڈیٹرز",
  "editors.footer.privacy": "پرائیویسی",
  "editors.footer.terms": "شرائط",
  // ─── Testimonials (the band between the still deep and the floor) ───────
  // The five quotes themselves are NOT here: a testimonial is a quotation and
  // is rendered lang="en". See lib/i18n/en/landing/testimonials.ts.
  "compare.heading": "VA اور شیڈیولرز بمقابلہ Ripple",
  "compare.row.edit": "ایڈٹ",
  "compare.row.ideas": "آئیڈیاز",
  "compare.row.deals": "UGC ڈیلز",
  "compare.va.edit": "اضافی خرچ",
  "compare.va.ideas": "ہاتھ سے",
  "compare.va.deals": "ہاتھ سے",
  "compare.no": "نہیں",
  "compare.yes": "ہاں",
  "testimonials.heading": "کریئیٹرز جو Ripple پر چلتے ہیں",
  "testimonials.role": "UGC کریئیٹر",
  "testimonials.readMore": "باقی پڑھیں",
  "testimonials.readLess": "کم دکھائیں",
  // ─── FAQ (above the floor): see lib/i18n/en/landing/faq.ts ───────────
  "faq.eyebrow": "FAQ",
  "faq.heading": "آپ کے سوال، ہمارے جواب۔",
  "faq.lede": "پوسٹنگ اور ایڈیٹنگ کیسے کام کرتے ہیں، اور ان کی قیمت کیا ہے۔ کچھ اور پوچھنا ہو تو نیچے Contact استعمال کریں۔",
  "faq.group.start": "شروعات",
  "faq.group.posting": "پوسٹنگ",
  "faq.group.editing": "ایڈیٹنگ",
  "faq.group.plans": "پلان",
  "faq.group.accounts": "اکاؤنٹس اور سپورٹ",
  "faq.start.what.q": "Ripple کیا ہے؟",
  "faq.start.what.a": "Ripple یو جی سی کریئیٹرز کے لیے ورک فلو ٹول ہے۔ آپ اپنی ویڈیوز شیڈول کرتے ہیں اور Ripple انہیں آپ کے اپنے اکاؤنٹس پر پوسٹ کرتا ہے۔ آپ خام کلپس ایڈیٹرز کو بھیجتے ہیں اور تیار ویڈیوز واپس پاتے ہیں۔ اپنے ویوز اور کمائی ایک ہی جگہ دیکھتے ہیں۔",
  "faq.start.platforms.q": "Ripple کن پلیٹ فارمز پر پوسٹ کرتا ہے؟",
  "faq.start.platforms.a": "Instagram، TikTok، YouTube اور Facebook۔ ہر ایک کو آپ Accounts پینل میں، اسی پلیٹ فارم کے اپنے لاگ اِن سے جوڑتے ہیں۔",
  "faq.posting.how.q": "پوسٹنگ کیسے کام کرتی ہے؟",
  "faq.posting.how.a": "ویڈیو اپ لوڈ کریں، کیپشن لکھیں، اپنے اکاؤنٹس اور وقت چنیں۔ Ripple اسی وقت آپ کے لیے پوسٹ کر دیتا ہے۔ پوسٹنگ ہر پلان میں ہے، آپ کے پلان کی روزانہ حد تک۔",
  "faq.editing.how.q": "ایڈیٹنگ کیسے کام کرتی ہے؟",
  "faq.editing.how.a":
    "Pro اور Max میں ماہانہ ایڈیٹنگ شامل ہے۔ مزید چاہیے؟ کریڈٹ پیک خریدیں (فی ایڈٹ {editCredits} کریڈٹ)۔",
  "faq.editing.time.q": "ایک ایڈٹ میں کتنا وقت لگتا ہے؟",
  "faq.editing.time.a": "جب کوئی ایڈیٹر آپ کی جاب لے لیتا ہے تو تیار ویڈیو {deliveryHours} گھنٹوں کے اندر واپس آ جاتی ہے۔ اگر {claimHours} گھنٹوں میں کوئی ایڈیٹر اسے نہیں لیتا تو یہ منسوخ ہو جاتی ہے۔",
  "faq.plans.price.q": "Ripple کی قیمت کیا ہے؟",
  "faq.plans.price.a":
    "تین پلان ہیں، Lite، Pro اور Max، جن کا بل ماہانہ یا سالانہ آتا ہے۔ ہر پلان چاروں پلیٹ فارمز پر پوسٹ کرتا ہے۔ Pro اور Max میں آپ کے لیے ویڈیو ایڈیٹنگ بھی شامل ہے، اور Max میں سب سے زیادہ UGC ڈیلز اور AI ریسرچ ایجنٹ ملتے ہیں۔ ہر پلان کی قیمت اوپر Pricing میں دیکھیں۔ کوئی مفت پلان نہیں ہے۔",
  "faq.plans.trial.q": "کیا مفت ٹرائل ہے؟",
  "faq.plans.trial.a":
    "جی ہاں۔ {days} دن کی مکمل Max رسائی، کارڈ کی ضرورت نہیں، {edits} ایڈٹ شدہ ویڈیوز کے ساتھ۔ {days} دن پورے ہونے پر آگے چلنے کے لیے آپ ایک پلان چنتے ہیں۔ خود بخود کچھ چارج نہیں ہوتا۔",
  "faq.plans.cancel.q": "کیا میں کسی بھی وقت منسوخ کر سکتا ہوں؟",
  "faq.plans.cancel.a": "جی ہاں۔ Billing کھولیں، Cancel subscription دبائیں اور کھلنے والے Stripe صفحے پر تصدیق کریں۔ وہیں سے آپ اپنا پلان بدل یا کم بھی کر سکتے ہیں۔",
  "faq.accounts.safe.q": "کیا میرا اکاؤنٹ محفوظ ہے؟",
  "faq.accounts.safe.a": "Ripple کبھی آپ کے سوشل میڈیا پاس ورڈ نہیں مانگتا۔ آپ ہر پلیٹ فارم کے اپنے صفحے پر لاگ اِن کرتے ہیں، اس لیے آپ کا پاس ورڈ ہم تک پہنچتا ہی نہیں۔ ہمارے پاس جو ایکسیس ٹوکن رہتے ہیں وہ AES-256-GCM سے انکرپٹڈ ہیں۔",
  "faq.accounts.support.q": "مدد کیسے ملے گی؟",
  "faq.accounts.support.a": "ہر کریئیٹر کو Ripple ٹیم کے ساتھ ایک پرائیویٹ Discord چینل ملتا ہے۔ ایپ کے Support صفحے پر فوری جواب ہیں اور اس چینل تک ایک کلک میں پہنچنے کا راستہ۔ ابھی سائن اپ نہیں کیا؟ نیچے Contact استعمال کریں۔",
} satisfies Namespace;
