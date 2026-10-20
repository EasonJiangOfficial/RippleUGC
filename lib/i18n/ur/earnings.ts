/**
 * URDU — the `earnings` namespace. A translation of `lib/i18n/en/earnings.ts`;
 * the English file stays the source of truth for which keys exist.
 *
 * Register: plain workplace Urdu. Money words stay ordinary (کمائی، ادائیگی،
 * بیلنس، کریڈٹس) rather than banking-formal.
 *
 * ⛔ Latin script, untranslated: Ripple, Wise / PayPal, Stripe, Discord, IRS, W-9,
 * W-8BEN, W-8BEN-E, currency codes and file-format names.
 * ⚠️ Every `${amount}` style token is `{amount}` preceded by a LITERAL dollar
 * sign that belongs to the English source. The token itself is spelled exactly
 * as in English and the caller formats the number.
 * ⚠️ NO raw bidi control characters (U+200E, U+200F, U+202A-U+202E). The
 * LOGICAL order below is the correct one; rendering is the RTL layout's job.
 */
import type { Namespace } from "../catalogue";

export const earnings = {
  // ═══ THE BALANCE AND THE ASK (EditorEarningsView) ════════════════════════
  "withdraw.loading": "آپ کی کمائی لوڈ ہو رہی ہے",
  "withdraw.loadFailed": "آپ کی کمائی لوڈ نہیں ہو سکی۔ دوبارہ کوشش کے لیے ریفریش کریں۔",
  "withdraw.available.title": "نکالنے کے لیے دستیاب",
  // Both units, always: an editor earns credits but is paid dollars.
  "withdraw.available.rate": "{credits} کریڈٹس · 1 کریڈٹ = $1.00",
  "withdraw.minimum.shortfall": "کم از کم ${minimum}۔ ${shortfall} اور چاہیے۔",
  "withdraw.minimum.met": "${minimum} کی کم از کم حد سے اوپر۔",
  "withdraw.amount.label": "کتنے (کریڈٹس)",
  "withdraw.amount.hint.floor": "درخواست کے لیے کم از کم ${minimum} چاہیے۔",
  "withdraw.amount.hint.range": "${minimum} سے ${available} تک، زیادہ سے زیادہ دو اعشاریے۔",
  "withdraw.cta": "${amount} کی درخواست کریں",
  "withdraw.requesting": "درخواست جا رہی ہے",
  // ⛔ Never "your money is on its way": a person pays by hand.
  "withdraw.notInstant":
    "درخواست کرنے سے رقم نہیں جاتی۔ کوئی شخص خود آپ کے Wise / PayPal پر ادائیگی کرتا ہے اور اسے مکمل نشان زد کرتا ہے۔",
  "withdraw.banner.requested":
    "${amount} کی درخواست ہو گئی۔ Ripple سے کہہ دیا گیا ہے کہ آپ کو ادائیگی کرے۔ آپ کو {masked} پر ہاتھ سے ادائیگی ہوگی، اس لیے یہ فوری نہیں ہے۔",
  "withdraw.error.requestFailed": "وہ درخواست نہیں بھیجی جا سکی",
  "withdraw.error.network": "نیٹ ورک کا مسئلہ، کوئی درخواست نہیں گئی۔",

  // ═══ THE ONE OPEN REQUEST ════════════════════════════════════════════════
  "withdraw.open.asked": "آپ نے ${amount} مانگے ہیں۔",
  "withdraw.open.requestedOn":
    "{date} کو درخواست ہوئی · {masked} پر جا رہی ہے۔ ادائیگی ہاتھ سے ہوتی ہے، اس لیے فوری نہیں۔",
  "withdraw.open.held":
    "آپ کا بیلنس اب بھی ${available} ہے۔ اس میں سے کچھ نہیں کاٹا گیا۔ اسی میں سے ${held} Ripple کی منظوری اور ادائیگی کا منتظر ہے، اور یہ ادائیگی کے بعد ہی کٹے گا۔ ایک وقت میں صرف ایک درخواست کھلی رہ سکتی ہے: ادائیگی یا منسوخی کے بعد آپ باقی رقم مانگ سکتے ہیں۔",

  // ═══ THE LEDGER (EditorEarningsView) ═════════════════════════════════════
  "history.title": "رقم نکالنے کی تاریخ",
  "history.empty": "ابھی کوئی درخواست نہیں۔",
  // One whole line per outcome: the date and the verb swap places across
  // languages, so a stem plus a glued-on tail does not travel.
  "history.requestedOn": "{date} کو درخواست ہوئی",
  "history.requestedAndPaid": "{date} کو درخواست ہوئی · {settled} کو ہاتھ سے ادائیگی ہوئی",
  "history.requestedAndCancelled": "{date} کو درخواست ہوئی · {cancelled} کو منسوخ ہوئی",
  "history.reason": "وجہ: {reason}",

  // ═══ WHERE THE MONEY GOES (EditorPayoutDestinationCard) ══════════════════
  "payout.title": "آپ کو ادائیگی کہاں ملے گی",
  "payout.change": "تبدیل کریں",
  "payout.method.label": "ادائیگی کا طریقہ",
  "payout.email.label": "آپ کا {method} ای میل",
  "payout.save": "محفوظ کریں",
  "payout.saving": "محفوظ ہو رہا ہے",
  "payout.cancel": "منسوخ کریں",
  // Both facts are load-bearing: why it is masked, and what a typo costs.
  "payout.maskNote":
    "یہ ہمیشہ ادھورا دکھایا جاتا ہے، آپ کو بھی۔ ادائیگیاں ہاتھ سے بھیجی جاتی ہیں، اس لیے ایک غلط حرف کا مطلب ہے آپ کے پیسے کسی اور کو چلے جائیں گے۔",
  "payout.banner.saved": "محفوظ ہو گیا۔ ادائیگیاں {masked} پر بھیجی جائیں گی۔",
  "payout.error.saveFailed": "وہ پتہ محفوظ نہیں ہو سکا",
  "payout.error.network": "نیٹ ورک کا مسئلہ، کچھ محفوظ نہیں ہوا۔",

  // ═══ THE TAX CERTIFICATE (EditorTaxFormCard) ═════════════════════════════
  "tax.title": "آپ کا ٹیکس فارم",
  "tax.loadFailed": "آپ کے ٹیکس فارم کی حالت لوڈ نہیں ہو سکی۔ دوبارہ کوشش کے لیے ریفریش کریں۔",
  "tax.status.onFile": "{label} فائل پر موجود ہے",
  "tax.status.onFileSince": "{label} {date} سے فائل پر موجود ہے",
  "tax.status.none":
    "ابھی کوئی فارم فائل پر نہیں۔ آپ کماتے رہ سکتے ہیں، لیکن جب تک فارم نہیں آتا رقم نکالنا بند رہے گا۔",
  "tax.status.mismatch":
    "یہ فارم جمع کرانے کے بعد آپ نے US پرسن والے سوال کا جواب بدل دیا ہے۔ براہ کرم اپنے نئے جواب کے مطابق فارم اپ لوڈ کریں۔ پرانا فارم پہلے کی ادائیگیوں کے لیے فائل پر رہے گا۔",
  // ⚠️ Why, before what. Every clause answers "am I being asked to pay US tax?"
  "tax.why":
    "پہلی ادائیگی سے پہلے ایک دستخط شدہ فارم فائل پر ہونا ضروری ہے، بعد میں نہیں۔ امریکہ سے باہر یہ فارم W-8BEN ہوتا ہے: یہ تصدیق کرتا ہے کہ آپ US پرسن نہیں ہیں، یہ کبھی IRS کو نہیں بھیجا جاتا، اور Ripple بس اسے اپنے پاس رکھتا ہے۔",
  "tax.needDestination":
    "پہلے اپنا Wise / PayPal ای میل شامل کریں: ٹیکس کا سوال ادائیگی کی جگہ سیٹ کرنے کا ہی حصہ ہے۔",
  "tax.usPerson.question": "کیا آپ US پرسن ہیں؟",
  "tax.usPerson.hint": "(امریکی شہری، امریکی رہائشی، یا امریکی کمپنی)",
  "tax.usPerson.yes": "US پرسن",
  "tax.usPerson.no": "US پرسن نہیں",
  "tax.step1.title": "1 · خالی فارم لیں اور اس پر دستخط کریں",
  "tax.form.blankLink": "فارم {label} (PDF، IRS کی اپنی سائٹ سے)",
  "tax.form.instructions": "ہدایات",
  // ⛔ Ripple hosts no blank form and says so.
  "tax.form.irsNote":
    "یہ IRS کی اپنی ویب سائٹ کھولتے ہیں۔ Ripple نہ ٹیکس فارم رکھتا ہے نہ بھرتا ہے، اور نہ ہی ٹیکس کا مشورہ دے سکتا ہے۔",
  "tax.step2.title": "2 · اپنی دستخط شدہ کاپی اپ لوڈ کریں",
  "tax.form.filing": "میں {label} جمع کرا رہا ہوں",
  "tax.upload.label": "اپنا دستخط شدہ ٹیکس فارم اپ لوڈ کریں",
  // ⚠️ The formats and the privacy rule, beside the control they apply to.
  "tax.upload.note":
    "ایک PDF، یا دستخط شدہ صفحے کی صاف تصویر (JPEG، PNG یا HEIC)۔ Ripple یہ آپ کو واپس نہیں دکھاتا: صرف عملہ اسے کھول سکتا ہے، ہر بار کھولنے کا ریکارڈ رہتا ہے، اور نیا اپ لوڈ پرانے کی جگہ لے لیتا ہے۔",
  "tax.working": "کام جاری ہے",
  "tax.workingEllipsis": "کام جاری ہے…",
  "tax.banner.received":
    "مل گیا۔ آپ کا دستخط شدہ فارم فائل پر ہے۔ کم از کم حد سے اوپر ہوتے ہی آپ رقم نکالنے کی درخواست کر سکتے ہیں۔",
  "tax.error.answerFailed": "وہ جواب محفوظ نہیں ہو سکا",
  "tax.error.uploadStartFailed": "وہ اپ لوڈ شروع نہیں ہو سکا",
  "tax.error.uploadFailed": "اپ لوڈ مکمل نہیں ہوا۔ دوبارہ کوشش کریں۔",
  "tax.error.saveFormFailed": "وہ فارم محفوظ نہیں ہو سکا",
  "tax.error.networkSave": "نیٹ ورک کا مسئلہ، کچھ محفوظ نہیں ہوا۔",
  "tax.error.networkUpload": "نیٹ ورک کا مسئلہ، کچھ اپ لوڈ نہیں ہوا۔",

  // ═══ THE MONTH OF PAY (EditorEarningsCalendar) ═══════════════════════════
  "calendar.loading": "کمائی کا کیلنڈر لوڈ ہو رہا ہے",
  "calendar.loadFailed": "آپ کی کمائی کا کیلنڈر لوڈ نہیں ہو سکا",

  // ═══ BEING STAFFED (EditorManager — ALSO the org leader's team page) ═════
  "staff.title": "ویڈیو ایڈیٹرز",
  "staff.blurb":
    "ایڈیٹر کو دعوت دیں اور وہ اسٹوڈنٹس تفویض کریں جن کی ایڈیٹنگ ویڈیوز پر وہ کام کرے گا۔ ایڈیٹر کو صرف اپنے تفویض کردہ اسٹوڈنٹس کی ویڈیوز ایڈیٹنگ مرحلے میں نظر آتی ہیں، پیسے کبھی نہیں۔",
  "staff.assignments.title": "اسٹوڈنٹ اسائنمنٹس",
  "staff.invite.title": "ایڈیٹر کو دعوت دیں",
  "staff.invite.namePlaceholder": "نام (اختیاری)",
  "staff.invite.cta": "دعوت دیں",
  "staff.preferences.title": "اسٹوڈنٹ کی ایڈیٹر پسند",
  "staff.preferences.blurb":
    "پرانی محفوظ پسند (اگر کوئی ہو)۔ ایڈیٹرز لیڈر تفویض کرتے ہیں، کری ایٹر انہیں منتخب نہیں کرتے۔",
  "staff.preferences.unknownEditor": "ایڈیٹر معلوم نہیں",
  "staff.empty.rosterTab": "ابھی کوئی ایڈیٹر نہیں۔ شروع کرنے کے لیے روسٹر ٹیب سے ایک کو دعوت دیں۔",
  "staff.empty.above": "ابھی کوئی ایڈیٹر نہیں۔ شروع کرنے کے لیے اوپر سے ایک کو دعوت دیں۔",
  // Two keys, one ternary at the call site: the split the catalogue prescribes
  // instead of a plural engine.
  "staff.editor.studentCount.one": "{count} اسٹوڈنٹ",
  "staff.editor.studentCount.many": "{count} اسٹوڈنٹس",
  "staff.editor.noStudents": "کوئی اسٹوڈنٹ تفویض نہیں۔",
  "staff.editor.unassign": "اسٹوڈنٹ ہٹائیں",
  "staff.editor.assignPlaceholder": "اسٹوڈنٹ تفویض کریں…",
  "staff.error.loadFailed": "لوڈ نہیں ہو سکا ({status})",
  "staff.error.generic": "کچھ غلط ہو گیا",
  "staff.error.inviteFailed": "ایڈیٹر کو دعوت نہیں دی جا سکی",
  "staff.error.assignFailed": "تفویض نہیں ہو سکا",
  "staff.error.unassignFailed": "ہٹایا نہیں جا سکا",

  // ═══ /editor/assignments ═════════════════════════════════════════════════
  "assignments.title": "اسٹوڈنٹ اسائنمنٹس",
  "assignments.blurb": "اپنی ٹیم کے ایڈیٹرز کو کری ایٹرز تفویض کریں۔",
  // ═══ THE CALENDAR ITSELF (EditorEarningsCalendar) ════════════════════════
  "calendar.title": "کمائی کا کیلنڈر",
  "calendar.subtitle": "روزانہ جمع ہوئی · {month}",
  "calendar.error.loadFailed": "کیلنڈر لوڈ نہیں ہو سکا",
  "calendar.tabs.ariaLabel": "کمائی کا منظر",
  "calendar.tab.calendar": "کیلنڈر",
  "calendar.tab.overTime": "وقت کے ساتھ",
  "calendar.pager.ariaLabel": "مہینہ",
  "calendar.pager.next": "اگلا مہینہ",
  "calendar.pager.prev": "پچھلا مہینہ",
  // ⚠️ No currency symbol and no converted digits: the caller formats money.
  "calendar.legend":
    "کمائی والے دن پیسے والے رنگ میں ہوتے ہیں۔ آج کے دن پر مرکزی گھیرا ہوتا ہے۔ جس دن کا حساب موجود نہیں، وہاں ڈیش آتا ہے، صفر نہیں۔",

  // ── The day initials. One letter each, exactly as the narrow column needs;
  // جمعرات and جمعہ share ج the way English shares T and S.
  "calendar.weekday.sun": "ا",
  "calendar.weekday.mon": "پ",
  "calendar.weekday.tue": "م",
  "calendar.weekday.wed": "ب",
  "calendar.weekday.thu": "ج",
  "calendar.weekday.fri": "ج",
  "calendar.weekday.sat": "ہ",

  // ── The tiles above the grid ─────────────────────────────────────────────
  "calendar.stat.lostThisMonth": "اس مہینے کھوئے",
  "calendar.stat.lostIn": "{month} میں کھوئے",
  "calendar.day.lostCue": "کھوئے",
  "calendar.day.lossAria": "{amount} کھوئے",
  "calendar.nudge.today": "آج {count} اور پوسٹ کریں ورنہ {amount} کھو دیں گے",
  "calendar.loss.estimate": "ہر ڈیل پر آپ کی فی ویڈیو اوسط کمائی سے اندازہ۔ اگر ابھی کوئی ریکارڈ نہیں تو ڈیل کی شرائط، آپ کی دوسری ڈیلز یا Ripple کی اوسط لی جاتی ہے۔",
  "calendar.stat.avgPerJob": "اوسط / جاب",
  "calendar.stat.avgPerVideo": "اوسط / ویڈیو",
  "calendar.stat.jobsToday": "آج کے جابز",
  "calendar.stat.postsToday": "آج شائع",
  "calendar.stat.viewsToday": "آج کے ویوز",
  "calendar.dayCount.jobs": "{count} جابز",
  "calendar.dayCount.posts": "{count} پوسٹس",

  // ── The records ──────────────────────────────────────────────────────────
  "calendar.bestDay.label": "بہترین دن",
  "calendar.bestDay.empty": "ابھی کمائی والا کوئی دن نہیں",
  "calendar.bestWeek.label": "بہترین ہفتہ",
  "calendar.bestWeek.hint": "لگاتار بہترین 7 دن",
  "calendar.bestWeek.empty": "ابھی 7 دن کا کوئی سلسلہ نہیں",
  "calendar.bestWeek.range": "{start} سے {end} تک",
  "calendar.projected.label": "متوقع آمدنی",
  "calendar.projected.hint": "اگر آپ روزانہ کے ہدف پورے کریں",
  "calendar.projected.hintPast": "{month} کتنا دے سکتا تھا",
  "calendar.earned.label": "اب تک کی آمدنی",
  "calendar.earned.hint": "اس مہینے اب تک کمایا",
  "calendar.earned.hintPast": "{month} میں کمایا",

  // ── The two breakdowns ───────────────────────────────────────────────────
  "calendar.byDeal.title": "{month} میں UGC ڈیل کے حساب سے",
  "calendar.byDeal.empty": "کسی ڈیل سے کمائی نہیں۔",
  "calendar.overTime.title": "وقت کے ساتھ کمائی",
  "calendar.overTime.subtitle": "ہفتہ وار کمائی",
  "calendar.overTime.empty": "اس دورانیے میں کوئی کمائی نہیں",
  "calendar.overTime.emptyHint": "پرانی پوسٹس تک پہنچنے کے لیے دورانیہ بڑھائیں۔",

  // ═══ ADDED 2026-08-28 — see the note in this locale's workspace.ts. ═══════

  "withdraw.status.REQUESTED": "زیر التوا",
  "withdraw.status.SETTLED": "ادا ہو گیا",
  "withdraw.status.CANCELLED": "منسوخ",
  "tax.who.W9": "ایک US person (US شہری، رہائشی، یا US میں بنی کوئی ادارہ)۔",
  "tax.who.W8BEN": "ایسا فرد جو US person نہیں ہے۔",
  "tax.who.W8BENE": "ایسی کمپنی یا ادارہ جو US person نہیں ہے۔",

  "orgCharge.title": "تنظیم کا چارج",
  "orgCharge.blurb":
    "تنظیم کے کام پر Ripple آپ کو کریڈٹ نہیں دیتا۔ ایک ڈیفالٹ ریٹ سیٹ کریں، پھر جس ویڈیو میں محنت کم یا زیادہ ہو اسے بدل دیں۔ کل ہر ویڈیو کے اپنے ریٹ سے بنتا ہے۔",
  "orgCharge.creditsPerVideo": "ڈیفالٹ کریڈٹ",
  "orgCharge.usdPerVideo": "ڈیفالٹ USD",
  "orgCharge.save": "ریٹس محفوظ کریں",
  "orgCharge.saving": "محفوظ ہو رہا ہے",
  "orgCharge.saved":
    "محفوظ ہو گیا۔ یہ ریٹس اس حساب کے لیے ہیں کہ تنظیم کتنی دینی ہے۔ Ripple یہ رقم ادا نہیں کرتا۔",
  "orgCharge.error.saveFailed": "وہ ریٹس محفوظ نہیں ہو سکیں",
  "orgCharge.error.network": "نیٹ ورک میں مسئلہ، کچھ محفوظ نہیں ہوا۔",
  "orgCharge.creator": "کریئیٹر",
  "orgCharge.videos": "ایڈٹ شدہ ویڈیوز",
  "orgCharge.creditsDue": "کریڈٹ",
  "orgCharge.usdDue": "USD",
  "orgCharge.emptyCreators": "اس تنظیم کے لیے ابھی کوئی مکمل ویڈیو نہیں۔",
  "orgCharge.totals": "کل",
  "orgCharge.rateHint": "1 کریڈٹ = $1.00۔ ڈیفالٹ ہر مکمل ویڈیو پر لگتا ہے جب تک آپ اس ویڈیو پر الگ ریٹ نہ سیٹ کریں۔",


  "orgCharge.defaultTitle": "ڈیفالٹ فی ویڈیو",
  "orgCharge.perVideoTitle": "ہر ویڈیو",
  "orgCharge.perVideoHint":
    "کم محنت والی ویڈیو ڈیفالٹ سے سستی ہو سکتی ہے۔ الگ ریٹ چاہیے تبھی قطار بدلیں۔",
  "orgCharge.useDefault": "ڈیفالٹ لگائیں",
  "orgCharge.saveVideo": "محفوظ کریں",
  "orgCharge.videoSaved":
    "اس ویڈیو کا ریٹ محفوظ ہو گیا۔ Ripple یہ رقم ادا نہیں کرتا۔",
  "orgCharge.usesDefault": "ڈیفالٹ",
  "orgCharge.customRate": "الگ",

} satisfies Namespace;
