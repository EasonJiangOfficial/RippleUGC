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
  "nav.features": "فیچرز",
  "nav.howItWorks": "یہ کیسے کام کرتا ہے",
  "nav.pricing": "قیمتیں",
  "nav.forEditors": "ایڈیٹرز کے لیے",
  "nav.signIn": "سائن ان",
  "nav.getStarted": "شروع کریں",
  "nav.toggleMenu": "نیویگیشن مینو کھولیں یا بند کریں",

  // ─── Hero ───────────────────────────────────────────────────────────────
  "hero.morph1": "آٹومیٹ کریں",
  "hero.morph2": "بڑھائیں",
  "hero.morph3": "آسان بنائیں",
  "hero.morph4": "کمائیں",
  "hero.pill": "اب Instagram، TikTok، YouTube اور Facebook پر پوسٹنگ",
  "hero.headlineLine1": "اپنا UGC",
  "hero.headlineLine2": "کنٹینٹ ورک فلو۔",
  "hero.subhead":
    "اپنے تمام اکاؤنٹس پر Instagram، TikTok، YouTube اور Facebook کے لیے ویڈیوز شیڈول کریں۔ ایک بار اپ لوڈ کریں، وقت طے کریں، اور باقی سب RippleUGC پر چھوڑ دیں، آپ کے سونے کے دوران بھی۔",
  "hero.cta": "اپنا مفت ٹرائل شروع کریں",

  // ─── Logo bar ───────────────────────────────────────────────────────────
  "logos.heading": "ان برانڈز کے کریئٹرز اسے استعمال کرتے ہیں",

  // ─── Workflow strip ─────────────────────────────────────────────────────
  "workflow.eyebrow": "ورک فلو",
  "workflow.headingLead": "آپ بنائیں۔ ہم سنبھالیں",
  "workflow.headingAccent": "باقی سب۔",
  "workflow.subhead":
    "RippleUGC آپ کے کنٹینٹ ورک فلو کا ہر قدم آٹومیٹ کرتا ہے، سوائے تخلیقی حصے کے، تاکہ آپ اہم کام پر توجہ دے سکیں۔",
  "workflow.ofSix": "از 6",
  "workflow.hrs": "گھنٹے",
  "workflow.automatedShort": "آٹومیٹڈ",
  "workflow.savedShort": "بچت / ماہ",
  "workflow.extraShort": "اضافی / ماہ",
  "workflow.maxNote":
    "Max پلان: {brands} برانڈز × {perDay}/دن۔ ویو بونس شامل نہیں۔",
  "workflow.stepsAutomated": "مراحل آٹومیٹڈ",
  "workflow.savedPerMonth": "ہر ماہ کی بچت",
  "workflow.extraEarning": "اضافی کمائی کا امکان/ماہ",
  "workflow.maxEarningsNote":
    "زیادہ سے زیادہ کمائی: {brands} برانڈز × {perBrandPerDay} ویڈیوز/دن = {perDay}/دن۔ اپ لوڈ اور پوسٹنگ آٹومیٹ کرنے سے فی ویڈیو تقریباً {minutes} منٹ بچتے ہیں۔ یہ وقت فلمنگ میں لگائیں تو ہر ماہ تقریباً {extraVideos} مزید ویڈیوز، ہر ایک ${pay} کی۔ ویو بونس شامل نہیں۔",
  "workflow.step.inspiration": "آئیڈیا ڈھونڈنا",
  "workflow.step.filming": "فلمنگ",
  "workflow.step.editing": "ایڈیٹنگ",
  "workflow.step.warmup": "اکاؤنٹ وارم اپ کرنا",
  "workflow.step.posting": "پوسٹنگ",
  "workflow.step.payment": "پیمنٹ ٹریک کرنا",
  "workflow.postingNote": "ویوز پر اثر نہیں پڑتا",
  "workflow.tagAutomated": "آٹومیٹڈ",
  "workflow.tagYou": "آپ",

  // ─── Solo 1: scheduling ─────────────────────────────────────────────────
  "scheduling.eyebrow": "شیڈولنگ",
  "scheduling.headingLead": "ایک بار شیڈول کریں، پوسٹ ہو",
  "scheduling.headingAccent": "ہر جگہ",
  "scheduling.body":
    "اپنے سارے Instagram، TikTok، YouTube اور Facebook اکاؤنٹس جوڑیں۔ ویڈیو چنیں، کیپشن لکھیں، وقت منتخب کریں، اور RippleUGC اسے خود بخود ہر منتخب اکاؤنٹ پر پوسٹ کر دیتا ہے۔ کیلنڈر میں ڈریگ اینڈ ڈراپ کر کے فوراً وقت بدلیں۔ پوسٹس پلیٹ فارمز کے سرکاری APIs سے جاتی ہیں، اس لیے آٹو پوسٹنگ",
  "scheduling.bodyEmphasis": "آپ کے ویو کاؤنٹ یا ریچ پر کبھی اثر نہیں ڈالتی",
  "scheduling.bullet1": "آٹو پوسٹنگ آپ کے ویو کاؤنٹ یا ریچ پر کبھی اثر نہیں ڈالتی",
  "scheduling.bullet2": "ایک ساتھ کئی اکاؤنٹس پر پوسٹ کریں",
  "scheduling.bullet3": "مہینہ، ہفتہ اور دن کے ویوز والا بصری کیلنڈر",
  "scheduling.bullet4": "پوسٹ کا وقت بدلنے کے لیے ڈریگ اینڈ ڈراپ",
  "scheduling.bullet5": "عارضی ناکامی پر خودکار دوبارہ کوشش",
  "scheduling.mock.newPost": "نئی پوسٹ",
  "scheduling.mock.caption": "کیپشن",
  "scheduling.mock.captionHint":
    "یہ Instagram، TikTok، YouTube اور Facebook پر کیپشن کے طور پر پوسٹ ہوگا",
  "scheduling.mock.captionPlaceholder": "ایک دلچسپ کیپشن لکھیں...",
  "scheduling.mock.script": "اسکرپٹ",
  "scheduling.mock.scriptHint": "صرف ذاتی نوٹس، پوسٹ کرتے وقت شامل نہیں ہوتے",
  "scheduling.mock.scriptPlaceholder": "آپ کے اہم نکات، اسکرپٹ نوٹس...",
  "scheduling.mock.hashtags": "# ہیش ٹیگز",
  "scheduling.mock.hashtagsHint": "پوسٹ کرتے وقت تفصیل کے آخر میں لگ جاتے ہیں",
  "scheduling.mock.video": "ویڈیو",
  "scheduling.mock.file": "فائل",
  "scheduling.mock.uploadCta": "اپ لوڈ کے لیے کلک کریں یا ڈریگ کریں",
  "scheduling.mock.uploadFormats": "MP4، MOV، WebM، 500MB تک",
  "scheduling.mock.schedule": "شیڈول",
  "scheduling.mock.scheduleValue": "1 اپریل 2026، صبح 9:00 بجے",
  "scheduling.mock.accounts": "اکاؤنٹس",
  "scheduling.mock.submit": "منظوری کے لیے بھیجیں",
  "scheduling.mock.schedulePost": "پوسٹ شیڈول کریں",

  // ─── Solo 2: earnings ───────────────────────────────────────────────────
  "earningsSection.eyebrow": "کمائی",
  "earningsSection.headingLead": "ٹریک کریں",
  "earningsSection.headingAccent": "ہر",
  "earningsSection.headingTail": "ڈالر جو آپ کماتے ہیں",
  "earningsSection.subhead":
    "دیکھیں کہ آپ نے کتنا کمایا: فی ویڈیو، فی UGC ڈیل، فی مہینہ۔ RippleUGC خود بخود بیس پے اور ویوز پر ملنے والے بونس کا حساب کرتا ہے، تو آپ کو ہمیشہ پتا ہوتا ہے کہ آپ کے کتنے بنتے ہیں۔",
  "earningsSection.mock.title": "فنانسز",
  "earningsSection.mock.subtitle":
    "اپنی تمام UGC ڈیلز اور ویڈیوز کی کمائی ٹریک کریں۔",
  "earningsSection.mock.exportCsv": "CSV ایکسپورٹ کریں",
  "earningsSection.mock.totalEarned": "کل کمائی",
  "earningsSection.mock.thisMonth": "اس مہینے",
  "earningsSection.mock.avgPerVideo": "اوسط فی ویڈیو",
  "earningsSection.mock.totalVideos": "کل ویڈیوز",
  "earningsSection.mock.chartTitle": "وقت کے ساتھ کمائی",
  "earningsSection.mock.week": "ہفتہ",
  "earningsSection.mock.month": "مہینہ",
  "earningsSection.mock.year": "سال",
  "earningsSection.mock.basePay": "بیس پے",
  "earningsSection.mock.viewBonus": "ویو بونس",
  "earningsSection.mock.monthOct": "اکتوبر",
  "earningsSection.mock.monthNov": "نومبر",
  "earningsSection.mock.monthDec": "دسمبر",
  "earningsSection.mock.monthJan": "جنوری",
  "earningsSection.mock.monthFeb": "فروری",
  "earningsSection.mock.monthMar": "مارچ",
  "earningsSection.mock.monthApr": "اپریل",
  "earningsSection.bullet1": "فی ویڈیو بیس پے اور ویو بونس کی ٹریکنگ",
  "earningsSection.bullet2": "UGC ڈیل، مدت یا پلیٹ فارم کے حساب سے فلٹر کریں",
  "earningsSection.bullet3": "جب چاہیں اپنی کمائی CSV میں ایکسپورٹ کریں",

  // ─── Solo 3: dashboard ──────────────────────────────────────────────────
  "dashboard.eyebrow": "ڈیش بورڈ",
  "dashboard.headingLead": "آپ کا",
  "dashboard.headingAccent": "کمانڈ سینٹر",
  "dashboard.headingTail": "ایک نظر میں",
  "dashboard.subhead":
    "دیکھیں کہ کتنی پوسٹس شیڈول ہیں، آج کتنی لائیو ہوئیں، اور کہیں کوئی ناکامی تو نہیں، سب ایک ہی ڈیش بورڈ سے۔ ریئل ٹائم اعداد و شمار، حالیہ سرگرمی اور کام کی معلومات، بغیر مینو کھنگالے۔",
  "dashboard.bullet1": "شیڈول، پبلش اور ناکام پوسٹس کی گنتی",
  "dashboard.bullet2": "لائیو اسٹیٹس کے ساتھ حالیہ پوسٹ سرگرمی",
  "dashboard.bullet3": "ناکامی کی فوری اطلاع، تاکہ کچھ نظر انداز نہ ہو",
  "dashboard.mock.totalPosted": "کل پوسٹ",
  "dashboard.mock.scheduled": "شیڈول شدہ",
  "dashboard.mock.totalViews": "کل ویوز",
  "dashboard.mock.earnings": "کمائی",
  "dashboard.mock.thisWeek": "اس ہفتے",
  "dashboard.mock.failed": "ناکام",

  // ─── Solo 4: Google Drive auto-schedule ─────────────────────────────────
  "drive.eyebrow": "آٹو شیڈول",
  "drive.headingLine1": "ویڈیوز Drive میں ڈالیں،",
  "drive.headingLine2Lead": "ہم سنبھالیں",
  "drive.headingLine2Accent": "باقی سب",
  "drive.subhead":
    "کسی بھی UGC ڈیل کے ساتھ ایک Google Drive فولڈر جوڑیں۔ جب بھی آپ نئی ویڈیو ڈالیں، RippleUGC اسے خود پہچانتا ہے، اپ لوڈ کرتا ہے، اور آپ کے روزانہ پوسٹنگ ہدف کے مطابق وقت پھیلا کر آپ کے اکاؤنٹس پر شیڈول کر دیتا ہے۔",
  "drive.bullet1": "ہر 2 منٹ بعد نئی ویڈیوز خود پہچان لیتا ہے",
  "drive.bullet2": "آپ کے روزانہ پوسٹ ہدف کے مطابق سمجھدار شیڈولنگ",
  "drive.bullet3": "فائل کا نام کیپشن بنتا ہے، ساتھ UGC ڈیل کے ڈیفالٹ ہیش ٹیگز",
  "drive.bullet4": "ذاتی اور شیئرڈ، دونوں طرح کے Google Drive فولڈرز چلتے ہیں",
  "drive.mock.connected": "منسلک",
  "drive.mock.slot": "{time} · آٹو شیڈولڈ",

  // ─── And more (carousel) ────────────────────────────────────────────────
  "more.eyebrow": "اور بھی بہت کچھ",
  "more.headingLead": "باقی",
  "more.headingAccent": "ہر چیز",
  "more.headingTail": "جو آپ کو چاہیے",
  "more.subhead": "طاقتور ٹولز جو آپ کے کنٹینٹ ورک فلو کو مکمل کرتے ہیں۔",

  "more.calendar.title": "بصری کنٹینٹ کیلنڈر",
  "more.calendar.desc":
    "اپنا پورا کنٹینٹ شیڈول ایک نظر میں دیکھیں۔ مہینہ، ہفتہ یا دن کا ویو۔ وقت بدلنے کے لیے ڈریگ اینڈ ڈراپ کریں۔",
  "more.calendar.placeholder":
    "بصری کنٹینٹ کیلنڈر، مہینے کے ویو میں شیڈول شدہ Instagram اور TikTok پوسٹس کے ساتھ",
  "more.calendar.monthLabel": "اپریل 2026",
  "more.calendar.week": "ہفتہ",
  "more.calendar.month": "مہینہ",

  "more.scraper.title": "ویڈیو انسپیریشن اسکریپر",
  "more.scraper.desc":
    "مقابل اکاؤنٹس اسکریپ کریں اور دیکھیں کیا وائرل ہو رہا ہے۔ ویو کاؤنٹ، لائکس، اینگیجمنٹ۔ جو چلتا ہے وہ ڈھونڈیں۔",
  "more.scraper.placeholder":
    "ویڈیو انسپیریشن اسکریپر، مقابل TikTok اور Instagram ویڈیوز ویو کاؤنٹ اور اینگیجمنٹ کے ساتھ",
  "more.scraper.trending": "ٹرینڈنگ ویڈیوز",

  "more.library.title": "کلاؤڈ ویڈیو لائبریری",
  "more.library.desc":
    "ایک بار اپ لوڈ کریں، ہمیشہ استعمال کریں۔ آپ کی ساری ویڈیوز محفوظ، کسی بھی اکاؤنٹ پر شیڈول کرنے کے لیے تیار۔",
  "more.library.placeholder":
    "کلاؤڈ ویڈیو لائبریری، اپ لوڈ کی گئی UGC ویڈیوز سوشل اکاؤنٹس پر شیڈول کرنے کے لیے تیار",
  "more.library.yourVideos": "آپ کی ویڈیوز",
  "more.library.fileCount": "{count} فائلیں",

  "more.batch.title": "Google Drive سے بیچ اپ لوڈ",
  "more.batch.desc":
    "Drive فولڈر کا لنک پیسٹ کریں، ساری ویڈیوز اسکین کریں، اور خودکار وقفوں کے ساتھ ایک ساتھ شیڈول کریں۔",
  "more.batch.placeholder":
    "Google Drive سے بیچ ویڈیو اپ لوڈ، خودکار وقفوں والے شیڈول اوقات کے ساتھ",
  "more.batch.mockTitle": "بیچ اپ لوڈ",
  "more.batch.uploadCta": "اپ لوڈ اور شیڈول ({count})",

  "more.inspiration.title": "انسپیریشن لائبریری اور ریسرچ ایجنٹ",
  "more.inspiration.desc":
    "ٹرینڈنگ ویڈیوز اپنی لائبریری میں محفوظ کریں اور AI ریسرچ ایجنٹ سے پوچھیں کہ کیا چل رہا ہے: جیتنے والے فارمیٹس، ہکس اور نِچ، اصلی کریئٹرز سے نکالے گئے۔",
  "more.inspiration.placeholder":
    "محفوظ ٹرینڈنگ ویڈیوز کی انسپیریشن لائبریری، اور AI ریسرچ ایجنٹ بتاتا ہوا کہ کیا چل رہا ہے",
  "more.inspiration.aiBadge": "AI",
  "more.inspiration.agent": "ریسرچ ایجنٹ",
  "more.inspiration.views": "{count} ویوز",
  "more.inspiration.quote":
    "پہلے 2 سیکنڈ میں ہک اور ساتھ سوال والا کیپشن، ابھی آپ کے نِچ میں سب سے زیادہ سیو لا رہا ہے۔",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.headingLead": "آپ اصل میں کتنا",
  "pricing.headingAccent": "کما رہے ہیں",
  "pricing.flowSubhead":
    "آپ کی ویڈیوز، آپ کی پے اور آپ کے گھنٹوں کے بارے میں چار سوال۔ نہ سائن اپ، نہ پہلے کچھ پڑھنا۔",
  "pricing.costEyebrow": "اور اس کی قیمت کیا ہے",
  "pricing.lockedHeading": "اسے دیکھنے کے لیے چاروں سوال مکمل کریں۔",
  "pricing.lockedCta": "مجھے سوالات پر لے چلیں",
  "pricing.monthly": "ماہانہ",
  "pricing.yearly": "سالانہ",
  "pricing.saveUpTo": "{percent}% تک بچت",
  "pricing.toggleAria": "سالانہ بلنگ آن یا آف کریں",
  "pricing.trialCtaMax": "اپنا مفت ٹرائل شروع کریں",
  "pricing.trialNoCard": "کارڈ کی ضرورت نہیں۔",
  "pricing.trialFinePrint": "{days} دن تک مفت۔ جب چاہیں منسوخ کریں۔",
  "pricing.badgeMostPopular": "سب سے مقبول",
  "pricing.badgePowerCreator": "پاور کریئٹر",
  "pricing.ugcVideos": "UGC ویڈیوز",
  "pricing.perMonthUnit": "/ماہ",
  "pricing.perMonth": "${price}/ماہ",
  "pricing.yearlyBilling": "${total}/سال سالانہ بل · {percent}% رعایت",
  "pricing.billedMonthly": "ماہانہ بل",
  "pricing.priceExplainer": "{count} ویڈیوز آپ کو کتنا دیتی ہیں، یہ ویڈیو کی حد نہیں",
  "pricing.choose": "{plan} منتخب کریں",

  // ─── Final CTA ──────────────────────────────────────────────────────────
  "finalCta.headingLead": "اب بس، ہاتھ سے پوسٹ کرنا",
  "finalCta.headingAccent": "چھوڑ دیں",
  "finalCta.subhead":
    "ان کریئٹرز کے ساتھ شامل ہوں جو RippleUGC سے اپنی UGC کنٹینٹ پائپ لائن آٹومیٹ کر رہے ہیں۔",
  "finalCta.button": "مفت شروع کریں",
  "finalCta.fineprint": "کریڈٹ کارڈ کی ضرورت نہیں · جب چاہیں منسوخ کریں",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "اپنا UGC کنٹینٹ ورک فلو آٹومیٹ کریں۔",
  "footer.product": "پروڈکٹ",
  "footer.features": "فیچرز",
  "footer.pricing": "قیمتیں",
  "footer.howItWorks": "یہ کیسے کام کرتا ہے",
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
  "flow.question.posted": "مہینے میں کتنی ویڈیوز آپ کے لیے پوسٹ ہوں؟",
  "flow.hint.posted": "ہر برانڈ، ہر پلیٹ فارم، سب ملا کر۔",
  "flow.question.edited": "ان میں سے کتنی آپ کے لیے ایڈٹ ہوں؟",
  "flow.hint.edited":
    "کٹس، کیپشنز، آواز، ایکسپورٹ۔ یہ کام آپ نہیں کرتے، ہمیں سونپ دیتے ہیں۔",
  "flow.question.boosted":
    "کتنی ویڈیوز وارم اپ کر کے آپ کے لیے پوسٹ کی جائیں؟",
  "flow.hint.boosted":
    "ہماری ٹیم اصلی فونز پر آپ کے اکاؤنٹس وارم اپ کرتی ہے، پھر آپ کے لیے پوسٹ کرتی ہے۔",
  "flow.question.deals": "آپ ایک ساتھ کتنی UGC ڈیلز چلاتے ہیں؟",
  "flow.hint.deals": "وہ برانڈز جن کے ساتھ ابھی آپ کا کنٹریکٹ ہے۔",
  "flow.field.videos.suffix": "ویڈیوز فی مہینہ",
  "flow.field.exact": "درست تعداد",

  "flow.plan.heading": "وہ پلان جو آپ کے مہینے پر پورا اترتا ہے",
  "flow.plan.pick": "{plan} ہی ٹھیک رہے گا۔",
  "flow.plan.needPosts": "مہینے میں {posts} پوسٹس، دن میں {perDay}",
  "flow.plan.needEdits": "{edits} آپ کے لیے ایڈٹ ہوں گی",
  "flow.plan.needBoosted": "{boosted} بوسٹڈ، {deals} بوسٹڈ ڈیلز میں",
  "flow.plan.needDeals": "{deals} UGC ڈیلز",
  "flow.plan.needCredits": "مہینے میں {credits} کریڈٹس",
  "flow.plan.col.deals": "UGC ڈیلز",
  "flow.plan.col.posts": "روزانہ پوسٹس",
  "flow.plan.col.boosted": "بوسٹڈ ڈیلز",
  "flow.plan.col.editing": "آپ کے لیے ایڈیٹنگ",
  "flow.plan.col.credits": "شامل کریڈٹس",
  "flow.plan.unlimited": "لامحدود",
  "flow.plan.none": "اس پلان میں نہیں",
  "flow.plan.yes": "شامل ہے",
  "flow.plan.recommended": "تجویز کردہ",
  "flow.plan.fits": "آپ کا مہینہ پورا کرتا ہے",
  "flow.plan.doesNotFit": "آپ کا مہینہ پورا نہیں کرتا",
  "flow.plan.topUp":
    "آپ کے پاس {short} کریڈٹس کم ہیں۔ {pack} ٹاپ اپ {credits} بڑھا دیتا ہے اور کام بن جاتا ہے۔",
  "flow.plan.assumption":
    "بوسٹڈ ڈیلز کا حساب آپ کی ان ویڈیوز کے تناسب سے لگایا جاتا ہے جنہیں آپ بوسٹ کرانا چاہتے ہیں، اور ہر بوسٹڈ پوسٹ کی قیمت {platforms} پلیٹ فارمز پر لگائی جاتی ہے۔",

  "flow.reveal.withEyebrow": "Ripple کے ساتھ آپ {plan} پر جو کمائیں گے",
  "flow.reveal.delta": "ہر مہینے {amount} زیادہ",
  "flow.reveal.eyebrow": "آج آپ جو کماتے ہیں، Ripple سے پہلے",
  "flow.reveal.hoursLine":
    "یہ وہ پیسہ ہے جو آپ پہلے ہی کماتے ہیں، اور اس پر آپ کے {hours} گھنٹے لگتے ہیں۔",
  "flow.reveal.videosLine":
    "{days} دنوں میں {videos} ویڈیوز، ہر ایک {minutes} منٹ کی۔",
  "flow.reveal.impossibleDay":
    "یہ ایک دن میں ایک پورے دن کے کام سے بھی زیادہ بنتا ہے۔ اپنے منٹ ایک بار دیکھ لیں؟",
  "flow.reveal.takes": "ان {total} منٹوں میں سے {saved} منٹ Ripple لے لیتا ہے۔",
  "flow.reveal.savingsHeading": "ہر پلان آپ کا کتنا بچاتا ہے",
  "flow.reveal.savingsRow": "ہر ماہ {hours} گھنٹے کی بچت، یعنی {amount}۔",
  "flow.reveal.savingsWarmup":
    "ساتھ ہی تقریباً {minutes} منٹ کا اکاؤنٹ وارم اپ، جو آپ کو کبھی لگانا ہی نہیں پڑتا۔",
  "flow.reveal.savingsTie":
    "جب تک آپ دن میں {posts} سے زیادہ پوسٹ نہیں کرتے، Max کی کمائی Pro جتنی ہی رہتی ہے۔ اس سے اوپر Pro کی حد آ جاتی ہے اور Max چلتا رہتا ہے۔",
  "flow.reveal.seePlans": "دیکھیں ہر پلان سے آپ کو کیا ملتا ہے",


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


  "plan.tagline.lite":
    "آٹو پوسٹنگ اور مکمل انسپیریشن لائبریری۔ نہ کریڈٹس، نہ بوسٹڈ UGC ڈیلز۔",
  "plan.tagline.pro":
    "بوسٹڈ UGC ڈیلز، ساتھ ہینڈز آن پوسٹنگ اور ایڈیٹنگ کے لیے کریڈٹس۔",
  "plan.tagline.max":
    "API پوسٹنگ کی وہ حد جو Pro پر پیسوں سے بھی نہیں ملتی: دن میں 100۔",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.
  "plan.inherit": "{plan} کا سب کچھ، مزید:",

  "plan.included.lite.0": "روزانہ {posts} ویڈیو اپ لوڈز",
  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.
  "plan.included.lite.1": "{deals} UGC ڈیلز",
  "plan.included.lite.2": "Instagram، TikTok، YouTube اور Facebook پر آٹو پوسٹ",
  "plan.included.lite.3": "روزانہ {refreshes} ویو ریفریش",
  "plan.included.lite.4": "Google Drive بیچ امپورٹ",
  "plan.included.lite.5": "ویڈیو انسپیریشن اسکریپر",

  "plan.included.pro.0": "روزانہ {posts} API پوسٹس، کریڈٹ کے بغیر",
  "plan.included.pro.1": "{deals} UGC ڈیلز، بوسٹڈ یا نارمل",
  "plan.included.pro.2":
    "{boosted} بوسٹڈ UGC ڈیل شامل، {deals} میں سے زیادہ سے زیادہ {ceiling} بوسٹڈ ہو سکتی ہیں",
  "plan.included.pro.3": "روزانہ {refreshes} ویو ریفریشز",
  "plan.included.pro.4":
    "پریمیم پوسٹنگ اور ایڈیٹنگ کے لیے ہر ماہ {credits} کریڈٹس",
  "plan.included.pro.5": "Google Drive بیچ امپورٹ",
  "plan.included.pro.6": "ویڈیو انسپیریشن اسکریپر",

  "plan.included.max.0": "روزانہ {posts} API پوسٹس، کریڈٹ کے بغیر",
  "plan.included.max.1": "لامحدود UGC ڈیلز، بوسٹڈ یا نارمل",
  "plan.included.max.2":
    "{boosted} بوسٹڈ UGC ڈیلز شامل، اس کے بعد جتنی چاہیں شامل کریں",
  "plan.included.max.3": "روزانہ {refreshes} ویو ریفریشز",
  "plan.included.max.4":
    "پریمیم پوسٹنگ اور ایڈیٹنگ کے لیے ہر ماہ {credits} کریڈٹس",
  "plan.included.max.5": "Google Drive بیچ امپورٹ",
  "plan.included.max.6": "ویڈیو انسپیریشن اسکریپر",
  "plan.included.max.7": "AI ریسرچ ایجنٹ",
  "plan.included.max.8":
    "پلانر کی چار گنا رینج: فی UGC ڈیل 120 کھلے سلاٹس، 30 نہیں",

  "plan.notIncludedLite.0": "ویڈیو ایڈیٹنگ (آٹو ایڈیٹنگ اور ایڈیٹر ریکویسٹ)",
  "plan.notIncludedLite.1": "بوسٹڈ UGC ڈیلز (آپ کے لیے وارم اپ اور پوسٹ)",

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
} satisfies Namespace;
