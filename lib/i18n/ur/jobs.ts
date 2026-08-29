/**
 * URDU — the `jobs` namespace. A translation of `lib/i18n/en/jobs.ts`; the
 * English file stays the source of truth for which keys exist.
 *
 * Register: plain workplace Urdu, the way editors actually talk. English
 * loanwords in Urdu script (ویڈیو، کلپ، فائل، اپ لوڈ، ڈاؤن لوڈ، جاب، راؤنڈ) are
 * DELIBERATE, not laziness: an over-literary UI reads as foreign to the people
 * who use this all day.
 *
 * ⛔ Brand and platform names stay in Latin script: Ripple, Discord.
 * ⚠️ Every `{token}` is spelled exactly as in English. `interpolate()` leaves an
 * unmatched token visible on screen, so a typo here ships as literal `{coutn}`.
 * ⚠️ NO raw bidi control characters (U+200E, U+200F, U+202A-U+202E) in this
 * file. Urdu is right to left and the tokens inside it are left to right, but
 * the LOGICAL order here is the correct one; rendering is the RTL layout's job.
 * Guarded by lib/i18n/__tests__/ur-catalogue.test.ts.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── components/editing/EditingJobsList.tsx ────────────────────────────────
  // `{step}` and `{steps}` arrive already formed in English from
  // lib/editing/jobs-list.ts, which is outside this group's files.
  "list.stepper.aria": "{step}۔ مراحل: {steps}",
  "list.row.noCampaign": "کوئی کیمپین نہیں",
  "list.row.unknownClient": "کلائنٹ معلوم نہیں",
  // Four keys rather than a suffixed "s": a plural is a whole word in Urdu.
  "list.row.assets.oneClipOneRef": "{clips} کلپ · {refs} ریفرنس",
  "list.row.assets.oneClipManyRefs": "{clips} کلپ · {refs} ریفرنسز",
  "list.row.assets.manyClipsOneRef": "{clips} کلپس · {refs} ریفرنس",
  "list.row.assets.manyClipsManyRefs": "{clips} کلپس · {refs} ریفرنسز",
  "list.row.open.aria": "{headline} کھولیں",
  "list.row.showDetails.aria": "{headline} کی تفصیل دکھائیں",
  "list.error.title": "ہم آپ کے ایڈیٹنگ جابز لوڈ نہیں کر سکے۔",
  "list.error.retry": "دوبارہ کوشش کریں",
  "list.loading": "آپ کے جابز لوڈ ہو رہے ہیں",
  "list.filters.aria": "ایڈیٹنگ جابز فلٹر کریں",
  "list.sort.label": "ترتیب",
  "list.summary.none": "ابھی آپ پر کچھ باقی نہیں ہے۔",
  "list.summary.singleJob": "{total} میں سے {yours} جاب آپ کا منتظر ہے۔",
  "list.summary.oneOfMany": "{total} جابز میں سے {yours} آپ کا منتظر ہے۔",
  "list.summary.manyOfMany": "{total} جابز میں سے {yours} آپ کے منتظر ہیں۔",
  "list.filterEmpty": "{filter} میں کچھ نہیں ہے۔",

  // ── components/editor/JobCountdown.tsx ─────────────────────────────────────
  "countdown.claim.unknown": "کلیم کا وقت معلوم نہیں",
  "countdown.deliver.inProgress": "جاری ہے",
  "countdown.claim.closed": "کلیم کا وقت ختم: یہ ابھی ایکسپائر ہونے والا ہے",
  "countdown.deliver.pastDue": "وقت گزر چکا: یہ واپس پول میں جا رہا ہے",
  "countdown.claim.left": "کلیم کرنے کے لیے {duration} باقی",
  "countdown.deliver.left": "ڈیلیور کرنے کے لیے {duration}",

  // ── components/editor/EditorClipAssets.tsx: IN ────────────────────────────
  "assets.kind.video": "کلپ",
  "assets.kind.image": "تصویر",
  "assets.kind.audio": "آواز",
  "assets.kind.other": "فائل",
  "assets.loading": "لوڈ ہو رہا ہے",
  "assets.empty": "اس پر کوئی اضافی فائل نہیں۔ کری ایٹر نے صرف ویڈیو بھیجی ہے۔",
  "assets.meta": "{kind} · {size}",
  "assets.download": "ڈاؤن لوڈ",
  "assets.download.aria": "{filename} ڈاؤن لوڈ کریں",
  "assets.linkUnavailable": "لنک دستیاب نہیں",
  "assets.total.one": "{count} فائل · {size}",
  "assets.total.many": "{count} فائلیں · {size}",

  // ── components/editor/EditorClipAssets.tsx: OUT ───────────────────────────
  "delivery.heading": "آپ کی ڈیلیور کی ہوئی فائلیں",
  "delivery.empty": "ابھی کچھ واپس نہیں بھیجا گیا۔ کٹ اور اس کے ساتھ کی چیزیں شامل کریں۔",
  // The whole line per key, rather than a " · did not finish" fragment glued
  // on: a trailing clause is not a separate sentence in every language.
  "delivery.round": "راؤنڈ {round} · {size}",
  "delivery.round.unfinished": "راؤنڈ {round} · {size} · مکمل نہیں ہوا",
  "delivery.remove.aria": "{filename} ہٹائیں",
  "delivery.working": "کام جاری ہے",
  "delivery.busy.attaching": "لگایا جا رہا ہے",
  "delivery.busy.removing": "ہٹایا جا رہا ہے",
  "delivery.add": "ڈیلیوری فائلیں شامل کریں",
  "delivery.error.attach": "وہ فائلیں نہیں لگ سکیں۔",
  "delivery.error.remove": "وہ فائل نہیں ہٹ سکی۔",

  // ── components/editing/EditorJobsView.tsx ─────────────────────────────────
  // Split around a <Link>, so the sentence is two keys. "Discord" is a proper
  // noun and never moves.
  "view.discord.note": "ادائیگی کی درخواستیں اور باقی سب کچھ Discord کے ذریعے ہوتا ہے۔",
  "view.discord.cta": "اپنا سیٹ اپ مکمل کریں",
  "view.action.start": "ایڈیٹنگ شروع کریں",
  "view.action.pause": "روکیں",
  "view.action.resume": "دوبارہ شروع کریں",
  "view.action.finish": "مکمل کریں",
  "view.action.working": "چل رہا ہے",
  "view.action.error.notYours": "یہ جاب آپ کو نہیں دیا گیا۔",
  "view.action.error.failed": "یہ نہیں ہو سکا۔ دوبارہ کوشش کریں۔",
  "view.action.error.network": "نیٹ ورک کی خرابی۔ دوبارہ کوشش کریں۔",
  "view.load.error.status": "سرور نے {status} جواب دیا۔",
  "view.load.error.unknown": "کچھ غلط ہو گیا۔",
  "view.title": "جابز",
  "view.capacity": "{max} میں سے {active} ایکٹو جابز",
  "view.assigned.heading": "آپ کو دیے گئے جابز",
  "view.empty.title": "ابھی کوئی جاب نہیں",
  "view.empty.body": "آپ کو جو کلائنٹ کام دیا جائے گا وہ یہاں آئے گا۔",

  // ── components/editor/EditorJobAlertCard.tsx ──────────────────────────────
  "alert.headline.none": "ابھی کوئی کھلا جاب نہیں",
  "alert.headline.one": "مارکیٹ پلیس میں {count} کھلا جاب",
  "alert.headline.many": "مارکیٹ پلیس میں {count} کھلے جابز",
  "alert.detail.noneEmail":
    "کلیم کے لیے کچھ نہیں ہے۔ نیا جاب آنے پر ہم آپ کو ای میل کریں گے۔",
  "alert.detail.none": "کلیم کے لیے کچھ نہیں ہے۔",
  "alert.detail.atCapacity":
    "آپ کے پاس {max} میں سے {active} ایکٹو جابز ہیں، اس لیے ایک ڈیلیور کیے بغیر آپ نیا جاب نہیں لے سکتے۔",
  "alert.detail.race": "جو ایڈیٹر پہلے جاب کلیم کرے، جاب اسی کا۔",
  "alert.cta": "مارکیٹ پلیس کھولیں",
  "alert.email.toggle": "نیا جاب پوسٹ ہونے پر مجھے ای میل کریں",
  // ── The row badges ────────────────────────────────────────────────────────
  "list.badge.awaitingEditor": "آپ کو دیا گیا",
  "list.badge.delivered": "ڈیلیور ہو گیا",
  "list.badge.editorFinished": "مکمل",
  "list.badge.editorWorking": "آپ ایڈٹ کر رہے ہیں",
  "list.badge.inUse": "منظور شدہ",
  "list.badge.readyToSend": "ابھی نہیں بھیجا",
  "list.badge.revising": "تبدیلی کے لیے واپس",

  // ── Filters and sorting ───────────────────────────────────────────────────
  "list.filter.active": "ایکٹو",
  "list.filter.all": "سب",
  "list.filter.done": "مکمل",
  "list.filter.review": "جائزے کے لیے تیار",
  "list.sort.needsYou": "پہلے آپ کی ضرورت",
  "list.sort.newest": "نئے پہلے",
  "list.sort.oldest": "پرانے پہلے",

  // ── The live clock line. One WHOLE sentence per state, because "(paused)"
  // and "for {duration}" do not glue on the same way in Urdu.
  // ⚠️ `{duration}` arrives already formed ("1d 5h"); it is never reworded.
  "list.live.deliveryOverdue": "ڈیلیوری میں {duration} کی تاخیر",
  "list.live.editing": "ایڈیٹنگ",
  "list.live.editing.for": "{duration} سے ایڈیٹنگ",
  "list.live.editing.for.paused": "{duration} سے ایڈیٹنگ (روکی ہوئی)",
  "list.live.editing.paused": "ایڈیٹنگ (روکی ہوئی)",
  "list.live.notSent": "ابھی نہیں بھیجا",
  "list.live.revising": "تبدیلی کے لیے آپ کے پاس واپس",
  "list.live.revising.for": "{duration} سے تبدیلی کے لیے آپ کے پاس واپس",
  "list.live.revising.for.paused":
    "{duration} سے تبدیلی کے لیے آپ کے پاس واپس (روکا ہوا)",
  "list.live.revising.paused": "تبدیلی کے لیے آپ کے پاس واپس (روکا ہوا)",
  "list.live.startOverdue": "شروع کرنے میں {duration} کی تاخیر",
  "list.live.waitingOnYou": "آپ کا انتظار ہے",
  "list.live.waitingOnYou.for": "{duration} سے آپ کا انتظار ہے",
  "list.live.withCreator": "کری ایٹر کے پاس",
  "list.live.withCreator.for": "{duration} سے کری ایٹر کے پاس",
  "list.pausedBadge": "گھڑی روکی ہوئی",

  // ── The stepper ───────────────────────────────────────────────────────────
  "list.step.at": "{total} میں سے مرحلہ {done}: {name}",
  "list.step.notStarted": "شروع نہیں ہوا۔ {total} میں سے پہلا مرحلہ {name} ہے",
  "list.stepName.accepted": "قبول",
  "list.stepName.delivered": "ڈیلیور",
  "list.stepName.editing": "ایڈیٹنگ",
  "list.stepName.sent": "بھیجا گیا",
} satisfies Namespace;
