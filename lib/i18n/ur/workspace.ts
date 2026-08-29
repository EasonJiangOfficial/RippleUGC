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
  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "ڈیش بورڈ",
  "shell.nav.jobs": "جابز",
  "shell.nav.marketplace": "مارکیٹ پلیس",
  "shell.nav.joinTeam": "ٹیم میں شامل ہوں",
  "shell.nav.earnings": "کمائی",
  "shell.nav.resources": "وسائل",
  "shell.nav.assignments": "اسائنمنٹس",
  "shell.nav.clients": "آپ کے کلائنٹس",
  "shell.role.editor": "ایڈیٹر",
  "shell.role.headEditor": "ہیڈ ایڈیٹر",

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

  "application.portfolio.label": "پورٹ فولیو یا ریل کے لنکس",
  "application.portfolio.help":
    "فیصلہ اسی سے ہوتا ہے۔ ایک ریل، ایک Drive فولڈر، ایک چینل: جہاں بھی آپ کا مکمل کام دیکھا جا سکے۔ زیادہ سے زیادہ {max} لنکس۔",
  "application.portfolio.linkLabel": "پورٹ فولیو لنک {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "لنک {index} ہٹائیں",
  "application.portfolio.addLink": "ایک اور لنک شامل کریں",

  "application.years.label": "شارٹ فارم ویڈیو ایڈیٹنگ کے کتنے سال",

  "application.software.label": "بنیادی سافٹ ویئر",
  "application.software.otherLabel": "کون سا دوسرا سافٹ ویئر",
  "application.software.otherPlaceholder": "کون سا؟",

  "application.capacity.label": "ایک ہفتے میں کتنی ویڈیوز مکمل کر سکتے ہیں",
  "application.capacity.help":
    "حقیقت پسند رہیں: ہم اسی کے مطابق جابز دیتے ہیں۔ الگ بات یہ ہے کہ Ripple آپ کو ایک وقت میں {max} جابز رکھنے دیتا ہے، تو یہاں بڑے نمبر کا مطلب تیز کام ہے، لمبی قطار نہیں۔",
  "application.capacity.option": "{count} فی ہفتہ",

  "application.turnaround.label": "ایک ویڈیو پر عام طور پر کتنا وقت لگتا ہے",
  "application.turnaround.help":
    "جاب لینے سے لے کر ڈیلیور کرنے تک۔ Ripple کی اپنی ڈیڈلائن {hours} گھنٹے ہے۔ سچ بتائیں، ہمیں ابھی جان لینا بہتر ہے۔",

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
  "become.none.intro":
    "Ripple کے ایڈیٹرز پورے پلیٹ فارم کے کری ایٹرز سے ایڈیٹنگ جابز لیتے ہیں۔ یہ سوالات پُر کریں، ایک شخص انہیں خود پڑھے گا، عام طور پر ایک دن کے اندر۔ کسی خاص برانڈ یا کمیونٹی میں آپ بعد میں شامل ہو سکتے ہیں، عام پول کے ساتھ ساتھ۔",
  "become.pending.body":
    "آپ کی درخواست ہمارے پاس ہے۔ ہر ایڈیٹر کی منظوری ہاتھ سے ہوتی ہے، اس لیے تھوڑا وقت لگتا ہے۔ منظوری ملتے ہی آپ کو ایڈیٹر ورک اسپیس تک رسائی مل جائے گی۔",
  "become.pending.sentLabel": "آپ نے کیا بھیجا",
  "become.pending.edit": "میرے جوابات بدلیں",
  "become.approved.body":
    "آپ منظور ہو چکے ہیں اور عام Ripple پول میں ہیں۔ اپنا پہلا جاب لینے کے لیے مارکیٹ پلیس کھولیں۔",
  "become.approved.cta": "ایڈیٹر مارکیٹ پلیس پر جائیں",
  "become.revoked.body":
    "اس اکاؤنٹ پر ایڈیٹر رسائی بند ہے۔ اگر آپ کو لگتا ہے کہ یہ غلطی ہے، تو Ripple کی کسی بھی ای میل کا جواب دیں، ہم دیکھ لیں گے۔",
  "become.backToDashboard": "اپنے ڈیش بورڈ پر واپس",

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

  // ─── ONE CREATOR'S PLANNER (app/editor/[creatorId]/page.tsx) ────────────
  "creator.error.notAssigned": "یہ اسٹوڈنٹ آپ کو نہیں دیا گیا۔",
  "creator.loading": "یہ اسٹوڈنٹ لوڈ ہو رہا ہے",
  "creator.tile.inEditing": "ایڈیٹنگ میں",
  "creator.tile.videosEdited": "ایڈٹ کی گئی ویڈیوز (30 دن)",
  "creator.tile.avgEditTime": "اوسط ایڈٹ وقت",
  "creator.tile.inEditingNow": "ابھی ایڈیٹنگ میں",

  // ─── SETTINGS (EditorSettingsView.tsx) ──────────────────────────────────
  "settings.title": "سیٹنگز",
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
} satisfies Namespace;
