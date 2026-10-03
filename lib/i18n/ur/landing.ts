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
  "nav.autoWarmup": "آٹو وارم اپ",
  "nav.editing": "ایڈیٹنگ",
  "nav.pricing": "قیمتیں",
  "nav.forEditors": "ایڈیٹرز کے لیے",
  "nav.signIn": "سائن ان",
  "nav.getStarted": "شروع کریں",
  "nav.toggleMenu": "نیویگیشن مینو کھولیں یا بند کریں",

  // ─── Hero ──────────────────────────────────────────────────────────────────
  "hero.heading": "اپنا UGC ورک فلو 10x کریں",
  "hero.paragraph":
    "UGC کا غلام بن کر تھک گئے؟ پاپا کو کرنے دیں۔ Ripple آپ کے اکاؤنٹس وارم اپ کرے گا، ہر پلیٹ فارم پر پوسٹ کرے گا، اور ایڈیٹنگ بھی سنبھال لے گا۔ اگر آپ یہ سب خود کر رہے ہیں تو آپ گئے کام سے *whip sounds*",
  "hero.cta": "اپنا مفت ٹرائل شروع کریں",

  // ─── The word stack (the second section) ────────────────────────────────
  "wordStack.heading": "آپ شوٹ کریں، Ripple یہ چار کام کرتا ہے",
  "wordStack.editing": "ایڈیٹنگ",
  "wordStack.warmup": "وارم اپ",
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
  "wordStack.interlude.warmupPosting.heading": "Ripple آٹو وارم اپ + پوسٹنگ",
  "wordStack.interlude.warmupPosting.body": "کیا میں تمہیں ایک لات مار دوں؟ اوہ.. نہیں؟ تو پھر UGC کو اپنے ساتھ ایسا کیوں کرنے دے رہے ہو۔ مجھے پتا ہے تم ہر روز وارم اپ اور پوسٹنگ میں بہت وقت لگا رہے ہو۔ TikTok، Instagram، YouTube، اور اب Facebook بھی؟؟ مجھے ان boomers کے لیے brainrot کیوں پوسٹ کرنا پڑے؟؟ خیر، Ripple پہلا اور واحد سافٹ ویئر ہے جو UGC کے لیے فون فارمز سے آٹو وارم اپ اور پوسٹنگ سنبھالتا ہے، اور API استعمال کرنے والے دوسرے پلیٹ فارمز کے برعکس ویوز پر کوئی اثر نہیں پڑتا۔ یہ API سے پوسٹ کرنے کے مقابلے میں زیادہ محفوظ ہے اور بہتر کارکردگی دیتا ہے، کیونکہ سب کچھ اصلی فونوں پر ہوتا ہے۔",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  "brandRibbon.label": "ان برانڈز کے کری ایٹرز استعمال کرتے ہیں:",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.costEyebrow": "اور اس کی قیمت کیا ہے",
  "pricing.trialCtaMax": "اپنا مفت ٹرائل شروع کریں",
  "pricing.trialNoCard": "کارڈ کی ضرورت نہیں۔",
  "pricing.trialFinePrint": "{days} دن مفت۔ 5 ویڈیوز کی ایڈیٹنگ، اکاؤنٹ وارم اَپ اور پوسٹنگ شامل ہیں۔",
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

  // ═══ THE PRICING FLOW ═══════════════════════════════════════════════════
  "flow.step": "مرحلہ {n} از {total}",

  "flow.question.volume": "آپ ایک دن میں کتنی ویڈیوز بناتے ہیں؟",
  "flow.hint.volume": "ان سب برانڈز کو ملا کر جن کے ساتھ آپ کام کرتے ہیں۔",
  "flow.question.pay": "ایک ویڈیو کی آپ کی بیس پے کتنی ہے؟",
  "flow.hint.pay":
    "وہ مقررہ رقم جو برانڈ آپ کو ایک ویڈیو کے لیے دیتا ہے، کسی بھی بونس سے پہلے۔",
  "flow.question.time": "ایک ویڈیو میں اصل میں آپ کا کتنا وقت لگتا ہے؟",
  "flow.hint.time": "ہر مرحلے کے منٹ، شروع سے آخر تک۔",

  "flow.leg.ideate": "آئیڈیا سوچنا",
  "flow.leg.film": "فلمنگ کرنا",
  "flow.leg.edit": "ایڈیٹنگ کرنا",
  "flow.leg.post": "پوسٹ کرنا",

  "flow.field.videosPerDay": "روزانہ ویڈیوز",
  "flow.field.videosPerDay.suffix": "= مہینے میں {count}",
  "flow.field.basePay": "فی ویڈیو بیس پے",
  "flow.field.minutes.suffix": "منٹ",

  "flow.reveal.heading": "یہ رہا آپ کا مہینہ۔",
  "flow.reveal.summary":
    "{days} دنوں میں {videos} ویڈیوز، ہر ایک پر {pay} بیس پے۔",

  "flow.earn.label": "آج آپ کماتے ہیں",
  "flow.earn.footnote": "{hours} گھنٹے کے کام کے بدلے: {minutes} منٹ فی ویڈیو",

  "flow.capability.edit": "آٹو ایڈیٹنگ",
  "flow.capability.post": "آٹو پوسٹنگ",
  "flow.capability.warmup": "آٹو وارم اپ",
  "flow.capability.ideate": "آئیڈیا سازی",
  "flow.capability.saved": "−{minutes} منٹ",
  "flow.capability.warmupSaved": "−{minutes} منٹ / اکاؤنٹ",

  "flow.filming":
    "فلمنگ آپ کی رہتی ہے: فی ویڈیو {minutes} منٹ۔ ایک اکاؤنٹ کو ہاتھ سے وارم اپ کرنے میں تقریباً {warmup} منٹ لگتے ہیں؛ یہ کام Ripple کرتا ہے، اس لیے وہ وقت کبھی آپ کو لگانا ہی نہیں پڑتا۔",

  "flow.stat.hoursBack": "گھنٹے واپس / ماہ",
  "flow.stat.moreVideos": "اتنی مزید ویڈیوز آپ بنا سکتے ہیں",
  "flow.stat.allIn": "ایک مہینہ، سب ملا کر",

  "flow.reconciliation":
    "{today} گھنٹے → {withRipple} گھنٹے۔ بچے ہوئے {saved} گھنٹے آپ کی آج والی رفتار پر گنے گئے ہیں، یعنی {minutesToday} منٹ فی ویڈیو، نہ کہ {minutesWithRipple} جو Ripple کے بعد بچتے ہیں۔ انہیں بھرنے کے لیے کمپینز پھر بھی آپ کو چاہییں۔",
  "flow.stage.label": "حساب لگائیں کہ آپ کتنا کما سکتے ہیں",
  "flow.progress": "سوال {n} از {total}: {question}",
  "flow.progressResult": "آپ کا نتیجہ",
  "flow.other": "دیگر",
  "flow.otherLabel": "منٹ",

  "flow.question.ideate": "آئیڈیا سوچنا۔",
  "flow.hint.ideate": "تصور، ہک اور اسکرپٹ تیار کرنا۔",
  "flow.question.film": "فلمنگ کرنا۔",
  "flow.hint.film": "کیمرہ آن، کیمرہ آف۔",
  "flow.question.edit": "ایڈیٹنگ کرنا۔",
  "flow.hint.edit": "کٹس، کیپشنز، آواز، ایکسپورٹ۔",
  "flow.question.post": "پوسٹ کرنا۔",
  "flow.hint.post": "ہر پلیٹ فارم پر اپ لوڈ، کیپشن اور شیڈول کرنا۔",

  "flow.graphic.filmStays": "آپ کی رہتی ہے",

  // ── پلان والا باب، اور اس سے بننے والی تجویز ────────────────────────────
  "flow.question.plan": "آپ Ripple سے کیا کروانا چاہتے ہیں؟",
  "flow.question.edited": "مہینے میں کتنی ویڈیوز آپ کے لیے ایڈٹ ہوں؟",
  "flow.hint.edited":
    "کٹس، کیپشنز، آواز، ایکسپورٹ۔ یہ کام آپ نہیں کرتے، ہمیں سونپ دیتے ہیں۔",
  "flow.question.boosted":
    "مہینے میں کتنی ویڈیوز وارم اپ کر کے آپ کے لیے پوسٹ کی جائیں؟",
  "flow.hint.boosted":
    "ہماری ٹیم اصلی فونز پر آپ کے اکاؤنٹس وارم اپ کرتی ہے، پھر آپ کے لیے پوسٹ کرتی ہے۔",
  "flow.question.deals": "آپ ایک ساتھ کتنی UGC ڈیلز چلاتے ہیں؟",
  "flow.hint.deals": "وہ برانڈز جن کے ساتھ ابھی آپ کا کنٹریکٹ ہے۔",
  "flow.field.videos.suffix": "ویڈیوز فی مہینہ",
  "flow.field.exact": "درست تعداد",

  "flow.plan.heading": "وہ پلان جو آپ کے مہینے پر پورا اترتا ہے",
  "flow.plan.pick": "{plan} ہی ٹھیک رہے گا۔",
  "flow.plan.why":
    "{plan} روزانہ {posts} تک پوسٹ کرتا ہے، جو آپ کے روزانہ {videos} کو پورا کر دیتا ہے۔",
  "flow.plan.whyMax":
    "آپ روزانہ {proPosts} سے زیادہ پوسٹ کریں گے، جو Pro کی حد ہے، اس لیے Max۔",
  "flow.plan.whyMaxDeals":
    "آپ {deals} UGC ڈیل چلاتے ہیں اور Pro {proDeals} پر رک جاتا ہے، اس لیے Max۔",
  "flow.plan.whyMaxBoosted":
    "آپ {deals} بوسٹڈ ڈیل چلاتے ہیں۔ Max میں {maxIncluded} شامل ہیں، Pro میں {proIncluded} اور ہر اضافی کے لیے مہینے کے {credits} کریڈٹ لگتے ہیں، انہی کریڈٹ میں سے جو آپ کی ایڈٹنگ کے لیے ہیں۔",
  "flow.plan.whyMaxCredits":
    "آپ کے مہینے کے لیے {needed} کریڈٹ درکار ہیں اور Pro میں {proIncluded} شامل ہیں، اس لیے یہ Max ہے۔",
  "flow.plan.whyMaxEdits":
    "Pro آپ کے مہینے کے لیے کافی ہے، لیکن Max آپ کو {proVideos} کے بجائے روزانہ {maxVideos} ویڈیوز تک لے جاتا ہے۔",
  "flow.plan.fig.posts": "ویڈیوز ہر مہینے",
  "flow.plan.fig.edited": "آپ کے لیے ایڈٹ",
  "flow.plan.fig.boosted": "بوسٹڈ",
  "flow.plan.fig.deals": "ڈیلز",
  "flow.plan.fig.credits": "کریڈٹس",
  "flow.plan.col.deals": "زیادہ سے زیادہ UGC ڈیلز",
  "flow.plan.col.posts": "روزانہ پوسٹس",
  "flow.plan.col.boosted": "شامل بوسٹڈ ڈیلز",
  "flow.plan.col.editing": "آپ کے لیے ایڈیٹنگ",
  "flow.plan.col.credits": "مہینے کے کریڈٹس",
  "flow.plan.dealsRoom": "{possible} کی گنجائش، آپ {asked} چلاتے ہیں",
  "flow.plan.creditsEdits": "آپ کی {asked} میں سے {edits} ایڈٹ کرتا ہے",
  "flow.plan.creditsEditsPack":
    "آپ کی {asked} میں سے {edits} ایڈٹ کرتا ہے، باقی کے لیے +{credits} پیک سے",
  "flow.plan.unlimited": "لامحدود",
  "flow.plan.none": "اس پلان میں نہیں",
  "flow.plan.yes": "شامل ہے",
  "flow.plan.boostedTipLabel": "بوسٹڈ ڈیل کیا ہے؟",
  "flow.plan.boostedTip":
    "بوسٹڈ ڈیل وہ UGC ڈیل ہے جسے Ripple آپ کے لیے چلاتا ہے: ہماری ٹیم اصلی فونز پر آپ کے اکاؤنٹس وارم اپ کرتی ہے اور آپ کی ویڈیوز پوسٹ کرتی ہے، آپ صرف فلم کرتے ہیں۔ ایڈیٹنگ الگ ہے — یہ Pro اور Max کے ساتھ آتی ہے، بوسٹ کے ساتھ نہیں۔",
  // 2026-09-04, owner: "next to the credits have an i that breaks down how
  // many videos those credits will get you". Every {token} is derived by
  // lib/pricing/credit-breakdown.ts; no percent, because pack prices live in
  // Stripe. See en/landing/pricing.ts.
  "flow.plan.creditsTipLabel": "آپ کے کریڈٹس کیا خریدتے ہیں",
  "flow.plan.creditsTip.full":
    "{full} ویڈیوز ایڈٹ، وارم اپ اور {platforms} پلیٹ فارمز پر پوسٹ",
  "flow.plan.creditsTip.boostOnly":
    "{boostOnly} ویڈیوز وارم اپ اور پوسٹ، بغیر ایڈیٹنگ",
  "flow.plan.creditsTip.free":
    "عام پوسٹنگ مفت ہے، روزانہ {posts} تک",
  "flow.plan.recommended": "تجویز کردہ",
  "flow.plan.fits": "آپ کا مہینہ پورا کرتا ہے",
  "flow.plan.doesNotFit": "آپ کا مہینہ پورا نہیں کرتا",
  "flow.plan.boostedHeading":
    "بوسٹڈ ڈیل کیا ہوتی ہے",
  "flow.plan.boosted.what":
    "ہماری ٹیم اصلی فون وارم اپ کرتی ہے اور آپ کی ویڈیو ایک ساتھ {platforms} پلیٹ فارمز پر ڈالتی ہے۔",
  "flow.plan.boosted.notYours":
    "ہمارے فون آپ کی ویڈیو وارم اپ کر کے {platforms} پلیٹ فارمز پر ڈالتے ہیں، {credits} کریڈٹس فی ویڈیو۔ آپ نے فی الحال کوئی نہیں چنی۔",
  "flow.plan.boosted.yours": "مہینے میں {boosted} بوسٹڈ، {credits} کریڈٹس",
  "flow.plan.creditsHeading":
    "کریڈٹس کس کام آتے ہیں",
  "flow.plan.credits.edits":
    "{plan} پر آپ کے کریڈٹ مہینے میں آپ کی {covered} ویڈیوز ایڈٹ کرتے ہیں۔",
  "flow.plan.credits.editsPack":
    "{plan} پر آپ کے کریڈٹ مہینے میں آپ کی {covered} ویڈیوز ایڈٹ کرتے ہیں، اور باقی کے لیے {credits} کریڈٹ کا پیک کافی ہے۔",
  "flow.plan.credits.packs":
    "اور چاہیے؟ کریڈٹ پیک جتنا بڑا ہوگا، فی کریڈٹ اتنا ہی سستا پڑے گا۔",

  "flow.plan.credits.nothing":
    "آپ کے مہینے میں کوئی کریڈٹ نہیں لگتا۔ عام پوسٹنگ مفت ہے۔",
  "flow.reveal.withEyebrow": "Ripple کے ساتھ آپ {plan} پر جو کمائیں گے",
  "flow.reveal.delta": "ہر مہینے {amount} زیادہ",
  "flow.reveal.eyebrow": "آج آپ جو کماتے ہیں، Ripple سے پہلے",
  "flow.reveal.impossibleDay":
    "یہ ایک دن میں ایک پورے دن کے کام سے بھی زیادہ بنتا ہے۔ اپنے منٹ ایک بار دیکھ لیں؟",
  "flow.reveal.takes": "ان {total} منٹوں میں سے {saved} منٹ Ripple لے لیتا ہے۔",
  "flow.reveal.savingsTie":
    "آپ نے جو مہینہ بتایا، اس کے لیے Max آپ کو Pro جتنا ہی وقت واپس دیتا ہے۔ Pro دن میں {posts} پوسٹ پر رک جاتا ہے؛ اس سے آگے آپ کو Max چاہیے ہوگا۔",
  "flow.plan.maxEdits":
    "Max آپ کے لیے Pro کے مقابلے میں ہر مہینے {edits} مزید ویڈیوز ایڈٹ کرتا ہے۔",
  "flow.plan.proEnough":
    "Max ہر مہینے آپ کے لیے {edits} مزید ویڈیوز ایڈٹ کرتا، مگر آپ پھر بھی دن میں {videos} ہی بناتے۔ Pro کافی ہے۔",
  "flow.plan.noEditingTie":
    "آپ نے ایڈیٹنگ نہیں مانگی، اس لیے Pro اور Max دونوں آپ کو ایک جتنا وقت واپس دیتے ہیں۔",
  "flow.result.jump": "آج، اور Ripple کے ساتھ",
  "flow.result.plan":
    "آپ کا پلان",
  "flow.result.cards": "اس کی قیمت",
  "flow.plan.vaHeading": "VA بمقابلہ Ripple",
  "flow.plan.va.other": "VA / API",
  "flow.plan.va.ripple": "Ripple",
  "flow.plan.va.row.post": "ہر پوسٹ",
  "flow.plan.va.other.post": "{rate} / پلیٹ فارم",
  "flow.plan.va.ripple.post": "{rate} تمام {platforms}",
  "flow.plan.va.row.month": "آپ کا مہینہ",
  "flow.plan.va.row.vpn": "VPN ڈراپ",
  "flow.plan.va.other.vpn": "شیڈوبان",
  "flow.plan.va.ripple.vpn": "محفوظ",

  "flow.result.next.plan":
    "کون سا پلان ٹھیک ہے",
  "flow.result.next.cards":
    "تمام پلان دیکھیں",
  "flow.jump.cap":
    "روزانہ {cap} {plan} کی پوسٹنگ حد ہے، اور ہم ایسا کوئی عدد نہیں بتائیں گے جو کوئی پلان پوسٹ نہ کر سکے۔",
  "flow.plan.diagram.video":
    "آپ کی ویڈیو",
  "flow.plan.diagram.phones":
    "Ripple کے فون",
  "flow.plan.diagram.instagram":
    "Instagram",
  "flow.plan.diagram.tiktok":
    "TikTok",
  "flow.plan.diagram.youtube":
    "YouTube",
  "flow.plan.diagram.facebook":
    "Facebook",
  "flow.plan.diagram.perPlatform":
    "{credits} کریڈٹس",
  "flow.plan.diagram.perVideo":
    "فی ویڈیو {credits} کریڈٹس",
  "flow.plan.tile.edit":
    "ایک ایڈٹ",
  "flow.plan.tile.editCost":
    "فی ویڈیو {credits} کریڈٹس",
  "flow.plan.tile.boost":
    "ایک بوسٹڈ پوسٹ",
  "flow.plan.tile.boostCost":
    "فی پلیٹ فارم {credits} کریڈٹس",
  "flow.plan.bar.edits":
    "{count} ایڈٹس",
  "flow.plan.bar.boosted":
    "{count} بوسٹڈ ویڈیوز",
  "flow.plan.bar.deals": "{count} اضافی بوسٹڈ ڈیلز",
  "flow.plan.bar.left":
    "بچے ہوئے: {edits} مزید ایڈٹس یا {boosted} مزید بوسٹڈ ویڈیوز",
  "flow.plan.bar.topUp":
    "کریڈٹ پیک سے {credits}",
  "flow.plan.bar.topUpVideos":
    "کریڈٹ پیک سے {credits}، روزانہ {videos} مزید",
  "flow.plan.bar.included":
    "{credits} شامل",
  "flow.plan.freePosting":
    "عام پوسٹنگ مفت ہے، روزانہ {posts} تک۔",
  "flow.jump.checkMinutes":
    "اپنے منٹ دیکھ لیجیے۔",
  "flow.capacity.scenario": "اتنی ہی ویڈیوز پر: {same}/ماہ۔ {deals} فعال ڈیلز ({videos} ویڈیوز/دن) پر، ہر ڈیل کی ویڈیوز، معاوضہ اور فی ویڈیو وقت یکساں رکھنے سے: {scenario}/ماہ کی مثال۔ {limit}",
  "flow.capacity.proLimit": "Pro میں زیادہ سے زیادہ 5 ڈیلز ہیں۔",
  "flow.capacity.maxLimit": "Max میں ڈیلز کی حد نہیں؛ 10 ڈیلز صرف مثال ہیں، ضمانت نہیں۔",
  "flow.jump.timeHeading":
    "ایک ویڈیو کا وقت کہاں جاتا ہے",
  "flow.jump.leg.ideate":
    "آئیڈیا ڈھونڈنا",
  "flow.jump.leg.film":
    "شوٹ کرنا",
  "flow.jump.leg.edit":
    "ایڈٹ کرنا",
  "flow.jump.leg.post":
    "وارم اپ اور پوسٹ",
  "flow.jump.minutes":
    "{minutes} منٹ",
  "flow.jump.rowToday":
    "آج",
  "flow.jump.rowPlan":
    "{plan} کے ساتھ",
  "flow.jump.rippleDoes":
    "یہ Ripple کرتا ہے",
  "flow.jump.timeSummary":
    "آج ایک ویڈیو پر آپ کے {today} منٹ لگتے ہیں۔ {plan} پر {planMinutes} لگتے ہیں۔",
  "flow.jump.videosHeading":
    "روزانہ کی ویڈیوز",
  "flow.jump.capMark":
    "{cap} پر حد",
  "flow.jump.hoursBack":
    "ہر مہینے {hours} گھنٹے واپس۔",
  "flow.jump.dealsHeading": "آپ کتنے UGC ڈیل چلا سکتے ہیں",
  "flow.jump.dealsMore": "{plan} کے ساتھ آپ کی اپنی رفتار پر {count} مزید کی گنجائش۔",
  "flow.jump.dealsSame":
    "{plan} وہی ڈیل سنبھالتا ہے جو آپ ابھی چلاتے ہیں، اور ہر ایک میں زیادہ پوسٹ کرنے کی گنجائش دیتا ہے۔",
  "flow.jump.dealsNone":
    "اپنے ڈیل بتائیں، پھر دیکھیں کہ آپ کتنے مزید چلا سکتے ہیں۔",
  "flow.jump.dealsMoreTiles": "+{count} مزید",
  "flow.jump.editedOf": "{requested} میں سے {covered} آپ کے لیے ایڈٹ۔",
  "flow.jump.editedNone":
    "آپ نے ایڈٹنگ نہیں مانگی، اس لیے یہ آپ کے پاس رہتی ہے۔ جب چاہیں، {plan} آپ کے لیے ایڈٹ کرتا ہے۔",
  "flow.jump.asked": "{count} کی درخواست",
  "flow.cards.lead":
    "آپ کے مہینے کے لیے ہم نے {plan} چنا ہے۔ یہ تینوں حاضر ہیں۔",
  "flow.cards.billedYearly":
    "سالانہ بلنگ، ${total} فی سال، {percent}% رعایت",
  "flow.cards.monthly":
    "ماہانہ",
  "flow.cards.yearly":
    "سالانہ",
  "flow.cards.intervalAria":
    "ماہانہ کے بجائے سالانہ قیمتیں دکھائیں",

  "flow.back": "واپس",
  "flow.next": "آگے",
  "flow.seeResult": "دیکھیں آپ کتنا کمائیں گے",
  "flow.startOver": "دوبارہ شروع کریں",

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
  "badge.personal.warmup":
    "آٹو وارم اپ اس کے علاوہ ہر مہینے تقریباً {minutes} منٹ اور بچاتا ہے، جو اوپر گنے نہیں گئے۔",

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
  "plan.sameAsPro":
    "اس حجم پر Pro جتنا ہی۔ Max آپ کو روزانہ {extraPosts} پوسٹس اور دیتا ہے، اس وقت کے لیے جب یہ کم پڑنے لگے، اور Pro کے {proAccounts} کے مقابلے {maxAccounts} اکاؤنٹ سیٹس وارم اپ کرتا ہے۔",


  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.

  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.





  // ── The plan cards (2026-09-04): the short lists. Owner: "It's so wordy.
  // No one wants to read all this." Mirrors PLAN_CARD_LINES via en/landing/pricing.ts.
  "plan.line.lite.0": "روزانہ {posts} اپ لوڈ",
  "plan.line.lite.1": "{deals} UGC ڈیلز",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "روزانہ {refreshes} ویو ریفریش",
  "plan.line.lite.4": "Google Drive سے بیچ امپورٹ",
  "plan.line.pro.0": "روزانہ {posts} API پوسٹس",
  "plan.line.pro.1": "{deals} UGC ڈیلز، {boosted} بوسٹڈ فون پوسٹ شامل",
  "plan.line.pro.2": "ویڈیو ایڈیٹنگ آپ کے لیے",
  "plan.line.pro.3": "ہر ماہ {credits} کریڈٹس",
  "plan.line.pro.4": "انسپریشن لائبریری",
  "plan.line.max.0": "روزانہ {posts} API پوسٹس",
  "plan.line.max.1": "لامحدود UGC ڈیلز، {boosted} بوسٹڈ فون پوسٹس",
  "plan.line.max.2": "ویڈیو ایڈیٹنگ آپ کے لیے",
  "plan.line.max.3": "ہر ماہ {credits} کریڈٹس",
  "plan.line.max.4": "AI ریسرچ ایجنٹ",
  "plan.not.lite.0": "ویڈیو ایڈیٹنگ",
  "plan.not.lite.1": "بوسٹڈ فون پوسٹنگ",
  "plan.not.pro.0": "AI ریسرچ ایجنٹ",
  "plan.getHeading": "آپ کو کیا ملتا ہے",
  "plan.notHeading": "شامل نہیں",
  "plan.recommendedForYou": "آپ کے لیے تجویز کردہ",
  "plan.railsTipLabel": "فون سے اور فون کے بغیر پوسٹ کرنے کے بارے میں",
  "plan.railsSummary":
    "خودکار پوسٹنگ ہر پلان پر مفت ہے، اور اس کے لیے اکاؤنٹ کا پہلے سے وارم اپ ہونا ضروری ہے، کیونکہ یہ آپ کے لیے اکاؤنٹ وارم اپ نہیں کرتی۔ Ripple ٹیم آپ کے اکاؤنٹس اصلی فونز پر وارم اپ کرتی ہے اور آپ کے لیے پوسٹ کرتی ہے۔ کریڈٹس صرف ہینڈز آن پوسٹنگ اور ایڈیٹنگ کے لیے ہیں۔",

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
    "Ripple کے کری ایٹرز ایسی شارٹ فارم فوٹیج بھیجتے ہیں جسے ایڈیٹر کی ضرورت ہوتی ہے۔ آپ لائیو قطار سے اپنی پسند کی جابز لیتے ہیں، مقررہ وقت کے اندر ڈیلیور کرتے ہیں، اور ایسے کریڈٹ کماتے ہیں جو ڈالر بن کر نکلتے ہیں۔",
  "editors.hero.seeNumbers": "اعداد و شمار دیکھیں",
  "editors.specs.heading": "جاب، کاغذ پر",
  "editors.specs.pay": "ہر ڈیلیور شدہ ایڈٹ کی ادائیگی",
  "editors.specs.credit": "ایک کریڈٹ",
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
    "ہر ڈیلیور شدہ ایڈٹ آپ کے ایڈیٹر بیلنس میں {credits} کریڈٹ شامل کرتا ہے، اور ایک کریڈٹ ایک ڈالر ہے۔",
  "editors.money.idx": "02 / پیسہ",
  "editors.money.title": "ایک ایڈٹ، مکمل تفصیل",
  "editors.money.note":
    "پوری قیمت کی فہرست چار سطروں کی ہے، اور ہر عدد وہی ہے جو سسٹم واقعی نافذ کرتا ہے۔",
  "editors.rate.heading": "ریٹ کارڈ / فی ایڈٹ",
  "editors.rate.creatorPays": "کری ایٹر ادا کرتا ہے",
  "editors.rate.youEarn": "آپ کماتے ہیں",
  "editors.rate.rippleKeeps": "Ripple رکھتا ہے",
  "editors.rate.oneCredit": "1 کریڈٹ",
  "editors.rate.creditValue": "{value} USD",
  "editors.rate.withdrawal":
    "جیسے جیسے آپ ڈیلیور کرتے ہیں، کریڈٹ آپ کے ایڈیٹر بیلنس میں جمع ہوتے جاتے ہیں۔ جب آپ کو نقد چاہیے تو آپ وِد ڈرال کی درخواست کرتے ہیں۔ درخواست کرنے سے پیسہ نہیں بھیجا جاتا۔ Ripple آپ کے PayPal پر ہاتھ سے ادائیگی کرتا ہے، اس لیے یہ فوری نہیں ہوتا۔ نہ آٹو پے، نہ کوئی SLA۔ کم از کم {minimum} کریڈٹ چاہییں۔ پہلے ٹیکس فارم (US میں W-9، باقی جگہوں پر W-8BEN) فائل پر ہونا ضروری ہے۔",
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
  "editors.rules.parity.title": "کریڈٹ سے ڈالر",
  "editors.rules.parity.body":
    "ایک کریڈٹ ایک US ڈالر ہے۔ جاب پر جو ریٹ ہے وہی آپ کے بیلنس پر ہے، کچھ سمجھنے کی ضرورت نہیں۔",
  "editors.closing.title": "قطار کھلی ہے۔",
  "editors.closing.alreadyApproved": "پہلے سے منظور شدہ ہیں؟",
  "editors.footer.wordmark": "Ripple / ایڈیٹرز",
  "editors.footer.privacy": "پرائیویسی",
  "editors.footer.terms": "شرائط",
  // ─── Testimonials (the band between the still deep and the floor) ───────
  // The five quotes themselves are NOT here: a testimonial is a quotation and
  // is rendered lang="en". See lib/i18n/en/landing/testimonials.ts.
  "compare.heading": "VA اور شیڈیولرز بمقابلہ Ripple",
  "compare.row.post": "ایک ویڈیو",
  "compare.row.edit": "ایڈٹ",
  "compare.row.warmup": "وارم اپ",
  "compare.row.vpn": "VPN ڈراپ",
  "compare.va.post": "ہاتھ سے",
  "compare.va.edit": "اضافی خرچ",
  "compare.va.warmup": "ہاتھ سے",
  "compare.va.vpn": "VPN خطرہ",
  "compare.buffer.post": "شیڈول",
  "compare.repurpose.post": "کاپی",
  "compare.ripple.post": "ایک پوسٹ",
  "compare.no": "نہیں",
  "compare.yes": "ہاں",
  "compare.buffer.vpn": "API خطرہ",
  "compare.repurpose.vpn": "API خطرہ",
  "compare.ripple.vpn": "محفوظ",
  "testimonials.heading": "کریئیٹرز جو Ripple پر چلتے ہیں",
  "testimonials.role": "UGC کریئیٹر",
  "testimonials.readMore": "باقی پڑھیں",
  "testimonials.readLess": "کم دکھائیں",
  // ─── FAQ (above the floor): see lib/i18n/en/landing/faq.ts ───────────
  "faq.eyebrow": "FAQ",
  "faq.heading": "آپ کے سوال، ہمارے جواب۔",
  "faq.lede": "پوسٹنگ، وارم اپ اور ایڈیٹنگ کیسے کام کرتے ہیں، اور ان کی قیمت کیا ہے۔ کچھ اور پوچھنا ہو تو نیچے Contact استعمال کریں۔",
  "faq.group.start": "شروعات",
  "faq.group.posting": "پوسٹنگ اور وارم اپ",
  "faq.group.editing": "ایڈیٹنگ",
  "faq.group.plans": "پلان اور کریڈٹ",
  "faq.group.accounts": "اکاؤنٹس اور سپورٹ",
  "faq.start.what.q": "Ripple کیا ہے؟",
  "faq.start.what.a": "Ripple یو جی سی کریئیٹرز کے لیے ورک فلو ٹول ہے۔ آپ اپنی ویڈیوز شیڈول کرتے ہیں اور Ripple انہیں آپ کے اپنے اکاؤنٹس پر پوسٹ کرتا ہے۔ آپ خام کلپس ایڈیٹرز کو بھیجتے ہیں اور تیار ویڈیوز واپس پاتے ہیں۔ اپنے ویوز اور کمائی ایک ہی جگہ دیکھتے ہیں۔",
  "faq.start.platforms.q": "Ripple کن پلیٹ فارمز پر پوسٹ کرتا ہے؟",
  "faq.start.platforms.a": "Instagram، TikTok، YouTube اور Facebook۔ ہر ایک کو آپ Accounts پینل میں، اسی پلیٹ فارم کے اپنے لاگ اِن سے جوڑتے ہیں۔",
  "faq.posting.how.q": "پوسٹنگ کیسے کام کرتی ہے؟",
  "faq.posting.how.a": "ویڈیو اپ لوڈ کریں، کیپشن لکھیں، اپنے اکاؤنٹس اور وقت چنیں۔ Ripple اسی وقت آپ کے لیے پوسٹ کر دیتا ہے۔ نارمل پوسٹنگ ہر پلان میں ہے اور اس میں کبھی کریڈٹ نہیں لگتا، آپ کے پلان کی روزانہ حد تک۔",
  "faq.posting.warmup.q": "وارم اپ کیسے کام کرتا ہے؟",
  "faq.posting.warmup.a": "وارم اپ بوسٹڈ پوسٹنگ کے ساتھ آتا ہے۔ Ripple ٹیم اصلی فونز پر آپ کے اکاؤنٹس وارم اپ کرتی ہے اور آپ کے لیے پوسٹ کرتی ہے، اس لیے آپ کو خود کچھ شیڈول یا پبلش نہیں کرنا پڑتا۔ بوسٹڈ یو جی سی ڈیل وہ ڈیل ہے جو بوسٹڈ پوسٹنگ پر چلتی ہے۔ Pro میں {proBoosted} بوسٹڈ یو جی سی ڈیل شامل ہے اور Max میں {maxBoosted}۔ نارمل پوسٹنگ میں وارم اپ نہیں ہوتا، اس لیے اس کے لیے پہلے سے وارم اپ اکاؤنٹ چاہیے۔",
  "faq.editing.how.q": "ایڈیٹنگ کیسے کام کرتی ہے؟",
  "faq.editing.how.a": "اپنے خام کلپس کسی پوسٹ میں لگائیں اور انہیں Ripple ایڈیٹرز کو، یا اپنے مقرر کردہ ایڈیٹر کو بھیجیں۔ ایک ویڈیو بھیجیں، یا کئی ایک ساتھ۔ تیار ویڈیو اسی پوسٹ پر واپس آتی ہے، اور ترامیم مفت اور لامحدود ہیں۔ Ripple ایڈیٹرز کی قیمت فی ویڈیو {editCredits} کریڈٹ ہے، جو جاب بھیجتے وقت کٹتے ہیں۔ آپ کے مقرر کردہ ایڈیٹر پر کوئی کریڈٹ نہیں لگتا۔",
  "faq.editing.time.q": "ایک ایڈٹ میں کتنا وقت لگتا ہے؟",
  "faq.editing.time.a": "جب کوئی ایڈیٹر آپ کی جاب لے لیتا ہے تو تیار ویڈیو {deliveryHours} گھنٹوں کے اندر واپس آ جاتی ہے۔ اگر {claimHours} گھنٹوں میں کوئی ایڈیٹر اسے نہیں لیتا تو یہ منسوخ ہو جاتی ہے اور آپ کے کریڈٹ واپس آ جاتے ہیں۔",
  "faq.plans.price.q": "Ripple کی قیمت کیا ہے؟",
  "faq.plans.price.a": "Lite ماہانہ {lite} ہے، Pro {pro} اور Max {max}۔ ہر پلان میں چاروں پلیٹ فارمز پر نارمل پوسٹنگ شامل ہے۔ Pro اور Max میں ایڈیٹنگ اور بوسٹڈ پوسٹنگ بھی ملتی ہے۔ کوئی مفت پلان نہیں ہے۔",
  "faq.plans.credits.q": "کریڈٹ کیا ہیں؟",
  "faq.plans.credits.a": "ایک کریڈٹ ایک امریکی ڈالر ہے۔ کریڈٹ صرف دو چیزوں کے لیے ہیں: Ripple ایڈیٹرز، فی ویڈیو {editCredits} کریڈٹ، اور بوسٹڈ پوسٹنگ، ویڈیو جس بھی پلیٹ فارم پر جائے اس کے لیے {boostedCredits} کریڈٹ۔ Pro میں ہر ماہ {proCredits} کریڈٹ ملتے ہیں اور Max میں {maxCredits}۔ کریڈٹ کبھی ختم نہیں ہوتے۔ Lite میں کریڈٹ نہیں ہوتے۔",
  "faq.plans.trial.q": "کیا مفت ٹرائل ہے؟",
  "faq.plans.trial.a": "جی ہاں۔ {days} دن کی مکمل Max رسائی، کارڈ کی ضرورت نہیں۔ اس میں اتنے کریڈٹ ملتے ہیں کہ {posts} ویڈیوز ایڈٹ ہو کر بوسٹڈ پوسٹنگ سے پوسٹ ہو سکیں۔ {days} دن پورے ہونے پر آگے چلنے کے لیے آپ ایک پلان چنتے ہیں۔ خود بخود کچھ چارج نہیں ہوتا۔",
  "faq.plans.cancel.q": "کیا میں کسی بھی وقت منسوخ کر سکتا ہوں؟",
  "faq.plans.cancel.a": "جی ہاں۔ Billing کھولیں، Cancel subscription دبائیں اور کھلنے والے Stripe صفحے پر تصدیق کریں۔ وہیں سے آپ اپنا پلان بدل یا کم بھی کر سکتے ہیں۔",
  "faq.accounts.safe.q": "کیا میرا اکاؤنٹ محفوظ ہے؟",
  "faq.accounts.safe.a": "Ripple کبھی آپ کے سوشل میڈیا پاس ورڈ نہیں مانگتا۔ آپ ہر پلیٹ فارم کے اپنے صفحے پر لاگ اِن کرتے ہیں، اس لیے آپ کا پاس ورڈ ہم تک پہنچتا ہی نہیں۔ ہمارے پاس جو ایکسیس ٹوکن رہتے ہیں وہ AES-256-GCM سے انکرپٹڈ ہیں۔",
  "faq.accounts.support.q": "مدد کیسے ملے گی؟",
  "faq.accounts.support.a": "ہر کریئیٹر کو Ripple ٹیم کے ساتھ ایک پرائیویٹ Discord چینل ملتا ہے۔ ایپ کے Support صفحے پر فوری جواب ہیں اور اس چینل تک ایک کلک میں پہنچنے کا راستہ۔ ابھی سائن اپ نہیں کیا؟ نیچے Contact استعمال کریں۔",
} satisfies Namespace;
