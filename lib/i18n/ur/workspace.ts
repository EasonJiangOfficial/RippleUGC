/**
 * URDU — the `workspace` namespace. A translation of
 * `lib/i18n/en/workspace.ts`; the English file stays the source of truth for
 * which keys exist.
 *
 * Register: plain workplace Urdu with the loanwords editors actually use
 * (ڈیش بورڈ، سیٹنگز، ورک اسپیس، پورٹ فولیو، ٹائم زون، چیک لسٹ).
 *
 * ⚠️ THE APPLICATION IS READ BEFORE ANY LOCALE IS KNOWN, so `application.*`,
 * `become.*` and `summary.*` are translated for completeness and will normally
 * still render in English. See the English file's docblock.
 *
 * ⛔ Latin script, untranslated: Ripple, Discord, Drive, Google, PayPal, and
 * the folder markers READY and RAW (they are the literal folder names).
 * ⚠️ NO em dashes in any VALUE below: __tests__/copy/no-emdash-ui.test.ts.
 * ⚠️ NO raw bidi control characters (U+200E, U+200F, U+202A-U+202E). The
 * LOGICAL order below is the correct one; rendering is the RTL layout's job.
 */
import type { Namespace } from "../catalogue";

export const workspace = {
  "editorContact.waiting": "ایڈیٹر کا انتظار ہے",
  "editorContact.editor": "ایڈیٹر",
  "editorContact.unavailable": "Discord صارف نام دستیاب نہیں ہے",
  "editorContact.copyLabel": "ایڈیٹر کا Discord مینشن کاپی کریں",
  "editorContact.copied": "کاپی ہو گیا",
  "editorContact.copy": "مینشن کاپی کریں",

  "handOffNote.fieldLabel": "آپ کے ایڈیٹر کے لیے نوٹس (اختیاری)",
  "handOffNote.fieldPlaceholder": "جو کچھ آپ کے ایڈیٹر کو جاننا چاہیے: ہُک، رفتار، میوزک، کیا کاٹنا ہے۔",
  "handOffNote.fromCreator": "کریئیٹر کے نوٹس",

  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "ڈیش بورڈ",
  "shell.nav.jobs": "جابز",
  "shell.nav.marketplace": "بازار",
  "shell.nav.joinTeam": "ٹیم میں شامل ہوں",
  "shell.nav.earnings": "کمائی",
  "shell.nav.resources": "وسائل",
  "shell.nav.assignments": "اسائنمنٹس",
  "shell.nav.clients": "آپ کے کلائنٹس",
  "shell.role.editor": "ایڈیٹر",
  "shell.role.headEditor": "مرکزی ایڈیٹر",

  // ─── SHARED FAILURE COPY (two files say exactly this) ───────────────────
  "common.error.load": "لوڈ نہیں ہو سکا ({status})",
  "common.error.generic": "کچھ غلط ہو گیا",

  // ─── THE APPLICATION FORM (EditorApplicationForm.tsx) ───────────────────
  "application.question.optional": "اختیاری",
  "application.email.notice":
    "منظوری ملتے ہی ہم {email} پر ای میل بھیجتے ہیں۔ یہ آپ کے Ripple اکاؤنٹ کا پتہ ہے۔ اسے سیٹنگز میں بدلیں، یہاں نہیں۔",
  "application.email.fallback": "آپ کے Ripple اکاؤنٹ کا ای میل",
  "application.selectPrompt": "منتخب کریں…",

  "application.country.label": "آپ کہاں رہتے ہیں؟",
  "application.country.help":
    "اس سے طے ہوتا ہے کہ آپ کا ایڈیٹر ورک اسپیس کس زبان میں کھلے گا۔ زبان آپ کبھی بھی سیٹنگز میں بدل سکتے ہیں۔",
  "application.country.placeholder": "ملک منتخب کریں",
  "application.country.US": "ریاستہائے متحدہ امریکہ",
  "application.country.IN": "بھارت",
  "application.country.PH": "فلپائن",
  "application.country.PK": "پاکستان",
  "application.country.ID": "انڈونیشیا",

  "application.portfolio.label": "پورٹ فولیو یا ریل کے لنکس",
  "application.portfolio.help":
    "فیصلہ اسی سے ہوتا ہے۔ ایک ریل، ایک Drive فولڈر، ایک چینل: جہاں بھی آپ کا مکمل کام دیکھا جا سکے۔ زیادہ سے زیادہ {max} لنکس۔",
  "application.portfolio.linkLabel": "پورٹ فولیو لنک {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "لنک {index} ہٹائیں",
  "application.portfolio.addLink": "ایک اور لنک شامل کریں",

  "application.years.label": "شارٹ فارم ویڈیو ایڈیٹنگ کے کتنے سال",
  "application.years.UNDER_1": "ایک سال سے کم",
  "application.years.ONE_TO_TWO": "1 سے 2 سال",
  "application.years.THREE_TO_FIVE": "3 سے 5 سال",
  "application.years.FIVE_PLUS": "5 سال یا اس سے زیادہ",

  "application.software.label": "بنیادی سافٹ ویئر",
  "application.software.otherLabel": "کون سا دوسرا سافٹ ویئر",
  "application.software.otherPlaceholder": "کون سا؟",
  // Product names. Identical in all five catalogues on purpose.
  "application.software.CAPCUT": "CapCut",
  "application.software.PREMIERE_PRO": "Premiere Pro",
  "application.software.AFTER_EFFECTS": "After Effects",
  "application.software.DAVINCI_RESOLVE": "DaVinci Resolve",
  "application.software.FINAL_CUT": "Final Cut Pro",
  "application.software.OTHER": "دیگر",

  "application.capacity.label": "ایک ہفتے میں کتنی ویڈیوز مکمل کر سکتے ہیں",
  "application.capacity.help":
    "حقیقت پسند رہیں: ہم اسی کے مطابق جابز دیتے ہیں۔ الگ بات یہ ہے کہ Ripple آپ کو ایک وقت میں {max} جابز رکھنے دیتا ہے، تو یہاں بڑے نمبر کا مطلب تیز کام ہے، لمبی قطار نہیں۔",
  "application.capacity.option": "{count} فی ہفتہ",

  "application.turnaround.label": "ایک ویڈیو پر عام طور پر کتنا وقت لگتا ہے",
  "application.turnaround.help":
    "جاب لینے سے لے کر ڈیلیور کرنے تک۔ Ripple کی اپنی ڈیڈلائن {hours} گھنٹے ہے۔ سچ بتائیں، ہمیں ابھی جان لینا بہتر ہے۔",

  "application.turnaround.UNDER_24H": "24 گھنٹے سے کم",
  "application.turnaround.ONE_TO_TWO_DAYS": "1 سے 2 دن",
  "application.turnaround.TWO_TO_THREE_DAYS": "2 سے 3 دن",
  "application.turnaround.MORE_THAN_THREE_DAYS": "3 دن سے زیادہ",

  "application.discord.label": "Discord ہینڈل",
  "application.discord.help":
    "Ripple کے ایڈیٹرز Discord سے کام کرتے ہیں۔ منظوری کے بعد آپ کو ویسے بھی اپنا Discord اکاؤنٹ جوڑنا ہوگا، تو سرور میں ہم آپ کو ایسے ہی ڈھونڈیں گے۔",
  "application.discord.placeholder": "yourhandle",

  "application.niches.label": "آپ کے سب سے مضبوط نیچ یا اسٹائل",
  "application.niches.help":
    "فٹنس، فنانس، ٹاکنگ ہیڈ، گیم پلے، فیس لیس: جس میں بھی آپ سب سے تیز ہیں۔",
  "application.niches.placeholder": "مثلاً فٹنس، ٹاکنگ ہیڈ، میم ایڈٹس",

  "application.timezone.label": "ٹائم زون",

  "application.notes.label": "اور کچھ جو ہمیں معلوم ہونا چاہیے",
  "application.notes.placeholder": "اختیاری۔ مختصر رکھیں۔",

  "application.submit.create": "میری درخواست بھیجیں",
  "application.submit.update": "میری درخواست اپ ڈیٹ کریں",
  "application.footnote":
    "ہر درخواست ایک شخص خود پڑھتا ہے۔ یہاں کی کوئی بات عوامی نہیں ہوتی۔",

  "application.error.portfolioRequired": "اپنے کام کا کم از کم ایک لنک شامل کریں۔",
  "application.error.portfolioScheme":
    "لنکس http:// یا https:// سے شروع ہونے چاہئیں",
  "application.error.countryRequired": "بتائیں آپ کہاں رہتے ہیں۔",
  "application.error.pickOne": "ایک منتخب کریں۔",
  "application.error.softwareRequired": "کم از کم ایک منتخب کریں۔",
  "application.error.softwareOther": "بتائیں کون سا سافٹ ویئر۔",
  "application.error.discordRequired": "ہمیں آپ کا Discord ہینڈل چاہیے۔",

  // ─── THE APPLICATION CARD (BecomeEditorCard.tsx) ────────────────────────
  "become.heading.none": "Ripple کے لیے ایڈیٹنگ کریں",
  "become.heading.pending": "درخواست موصول ہو گئی",
  "become.heading.approved": "آپ Ripple کے ایڈیٹر ہیں",
  "become.heading.revoked": "ایڈیٹر رسائی بند ہے",
  "become.heading.rejected": "ہم آگے نہیں بڑھ رہے",
  "become.none.intro":
    "Ripple کے ایڈیٹرز پورے پلیٹ فارم کے کری ایٹرز سے ایڈیٹنگ جابز لیتے ہیں۔ یہ سوالات پُر کریں، ایک شخص انہیں خود پڑھے گا، عام طور پر ایک دن کے اندر۔ کسی خاص برانڈ یا کمیونٹی میں آپ بعد میں شامل ہو سکتے ہیں، عام پول کے ساتھ ساتھ۔",
  "become.pending.body":
    "آپ کی درخواست ہمارے پاس ہے۔ ہر ایڈیٹر کی منظوری ہاتھ سے ہوتی ہے، اس لیے تھوڑا وقت لگتا ہے۔ منظوری ملتے ہی آپ کو ایڈیٹر ورک اسپیس تک رسائی مل جائے گی۔ اسی وقت Ripple Discord میں آپ کا Editor رول بھی شامل ہو جائے گا۔ تب تک Discord میں آپ کریئیٹر کے طور پر نظر آئیں گے۔",
  "become.pending.sentLabel": "آپ نے کیا بھیجا",
  "become.pending.edit": "میرے جوابات بدلیں",
  "become.approved.body": "آپ منظور ہو چکے ہیں اور عام Ripple پول میں ہیں۔ مختصر بریف مکمل کریں اور آپ کی جابز کی قطار کھل جائے گی۔",
  "become.approved.cta": "اپنا سیٹ اپ کھولیں",
  "become.revoked.body":
    "اس اکاؤنٹ پر ایڈیٹر رسائی بند ہے۔ اگر آپ کو لگتا ہے کہ یہ غلطی ہے، تو Ripple کی کسی بھی ای میل کا جواب دیں، ہم دیکھ لیں گے۔",
  "become.rejected.body": "درخواست دینے کا شکریہ۔ ہم اسے فی الحال آگے نہیں لے جا رہے۔",
  "become.backToDashboard": "اپنے ڈیش بورڈ پر واپس",
  "become.error.alreadyApproved": "آپ پہلے سے منظور شدہ Ripple ایڈیٹر ہیں، اس لیے یہ درخواست بدلی نہیں جا سکتی۔",
  "become.error.alreadyReviewed": "اس درخواست کا جائزہ لیا جا چکا ہے، اس لیے اسے بدلا نہیں جا سکتا۔ کسی بھی Ripple ای میل کا جواب دیں، ہم دیکھ لیں گے۔",
  "become.error.generic": "کچھ غلط ہو گیا۔ دوبارہ کوشش کریں۔",
  "become.loading": "لوڈ ہو رہا ہے",

  // ─── THE ANSWERS, READ BACK (EditorApplicationSummary.tsx) ──────────────
  "summary.empty":
    "کوئی درخواست فائل پر نہیں۔ اس ایڈیٹر کو ایڈمن نے براہ راست شامل کیا تھا۔",
  "summary.row.portfolio": "پورٹ فولیو",
  "summary.row.experience": "تجربہ",
  "summary.row.software": "سافٹ ویئر",
  "summary.row.capacity": "گنجائش",
  "summary.row.turnaround": "ٹرن اراؤنڈ",
  "summary.row.discord": "Discord",
  "summary.row.niches": "نیچ",
  "summary.row.timezone": "ٹائم زون",
  "summary.row.notes": "نوٹس",
  "summary.portfolio.none": "کوئی قابلِ استعمال لنک نہیں۔",
  // Two keys, one per plural form, chosen by the call site.
  "summary.portfolio.droppedOne":
    "{count} لنک http(s) نہیں تھا اور دکھایا نہیں جا رہا۔",
  "summary.portfolio.droppedMany":
    "{count} لنکس http(s) نہیں تھے اور دکھائے نہیں جا رہے۔",
  "summary.software.other": "دیگر",
  "summary.capacity.one": "{count} ویڈیو / ہفتہ",
  "summary.capacity.many": "{count} ویڈیوز / ہفتہ",

  // ─── DRIVE FOLDERS (DriveFoldersCard.tsx) ───────────────────────────────
  "drive.title": "Drive فولڈرز",
  "drive.intro":
    "بدلیں کہ اس کری ایٹر کے لیے آٹو پوسٹر کن Google Drive فولڈرز کو دیکھتا ہے۔ READY فولڈر وہ ہے جہاں سے ویڈیوز امپورٹ ہوتی ہیں؛ RAW فولڈر کبھی امپورٹ نہیں ہوتا۔",
  "drive.empty": "اس کری ایٹر کے پاس ابھی Drive سے جڑے UGC ڈیلز نہیں ہیں۔",
  "drive.loading": "Drive فولڈرز لوڈ ہو رہے ہیں",
  "drive.status.active": "آٹو امپورٹ چالو",
  "drive.status.paused": "آٹو امپورٹ روکا ہوا",
  "drive.status.notConnected": "Drive منسلک نہیں، محفوظ کرنا غیر تصدیق شدہ",
  "drive.field.mainId": "مین فولڈر ID",
  "drive.field.mainName": "مین فولڈر کا نام",
  "drive.field.readyId": "READY فولڈر ID (امپورٹ کا ذریعہ)",
  "drive.field.readyName": "READY فولڈر کا نام",
  "drive.field.rawId": "RAW فولڈر ID (کبھی امپورٹ نہیں ہوتا)",
  "drive.field.rawName": "RAW فولڈر کا نام",
  "drive.save": "فولڈرز محفوظ کریں",
  "drive.saved": "Drive فولڈرز اپ ڈیٹ ہو گئے",
  "drive.error.save": "Drive فولڈرز محفوظ نہیں ہو سکے",

  // ─── JOIN A TEAM (EditorOrgsView.tsx) ───────────────────────────────────
  "orgs.title": "ٹیم میں شامل ہوں",
  "orgs.description":
    "اپنے برانڈ یا کمیونٹی کا دیا ہوا ٹیم کوڈ درج کریں تاکہ آپ ان کے ورک اسپیس میں شامل ہو سکیں۔",
  "orgs.joined":
    "آپ {name} میں شامل ہو گئے ہیں۔ آپ کا ایکٹو ورک اسپیس آپ کا اصل ادارہ ہی رہے گا، جب تک کوئی ایڈمن اسے نہ بدلے۔",
  "orgs.code.title": "ٹیم کوڈ ہے؟",
  "orgs.code.subtitle":
    "اپنے برانڈ یا کمیونٹی کا دیا ہوا کوڈ درج کریں اور سیدھا ان کی ٹیم میں شامل ہو جائیں۔",
  "orgs.code.label": "ٹیم کوڈ",
  "orgs.code.submit": "شامل ہوں",
  "orgs.error.invalidCode":
    "یہ کوڈ درست نہیں۔ اپنی ٹیم سے اس کی دوبارہ تصدیق کریں۔",
  "orgs.error.codeExpired":
    "اس کوڈ کی میعاد ختم ہو گئی۔ اپنی ٹیم سے نیا کوڈ لیں۔",
  "orgs.error.codeRevoked":
    "یہ کوڈ اب چالو نہیں۔ اپنی ٹیم سے نیا کوڈ لیں۔",
  "orgs.error.codeExhausted": "یہ کوڈ اپنی استعمال کی حد پوری کر چکا ہے۔",
  "orgs.error.alreadyMember": "آپ پہلے ہی اس ٹیم کے رکن ہیں۔",
  "orgs.error.crossOrgConflict":
    "آپ کے پاس پہلے سے کسی اور Ripple ٹیم کی سیٹ ہے اور آپ صرف ایک ایڈیٹر ورک اسپیس رکھ سکتے ہیں۔ پہلے کسی ایڈمن سے اپنی سیٹیں ٹھیک کروائیں۔",
  "orgs.error.joinFailed": "اس کوڈ سے شامل نہیں ہوا جا سکا۔ دوبارہ کوشش کریں۔",
  "orgs.error.network": "نیٹ ورک کی خرابی۔ دوبارہ کوشش کریں۔",

  // ─── ONBOARDING (EditorOnboardingView.tsx + /editor/onboarding) ─────────
  "onboarding.loading": "آپ کی سیٹ اپ چیک لسٹ لوڈ ہو رہی ہے",
  "onboarding.error.body":
    "آپ کی سیٹ اپ چیک لسٹ لوڈ نہیں ہو سکی۔ دوبارہ کوشش کے لیے ریفریش کریں۔",
  "onboarding.error.retry": "دوبارہ کوشش کریں",
  "onboarding.checklist.title": "آپ کی چیک لسٹ",
  "onboarding.checklist.complete":
    "سب تیار ہے: اب آپ مارکیٹ پلیس سے جابز کلیم کر سکتے ہیں۔",
  "onboarding.checklist.incomplete":
    "مارکیٹ پلیس سے جاب کلیم کرنے سے پہلے نیچے دی گئی ساری چیزیں مکمل کریں۔",
  "onboarding.discord.title": "Ripple کے Discord میں شامل ہوں",
  "onboarding.discord.done":
    "آپ Ripple کے Discord میں ہیں۔ آپ کا ایڈیٹر رول اور نجی چینل بن چکا ہے۔",
  "onboarding.page.title": "Ripple ایڈیٹر کے طور پر سیٹ اپ کریں",
  "onboarding.page.intro":
    "نیچے دیے گئے چار کارڈ پڑھیں، پھر چیک لسٹ مکمل کریں۔ چیک لسٹ مکمل ہوتے ہی آپ جابز کلیم کر سکتے ہیں۔",
  "onboarding.page.stepsLabel": "Ripple پر ایڈیٹنگ کیسے چلتی ہے",
  "onboarding.page.loading": "لوڈ ہو رہا ہے",
  "onboarding.page.acknowledged": "آپ یہ پڑھ چکے ہیں۔",
  "onboarding.page.acknowledge": "میں یہ پڑھ چکا ہوں",
  "onboarding.page.error": "کچھ غلط ہو گیا۔ دوبارہ کوشش کریں۔",

  // ─── PUT THE PAGE AWAY / BRING IT BACK ──────────────────────────────────
  // "onboarding.title" is ALSO the nav row label and the Settings card
  // heading, so it stays one word. This catalogue renders "onboarding" as
  // "سیٹ اپ" throughout, not as a loanword.
  "onboarding.title": "سیٹ اپ",
  "onboarding.putAway.body":
    "ہر مرحلہ مکمل ہو گیا۔ جب آپ کا کام ہو جائے تو یہ صفحہ ہٹا دیں۔ اسے ترتیبات سے دوبارہ لا سکتے ہیں۔",
  "onboarding.putAway.action": "سیٹ اپ صفحہ ہٹائیں",
  "onboarding.bringBack.body":
    "آپ نے سیٹ اپ صفحہ ہٹا دیا تھا۔ اپنی تیاری دیکھنے کے لیے اسے واپس لائیں۔",
  "onboarding.bringBack.action": "واپس لائیں",

  // ─── ONE CREATOR'S PLANNER (app/editor/[creatorId]/page.tsx) ────────────
  "creator.error.notAssigned": "یہ اسٹوڈنٹ آپ کو نہیں دیا گیا۔",
  "creator.loading": "یہ اسٹوڈنٹ لوڈ ہو رہا ہے",
  "creator.tile.inEditing": "ایڈیٹنگ میں",
  "creator.tile.videosEdited": "ایڈٹ کی گئی ویڈیوز (30 دن)",
  "creator.tile.avgEditTime": "اوسط ایڈٹ وقت",
  "creator.tile.inEditingNow": "ابھی ایڈیٹنگ میں",

  // ─── SETTINGS (EditorSettingsView.tsx) ──────────────────────────────────
  "settings.title": "ترتیبات",
  "settings.description":
    "آپ کی زبان، آپ کا Discord کنکشن اور آپ کی نوٹیفکیشن پسند۔",

  // ─── THE EDITOR COURSE (app/editor/course/page.tsx) ─────────────────────
  "course.loading": "کورس لوڈ ہو رہا ہے",
  // ─── THE DASHBOARD (EditorDashboardView.tsx) ────────────────────────────
  "dashboard.subtitle":
    "آپ کا ایڈیٹنگ ورک اسپیس: کام کی رفتار اور قطار ایک نظر میں۔",
  // The name sits last so no token touches the sentence-final punctuation.
  "dashboard.greeting.morning": "صبح بخیر، {name}",
  "dashboard.greeting.afternoon": "دوپہر بخیر، {name}",
  "dashboard.greeting.evening": "شام بخیر، {name}",
  "dashboard.period.label": "دورانیہ",
  "dashboard.period.7d": "7 دن",
  "dashboard.period.30d": "30 دن",
  "dashboard.period.90d": "90 دن",
  "dashboard.empty.noDataForPeriod": "اس دورانیے کا کوئی ڈیٹا نہیں",
  "dashboard.error.dashboard": "ڈیش بورڈ ناکام ({status})",
  "dashboard.error.performance": "پرفارمنس لوڈ نہیں ہو سکی ({status})",
  "dashboard.error.students": "اسٹوڈنٹس لوڈ نہیں ہو سکے ({status})",

  // ── The section headers ─────────────────────────────────────────────────
  "dashboard.section.record.eyebrow": "ریکارڈ",
  "dashboard.section.record.title": "آپ نے کیا مکمل کیا",
  "dashboard.section.throughput.eyebrow": "کام کی رفتار",
  "dashboard.section.throughput.title": "ایڈٹس اور قطار",
  "dashboard.section.quality.eyebrow": "معیار",
  "dashboard.section.quality.title": "وقت کہاں جاتا ہے",
  "dashboard.section.clients.eyebrow": "کلائنٹس",
  "dashboard.section.clients.title": "تفویض کردہ کلائنٹس ({count})",

  // ── The tiles ───────────────────────────────────────────────────────────
  "dashboard.tile.videosEdited": "ایڈٹ کی گئی ویڈیوز",
  "dashboard.tile.inEditing": "ایڈیٹنگ میں",
  "dashboard.tile.avgEditTime": "اوسط ایڈٹ وقت",
  "dashboard.tile.earned": "کمایا ({period})",

  // ── The charts, and what each says when it is empty ─────────────────────
  "dashboard.trend.title": "مکمل ہوئے ایڈٹس ({period})",
  "dashboard.trend.emptyHint": "جس دن آپ ایڈٹ مکمل کرتے ہیں، اس لکیر پر ایک نقطہ بڑھ جاتا ہے۔",
  "dashboard.queue.title": "قطار کی جھلک",
  "dashboard.queue.centerLabel": "قطار کا کل",
  "dashboard.queue.total": "کل {count}",
  "dashboard.queue.notStarted": "ایڈیٹنگ شروع نہیں ہوئی",
  "dashboard.queue.emptyDefault": "قطار خالی ہے",
  "dashboard.queue.emptyHint":
    "جو ویڈیوز آپ کے منتظر ہیں، ایڈیٹنگ میں ہیں، یا تبدیلی کے لیے واپس آئی ہیں، وہ آتے ہی یہاں نظر آتی ہیں۔",
  "dashboard.editTime.title": "ایڈٹ وقت کا پھیلاؤ، وقفے نکال کر ({period})",
  "dashboard.editTime.emptyHint":
    "ہر مکمل ایڈٹ اس میں شامل ہوتا ہے، آپ کے لیے گئے وقفے نکال کر۔",
  "dashboard.revisions.title": "فی ایڈٹ ریویژنز ({period})",
  "dashboard.revisions.emptyHint":
    "یہ تب بھرتا ہے جب کری ایٹرز تبدیلی کے لیے ایڈٹس واپس بھیجنا شروع کریں۔",
  "dashboard.distribution.thin": "پھیلاؤ دکھانے کے لیے ابھی کافی ڈیٹا نہیں۔",
  "dashboard.distribution.thinNeeded": "{min} {noun} چاہئیں، ابھی {count} ہیں",
  "dashboard.distribution.sampleCount": "{count} {noun}",
  "dashboard.distribution.sampleNoun": "مکمل ایڈٹس",
  "dashboard.distribution.tooltipUnit": "ایڈٹس",
  "dashboard.activity.title": "حالیہ سرگرمی",
  "dashboard.activity.empty": "کوئی حالیہ سرگرمی نہیں",
  "dashboard.activity.emptyHint":
    "آپ جو ایڈٹ شروع اور مکمل کرتے ہیں وہ یہاں درج ہوتے ہیں، نئے پہلے۔",
  "dashboard.byClient.title": "کلائنٹ کے حساب سے ({period})",
  "dashboard.byClient.empty": "ابھی کسی کلائنٹ کی سرگرمی نہیں",
  "dashboard.byClient.emptyHint":
    "اس دورانیے میں آپ جس کری ایٹر کے لیے ایڈٹ مکمل کرتے ہیں، وہ اپنی گنتی کے ساتھ یہاں آ جاتا ہے۔",
  "dashboard.clients.empty": "ابھی کوئی کلائنٹ تفویض نہیں",
  "dashboard.clients.emptyHint":
    "آپ کا برانڈ یا کمیونٹی جیسے ہی آپ کو کوئی کلائنٹ دیتی ہے، وہ یہاں نظر آنے لگتے ہیں۔",
  "dashboard.person.total": "کل",
  "dashboard.person.inEditing": "ایڈیٹنگ میں",
  "dashboard.person.emptyDefault": "ابھی کوئی ڈیٹا نہیں",

  // ── The hand-back card, which deliberately ignores the period selector ──
  "dashboard.handback.label": "واپس کیے گئے (پچھلے {days} دن)",
  "dashboard.handback.count": "{decided} جابز میں سے {releases}",
  "dashboard.handback.rate":
    "{pct}% ان جابز کا جو آپ نے پچھلے {days} دنوں میں مکمل یا واپس کیے۔",
  "dashboard.handback.none": "ابھی کوئی جاب مکمل یا واپس نہیں ہوا۔",
  "dashboard.handback.note":
    "یہ کارڈ ہمیشہ پچھلے {days} دن دکھاتا ہے۔ یہ اوپر والے دورانیے کے انتخاب پر نہیں چلتا۔",

  // ─── THE NOTIFICATION INBOX ─────────────────────────────────────────────
  "inbox.title": "نوٹیفکیشنز",
  "inbox.bell": "نوٹیفکیشنز",
  "inbox.loading": "نوٹیفکیشنز لوڈ ہو رہے ہیں",
  "inbox.empty": "ابھی کوئی نوٹیفکیشن نہیں",
  "inbox.markAllRead": "سب کو پڑھا ہوا نشان زد کریں",
  "inbox.osTitle.one": "نیا نوٹیفکیشن",
  "inbox.osTitle.many": "{count} نئے نوٹیفکیشنز",
  "overlay.close": "بند کریں",

  // ─── SETTINGS: LANGUAGE AND NOTIFICATIONS ───────────────────────────────
  "settings.language.title": "زبان",
  "settings.language.rowLabel": "آپ کے ایڈیٹر ورک اسپیس کی زبان",
  "settings.language.help":
    "اس سے صرف آپ کے ایڈیٹر صفحات کے الفاظ بدلتے ہیں۔ ویڈیو بریف، نام اور لنکس ویسے ہی رہتے ہیں جیسے لکھے گئے تھے۔",
  "settings.language.notReady": "{language} (ابھی ترجمہ نہیں ہوا)",
  "settings.language.error.save": "یہ محفوظ نہیں ہو سکا۔ دوبارہ کوشش کریں۔",
  "settings.notifications.title": "نوٹیفکیشنز",
  "settings.notifications.email.label": "نیا جاب پوسٹ ہونے پر مجھے ای میل کریں",
  "settings.notifications.email.help":
    "ہر جاب پر ایک ای میل، ہر اس ایڈیٹر کو جو اسے کلیم کر سکتا ہے۔ ای میل بند کرنے کے لیے یہ آف کر دیں؛ باقی سب ویسا ہی رہے گا۔",
  "settings.notifications.error.load":
    "آپ کی نوٹیفکیشن پسند لوڈ نہیں ہو سکی۔ دوبارہ کوشش کے لیے صفحہ ریفریش کریں۔",

  // ═══ ADDED 2026-08-28 — the second translation pass. Owner: *"not everything
  // is fully translated"*. Everything below was rendered in English on an
  // editor screen before this pass; the sweep that found it is a locale-vs-
  // English DIFF of the live pages, not a source scan.
  // ⛔ NO BIDI CONTROL CHARACTERS. Isolation happens at substitution time in
  // lib/i18n/catalogue.ts; ur-catalogue.test.ts pins their absence here.

  "shell.account.menu": "صارف مینو",
  "shell.account.settings": "ترتیبات",
  "shell.account.darkMode": "تاریک موڈ",
  "shell.account.lightMode": "روشن موڈ",
  "shell.account.signOut": "سائن آؤٹ کریں",
  "shell.account.creator": "کری ایٹر",
  "shell.account.disableCreator": "کری ایٹر اکاؤنٹ بند کریں",
  "course.empty": "ابھی کوئی کورس مواد نہیں ہے۔",
  "dashboard.person.avg": "اوسط",
  "onboarding.step.howWorkArrives.title": "کام آپ تک کیسے پہنچتا ہے",
  "onboarding.step.howWorkArrives.body":
    "کام آپ تک دو طریقوں سے پہنچتا ہے۔ کوئی مرکزی ایڈیٹر آپ کو ایک کری ایٹر سونپ سکتا ہے: جیسے ہی وہ کری ایٹر اپنی کلپس دیتا ہے، اس کی پوسٹس آپ کی قطار میں آ جاتی ہیں اور آپ کو کچھ نہیں کرنا پڑتا۔ یا آپ سائیڈبار میں بازار کھول کر خود کوئی کھلا جاب لے سکتے ہیں۔ جاب لینا اس وقت کھلتا ہے جب آپ یہ صفحہ اور نیچے دیے سیٹ اپ مراحل مکمل کر لیں۔",
  "onboarding.step.theRoundTrip.title": "پورا چکر",
  "onboarding.step.theRoundTrip.body":
    "کوئی پوسٹ کھولیں، Start دبائیں، اور وہ In progress میں چلی جاتی ہے۔ جب آپ کا کٹ اپ لوڈ ہو جائے تو Finish دبائیں۔ اس سے پوسٹ فیڈبیک کے لیے کری ایٹر کے پاس واپس چلی جاتی ہے۔ جب تک آپ Finish نہیں دباتے، پوسٹ روکی رہتی ہے اور کچھ بھی شائع نہیں ہوتا۔",
  "onboarding.step.revisions.title": "نظرثانیاں آپ کے پاس واپس آتی ہیں",
  "onboarding.step.revisions.body":
    "کری ایٹر نظرثانی مانگ سکتا ہے۔ پوسٹ اسی جگہ پر آپ کی قطار میں واپس آ جاتی ہے، ان کے نوٹس کے ساتھ۔ ٹائم لائن دوبارہ کھولنے سے پہلے نوٹس پڑھ لیں۔",
  "onboarding.step.theBar.title": "معیار",
  "onboarding.step.theBar.body":
    "کری ایٹر کے موجودہ انداز سے مطابقت رکھیں، ہک پہلے دو سیکنڈ میں رکھیں، اور اسی مدت میں پہنچائیں جو آپ نے اپنی درخواست میں بتائی تھی۔ اگر کوئی چیز رکاوٹ بنے تو خاموش رہنے کے بجائے پوسٹ پر بتا دیں۔",
  "planner.empty.title": "ابھی دکھانے کو کچھ نہیں",
  "planner.empty.editor":
    "جب کوئی کری ایٹر ایڈیٹنگ کے لیے ویڈیو دے گا، وہ یہاں نظر آئے گی۔",
  "planner.empty.staff":
    "آپ کے کری ایٹرز جن پوسٹس پر کام کر رہے ہیں وہ یہاں نظر آئیں گی۔",
  "planner.count.one": "{count} پوسٹ",
  "planner.count.many": "{count} پوسٹس",
  "planner.total": "{count} پوسٹس",
  "planner.reference.none": "کوئی حوالہ نہیں",
  "planner.openVideo": "ویڈیو کھولیں",
  "planner.startEditing": "ایڈیٹنگ شروع کریں",
  "planner.starting": "شروع ہو رہا ہے…",
  "planner.deliver": "مکمل ویڈیو بھیجیں",
  "planner.sending": "بھیجا جا رہا ہے…",
  "planner.showLess": "کم دکھائیں",
  "planner.showAll": "سب دکھائیں ({count})",
  "planner.openRow": "پوسٹ کی تفصیل کھولیں: {caption}",
  "planner.brand.uncategorized": "بغیر زمرہ",
  "planner.untitled": "(بلا عنوان)",
  "planner.phase.NOT_STARTED": "شروع نہیں ہوئی",
  "planner.phase.FILMING": "شوٹنگ",
  "planner.phase.EDITING": "ایڈیٹنگ",
  "planner.phase.FEEDBACK": "فیڈبیک",
  "planner.phase.ERROR": "اشاعت میں خرابی",
  "planner.phase.POSTED": "پوسٹ ہو گئی",
  "planner.error.notYours":
    "یہ سیشن کسی اور ایڈیٹر کے پاس ہے، اس لیے اسے بھیجنا اب آپ کے اختیار میں نہیں۔",
  "planner.error.save": "یہ محفوظ نہیں ہو سکا ({status})۔ دوبارہ کوشش کریں۔",
  "planner.error.network": "نیٹ ورک کی خرابی۔ دوبارہ کوشش کریں۔",
  "planner.error.load": "لوڈ نہیں ہو سکا",
  "planner.state.notStarted": "ایڈیٹنگ شروع نہیں ہوئی",
  "planner.state.inProgress": "ایڈیٹنگ",
  "planner.state.done": "مکمل",
  "planner.revisions.none": "کوئی نظرثانی نہیں",
  "planner.revisions.one": "1 نظرثانی",
  "planner.revisions.many": "2+ نظرثانیاں",
  "discord.description":
    "اپنا Discord اکاؤنٹ جوڑیں تاکہ /remind اور /note استعمال کرتے وقت Ripple بوٹ جان سکے کہ آپ کون ہیں۔ جوڑنے سے آپ کے نجی چینلز نہیں کھلتے۔ وہ اس وقت بنتے ہیں جب آپ {joinLink}۔",
  "discord.joinLink": "Ripple سرور میں شامل ہوتے ہیں",
  "discord.checking": "آپ کا Discord کنکشن جانچا جا رہا ہے...",
  "discord.loadFailed": "ہم ابھی آپ کا Discord کنکشن نہیں پڑھ سکے۔",
  "discord.retry": "دوبارہ کوشش کریں",
  "discord.connectedAs": "{name} کے طور پر جڑے ہیں",
  "discord.connectedGeneric": "Discord اکاؤنٹ جڑا ہوا ہے",
  "discord.connectedOn": "{date} کو جڑے",
  "discord.connectedShort": "جڑا ہوا",
  "discord.disconnect": "الگ کریں",
  "discord.disconnect.title": "یہ Discord اکاؤنٹ الگ کریں؟",
  "discord.disconnect.body1":
    "Discord میں Ripple بوٹ یہ جاننا بند کر دے گا کہ آپ کون ہیں، اس لیے جب تک آپ دوبارہ کوئی اکاؤنٹ نہ جوڑیں، /remind اور /note آپ کے لیے کام نہیں کریں گے۔ Discord میں آپ کا روزانہ ڈائجسٹ اور الرٹ پیغامات اس سے متاثر نہیں ہوتے، کیونکہ وہ پورے چینل پر جاتے ہیں۔",
  "discord.disconnect.body2":
    "الگ کرنے سے یہ Discord اکاؤنٹ خالی بھی ہو جاتا ہے، اس لیے آپ یا کوئی اور اسے کسی Ripple اکاؤنٹ سے دوبارہ جوڑ سکتا ہے۔",
  "discord.disconnect.confirm": "ہاں، الگ کریں",
  "discord.disconnect.working": "الگ کیا جا رہا ہے...",
  "discord.disconnect.cancel": "منسوخ کریں",
  "discord.notConfigured.title": "Discord جوڑنا ابھی چالو نہیں ہے",
  "discord.notConfigured.body":
    "اس سائٹ پر اپنی Discord ایپ ترتیب نہیں دی گئی، اس لیے ابھی جوڑنے کو کچھ نہیں۔ غلطی آپ کی نہیں ہے۔",
  "discord.notConnected":
    "جڑا ہوا نہیں۔ ہم صرف آپ کی Discord اکاؤنٹ id رکھتے ہیں۔ ہم آپ کے نام سے پوسٹ نہیں کرتے، اور کوئی Discord ٹوکن محفوظ نہیں کرتے۔ نجی چینلز اس وقت بنتے ہیں جب آپ {joinLink}۔",
  "discord.connect": "Discord جوڑیں",
  "discord.consentNotice":
    "Discord پوچھے گا کہ کیا ہم آپ کی طرف سے سرورز میں شامل ہو سکتے ہیں۔ اسی اجازت سے ہم آپ کو Ripple سرور میں شامل کرتے ہیں، اور ہم اسے کسی اور کام کے لیے استعمال نہیں کرتے۔",
  "discord.setupWait":
    "آپ فوراً سرور میں آ جاتے ہیں۔ آپ کا کردار اور آپ کے نجی چینلز ایک جانچ سے بنتے ہیں جو ہر 10 منٹ بعد چلتی ہے، اس لیے چند منٹ انتظار کریں۔",
  "discord.joinFaster":
    "جلدی ہے؟ اوپر دیے گئے لنک سے شامل ہونے پر آپ کو آپ کا کردار فوراً مل جاتا ہے۔",
  "discord.server.member.title":
    "آپ Ripple سرور میں ہیں",
  "discord.server.member.body":
    "آپ کا اکاؤنٹ جڑا ہوا ہے اور آپ سرور میں ہیں، اس لیے دونوں حصے مکمل ہیں اور یہاں کوئی چیز ادائیگی روک نہیں رہی۔",
  "discord.server.setup.title":
    "آپ سرور میں ہیں، ہم ابھی آپ کو تیار کر رہے ہیں",
  "discord.server.setup.body":
    "آپ کا اکاؤنٹ جڑا ہوا ہے اور آپ Ripple سرور میں ہیں، اس لیے یہاں کوئی چیز ادائیگی روک نہیں رہی۔ آپ کا کردار اور آپ کے نجی چینلز ایک جانچ سے بنتے ہیں جو ہر 10 منٹ بعد چلتی ہے۔ چند منٹ انتظار کریں؛ آپ کو کچھ نہیں کرنا۔",
  "discord.server.missing.title":
    "آپ اب تک Ripple سرور میں شامل نہیں ہوئے",
  "discord.server.missing.body":
    "آپ کا اکاؤنٹ جڑا ہوا ہے، لیکن آپ Ripple سرور میں نہیں ہیں، اور جب تک آپ وہاں نہیں ہوتے ادائیگیاں بند رہتی ہیں۔ شامل ہونے میں ایک کلک لگتا ہے۔",
  "discord.server.unknown.title":
    "ہم Ripple سرور کی جانچ نہیں کر سکے",
  "discord.server.unknown.body":
    "آپ کا اکاؤنٹ جڑا ہوا ہے۔ ہم Discord سے یہ نہیں پوچھ سکے کہ آپ Ripple سرور میں ہیں یا نہیں۔ یہ ہماری کمی ہے، آپ کی نہیں۔ تھوڑی دیر بعد دوبارہ کوشش کریں، یا ابھی خود شامل ہو جائیں۔",
  "resources.title": "وسائل",
  "resources.description":
    "آپ کی ٹیم نے جو مواد شیئر کیا ہے۔ یہاں کچھ بھی کھولیں یا ڈاؤن لوڈ کریں۔",
  "resources.allResources": "تمام وسائل",
  "resources.empty.title": "ابھی یہاں کچھ نہیں",
  "resources.empty.body":
    "آپ کی ٹیم یہاں مواد شامل کرے گی۔ اس کے بعد آپ اسے اسی صفحے سے کھول اور ڈاؤن لوڈ کر سکیں گے۔",
  "resources.error.notFound":
    "وہ فولڈر اب یہاں نہیں ہے۔ تمام وسائل پر واپس جائیں۔",

  // ─── Resources: loading, the download action and every refusal class. ───

  "resources.loading": "لوڈ ہو رہا ہے…",
  "resources.download": "ڈاؤن لوڈ",
  "resources.downloadTitle": "{title} ڈاؤن لوڈ کریں",
  "resources.retry": "دوبارہ کوشش کریں",
  "resources.hidden.title": "وسائل بند ہیں",
  "resources.hidden.body":
    "آپ کی تنظیم نے آپ کے کردار کے لیے وسائل بند کر دیے ہیں۔ کسی مالک یا مینیجر سے دوبارہ چالو کرنے کو کہیں۔",
  "resources.error.unauthenticated":
    "آپ کا سیشن ختم ہو گیا ہے۔ وسائل دیکھنے کے لیے دوبارہ سائن ان کریں۔",
  "resources.error.notEntitled":
    "آپ کو وسائل تک رسائی نہیں ہے۔ اپنی تنظیم کے کسی مالک یا مینیجر سے پوچھیں۔",
  "resources.error.refused": "وسائل کھولے نہیں جا سکے۔ کچھ تبدیل نہیں ہوا۔",
  "resources.error.server": "ہماری طرف کچھ غلط ہو گیا۔ تھوڑی دیر بعد کوشش کریں۔",
  "resources.error.network":
    "سرور تک نہیں پہنچ سکے۔ اپنا کنکشن دیکھیں اور دوبارہ کوشش کریں۔",

  // ─── How long an edit took, and how long ago it finished. ───────────────

  "timing.took": "{duration} لگے",
  "timing.tookWithBreak": "{duration} لگے · {count} وقفہ",
  "timing.tookWithBreaks": "{duration} لگے · {count} وقفے",
  "activity.justNow": "ابھی ابھی",
  "activity.minutesAgo": "{count}m پہلے",
  "activity.hoursAgo": "{count}h پہلے",
  "activity.daysAgo": "{count}d پہلے",
} satisfies Namespace;
