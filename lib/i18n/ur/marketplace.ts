/**
 * URDU — the `marketplace` namespace. A translation of
 * `lib/i18n/en/marketplace.ts`; the English file stays the source of truth for
 * which keys exist.
 *
 * Register: plain workplace Urdu with the loanwords editors actually use
 * (مارکیٹ پلیس، کلیم، ڈیلیور، اپ لوڈ، پرفارمنس، سلاٹ).
 *
 * ⛔ Latin script, untranslated: Ripple, Discord, PayPal, Instagram, TikTok,
 * YouTube, Drive, and the container names MP4 / MOV.
 * ⚠️ `{pay}` arrives already formatted with its currency symbol. Nothing here
 * adds one.
 * ⚠️ NO raw bidi control characters (U+200E, U+200F, U+202A-U+202E). The
 * LOGICAL order below is the correct one; rendering is the RTL layout's job.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {
  sendCreditPrice: "ایڈیٹرز کو بھیجنے پر {credits} کریڈٹس خرچ ہوتے ہیں۔ صرف منصوبہ بنانا مفت ہے۔",
  sendCreditPriceOne: "ایڈیٹرز کو بھیجنے پر {credits} کریڈٹس خرچ ہوتے ہیں۔ صرف منصوبہ بنانا مفت ہے۔",
  "creatorRequest.back": "ایڈیٹنگ پر واپس جائیں",
  "creatorRequest.title": "ایڈیٹر کی درخواست",
  "creatorRequest.loading": "آپ کی درخواست لوڈ ہو رہی ہے…",
  "creatorRequest.retry": "دوبارہ کوشش کریں",
  "creatorRequest.notes": "آپ کے اصل نوٹس",
  "creatorRequest.reference": "ریفرنس ویڈیو",
  "creatorRequest.referenceMissing": "اصل ریفرنس لنک دستیاب نہیں ہے۔",
  "creatorRequest.referenceOpen": "ریفرنس ویڈیو کھولیں",
  "creatorRequest.finished": "مکمل ایڈٹ",
  "creatorRequest.openFinished": "مکمل ویڈیو کھولیں",
  "creatorRequest.deliveredVideos.one": "{count} مکمل ویڈیو ڈیلیور ہوئی",
  "creatorRequest.deliveredVideos.many": "{count} مکمل ویڈیوز ڈیلیور ہوئیں",
  "creatorRequest.finishedVideo": "مکمل ویڈیو {count}",
  "creatorRequest.downloadVideo": "ویڈیو {count} ڈاؤن لوڈ کریں",
  "creatorRequest.previewDownload": "دیکھیں / ڈاؤن لوڈ کریں",
  "creatorRequest.viewPlanner": "پلانر میں دیکھیں",
  "creatorRequest.addPlanner": "پلانر میں شامل کریں",
  "creatorRequest.deal": "آپ کی مکمل ویڈیو کے لیے UGC Deal",
  "creatorRequest.chooseDeal": "UGC Deal منتخب کریں",
  "creatorRequest.planner": "پلانر میں کھولیں",
  "creatorRequest.listError": "آپ کی دیگر ایڈیٹر درخواستیں لوڈ نہیں ہو سکیں۔",
  "creatorRequest.listTitle": "دیگر ایڈیٹر درخواستیں",
  "creatorRequest.listHelp": "اپنے اصل نوٹس اور مکمل ایڈٹ دیکھنے کے لیے درخواست کھولیں۔",
  "creatorRequest.listLimit": "یہاں آپ کی تازہ ترین 100 درخواستیں دکھائی گئی ہیں۔ پرانی درخواستوں کے لنکس سے ان کی تفصیلات اب بھی کھلیں گی۔",
  "creatorRequest.loadError": "یہ ایڈیٹر درخواست لوڈ نہیں ہو سکی۔",
  "creatorRequest.actionError": "یہ کارروائی مکمل نہیں ہو سکی۔",
  "creatorRequest.deliveryError": "مکمل ویڈیو نہیں کھل سکی۔",
  "creatorRequest.AVAILABLE": "ایڈیٹر کا انتظار ہے",
  "creatorRequest.CLAIMED": "ایڈیٹر کام کر رہا ہے",
  "creatorRequest.DELIVERED": "ڈیلیور ہو گیا",
  "creatorRequest.TIMED_OUT_UNCLAIMED": "رقم واپس: کسی نے نہیں لیا",
  "creatorRequest.TIMED_OUT_UNDELIVERED": "رقم واپس: ایڈیٹر نے ڈیلیور نہیں کیا",
  "creatorRequest.WITHDRAWN": "واپس لے لی گئی",
  "creatorRequest.CANCELLED": "منسوخ",

  "translation.label": "ترجمہ شدہ",
  "translation.viewOriginal": "اصل دیکھیں",
  "translation.viewTranslation": "ترجمہ دیکھیں",
  "translation.unavailable": "اصل متن دکھایا جا رہا ہے۔ ترجمہ دستیاب نہیں۔",
  "translation.retry": "دوبارہ ترجمہ کریں",

  // ── The board shell ──────────────────────────────────────────────────────
  "board.title": "ایڈیٹنگ مارکیٹ پلیس",
  "board.description":
    "یہاں کی ہر درخواست آپ کے دائرے کے تمام ایڈیٹرز کے لیے کھلی ہے۔ جو ایڈیٹر پہلے جاب کلیم کرے، جاب اسی کا۔ پھر فائنل کٹ یہیں اپ لوڈ کر کے اسے ڈیلیور کریں۔",
  "board.openJobs.title": "کھلے جابز",
  "board.openJobs.emptyTitle": "ابھی کوئی کھلا جاب نہیں",
  "board.openJobs.emptyText":
    "کری ایٹر جیسے ہی نئی درخواست بھیجتا ہے وہ یہاں آ جاتی ہے، اور جو ایڈیٹر پہلے کلیم کرے جاب اسی کا۔",
  "board.lapsed.title": "پچھلے 7 دن میں ختم ہونے والے",
  "board.lapsed.subtitle":
    "وہ جابز جو پول مکمل نہیں کر سکا۔ یہاں دو الگ چیزیں ہوتی ہیں، اور دونوں ایک جیسا مسئلہ نہیں ہیں۔",

  // ── Q15 scope: where this editor may work, and who changes that ──────────
  "scope.none": "مارکیٹ پلیس تک رسائی نہیں",
  "scope.global": "پورے Ripple کے لیے ایڈیٹنگ",
  "scope.brand": "اپنے برانڈ کے لیے ایڈیٹنگ",
  "scope.inactive.title": "آپ ابھی ایڈیٹنگ مارکیٹ پلیس میں نہیں ہیں",
  "scope.inactive.body":
    "مارکیٹ پلیس تک رسائی Ripple کا ایڈمن دیتا ہے، یہاں سے درخواست نہیں ہوتی۔ آپ کا فی کری ایٹر ایڈیٹنگ کام ویسے ہی چلتا رہے گا۔ صرف مشترکہ درخواستوں کا پول بند ہے۔",

  // ── The 6-job cap, always on screen ──────────────────────────────────────
  "capacity.count": "{max} میں سے {active} ایکٹو جابز",
  "capacity.atLimit":
    "آپ {max} ایکٹو جابز کی حد پر ہیں۔ ایک سلاٹ خالی کرنے کے لیے ایک جاب ڈیلیور کریں: کھلے جابز پول میں رہتے ہیں، لیکن کوئی دوسرا ایڈیٹر پہلے کلیم کر سکتا ہے۔",
  "capacity.headroom.one":
    "آپ {remaining} اور جاب کلیم کر سکتے ہیں۔ ڈیلیور کیے ہوئے جابز شمار نہیں ہوتے: کٹ واپس دیتے ہی سلاٹ خالی ہو جاتا ہے۔",
  "capacity.headroom.many":
    "آپ {remaining} اور جابز کلیم کر سکتے ہیں۔ ڈیلیور کیے ہوئے جابز شمار نہیں ہوتے: کٹ واپس دیتے ہی سلاٹ خالی ہو جاتا ہے۔",

  // ── The job heading and its creator byline ───────────────────────────────
  "request.untitled": "بغیر عنوان ایڈٹ درخواست",
  "request.anonymousCreator": "ایک Ripple کری ایٹر",
  "request.ingredients.one": "{count} آئٹم",
  "request.ingredients.many": "{count} آئٹمز",
  "request.ingredients.none": "کوئی آئٹم منسلک نہیں",
  "request.finishedVideos.one": "{count} مکمل ویڈیو",
  "request.finishedVideos.many": "{count} مکمل ویڈیوز",
  "request.ripplePayEstimate": "Ripple کی ادائیگی والے کام کے لیے: {credits} کریڈٹس",
  "request.payEarned": "{credits} کریڈٹس کمائے گئے",

  // ── The reference video ──────────────────────────────────────────────────
  "reference.title": "ریفرنس ویڈیو",
  "reference.titleForPlatform": "{platform} ریفرنس ویڈیو",
  "reference.openAria": "{title} کھولیں",

  // ── The creator's post time ──────────────────────────────────────────────
  "schedule.none": "ابھی پوسٹ کا وقت نہیں",
  "schedule.posts": "پوسٹ ہوگی",
  "schedule.passed": "وقت گزر گیا، پوسٹ روکی گئی",
  "schedule.beatThis": "ڈیڈلائن نہیں، اس وقت سے پہلے دیں",
  "schedule.in": "{duration} میں",

  // ── The pool card ────────────────────────────────────────────────────────
  "pool.reoffered": "دوبارہ پول میں: پچھلا ایڈیٹر ڈیلیور نہیں کر سکا",
  "job.openCta": "دیکھیں اور بریف پڑھیں",

  // ── Claiming, and its three outcomes ─────────────────────────────────────
  "claim.cta": "یہ جاب کلیم کریں",
  "claim.busy": "کلیم ہو رہا ہے…",
  "claim.atLimitTitle": "آپ {max} ایکٹو جابز کی حد پر ہیں۔",
  "claim.holding":
    "آپ کے پاس {max} میں سے {active} ایکٹو جابز ہیں۔ یہ لینے کے لیے ایک ڈیلیور کریں۔",
  "claim.refusedCap":
    "آپ {max} ایکٹو جابز کی حد پر ہیں۔ یہ جاب پول میں موجود رہے گا، جب آپ کا سلاٹ خالی ہو تب لے لیں۔",
  "claim.lost": "کوئی دوسرا ایڈیٹر یہ پہلے کلیم کر چکا ہے۔",
  "claim.failed": "یہ جاب کلیم نہیں ہو سکا۔",

  // ── /editor/queue's marketplace section ──────────────────────────────────
  "claimed.heading": "مارکیٹ پلیس جابز",
  "claimed.deadlineNote":
    "ڈیڈلائن گزرنے پر کریئیٹر فیصلہ کرے گا: کام کسی دوسرے ایڈیٹر کے لیے دوبارہ کھولے یا اسے منسوخ کرے اور اپنے کریڈٹس واپس لے۔ دونوں صورتوں میں آپ کو اس کام کا معاوضہ نہیں ملے گا۔",
  "claimed.empty": "آپ نے کوئی مارکیٹ پلیس جاب کلیم نہیں کیا۔",
  "claimed.emptyLink": "کھلا پول دیکھیں",
  "claimed.handBack": "واپس کریں",
  "claimed.deliverCta": "کٹ ڈیلیور کریں",

  // ── The brief, in the slide-out ──────────────────────────────────────────
  "slideout.untitled": "ایڈٹ درخواست",
  "slideout.caption": "کیپشن",
  "brief.heading": "کری ایٹر نے کیا مانگا ہے",
  "brief.round": "راؤنڈ {count}",
  "brief.revisionNote": "اِس بار کیا بدلنا ہے",

  // ── The creator's material ───────────────────────────────────────────────
  "assets.none": "کوئی میٹریل منسلک نہیں",
  "assets.heading.one": "کری ایٹر کا میٹریل · {count} فائل",
  "assets.heading.many": "کری ایٹر کا میٹریل · {count} فائلیں",
  "assets.loading": "لوڈ ہو رہا ہے",
  "assets.download": "ڈاؤن لوڈ",
  "assets.downloadAll": "سب {count} ڈاؤن لوڈ کریں",
  "assets.outputTitle": "مکمل ویڈیو {count}",
  "assets.sharedMaterial": "مشترکہ مواد",
  "assets.unavailable": "دستیاب نہیں",
  "assets.forbidden": "وہ فائلیں آپ کے لیے دستیاب نہیں ہیں۔",
  "assets.loadFailed": "فائلوں کی فہرست لوڈ نہیں ہو سکی۔ دوبارہ کوشش کریں۔",

  // ── Delivering the finished cut ──────────────────────────────────────────
  "deliver.heading": "فائنل کٹ ڈیلیور کریں",
  "deliver.multiIntro": "اس کام کے لیے {count} مکمل ویڈیوز اپ لوڈ کریں۔ خام کلپس مواد ہیں، مکمل ویڈیوز نہیں۔",
  "deliver.multiSlot": "مکمل ویڈیو {count}",
  "deliver.keepPrevious": "پچھلا کٹ رکھیں",
  "deliver.multiNotePlaceholder": "کریئیٹر کے لیے نوٹ (اختیاری)",
  "deliver.multiUploading": "مکمل ویڈیوز اپ لوڈ ہو رہی ہیں · {progress}%",
  "deliver.cancelUpload": "اپ لوڈ منسوخ کریں",
  "deliver.multiCta": "{count} مکمل ویڈیوز ڈیلیور کریں",
  "deliver.dropzone": "فائنل کٹ یہاں چھوڑیں، یا فائل منتخب کریں",
  "deliver.formats": "MP4، MOV یا کوئی بھی ویڈیو فائل",
  "deliver.notePlaceholder":
    "کری ایٹر کے لیے نوٹ، اگر ہو (ورژن، ہک کے انتخاب…)",
  "deliver.progressAria": "ڈیلیوری اپ لوڈ کی پیش رفت",
  "deliver.cancelAria": "اپ لوڈ منسوخ کریں",
  "deliver.cta": "ڈیلیور کریں",
  "deliver.done": "ڈیلیور ہو گیا۔ کری ایٹر کو اطلاع دے دی گئی ہے۔",
  "deliver.failed": "یہ جاب ڈیلیور نہیں ہو سکا۔",

  // ── The terminal, delivered section ──────────────────────────────────────
  "delivered.heading": "آپ کے ڈیلیور کیے ہوئے",
  "delivered.lede":
    "وہ فائنل کٹس جو آپ نے واپس دیے۔ ڈیلیور کیے ہوئے جابز آپ کی ایکٹو جاب حد میں شمار نہیں ہوتے: کٹ واپس دیتے ہی سلاٹ خالی ہو جاتا ہے۔ کری ایٹر کے پوسٹ کرنے کے بعد کوئی بھی کھول کر دیکھیں کہ اس نے کیسا پرفارم کیا۔",
  "delivered.badge": "ڈیلیور ہو گیا",
  "delivered.on": "{date} کو ڈیلیور ہوا",
  "delivered.yourNote": "آپ کا نوٹ:",
  "delivered.seePerformance": "پرفارمنس دیکھیں",

  // ── Q17: how the delivered cut did ───────────────────────────────────────
  "performance.heading": "پرفارمنس",
  "performance.checking": "دیکھا جا رہا ہے کہ یہ پوسٹ ہوا ہے یا نہیں…",
  "performance.failed": "اس جاب کی پرفارمنس لوڈ نہیں ہو سکی۔",
  "performance.notPosted":
    "ڈیلیور ہو گیا۔ کری ایٹر نے ابھی یہ پوسٹ نہیں کیا۔ پوسٹ ہوتے ہی پرفارمنس یہاں نظر آئے گی۔",
  "performance.noPost":
    "یہ ڈیلیوری کبھی پوسٹ کے لیے شیڈول نہیں ہوئی، اس لیے ابھی بتانے کو کچھ نہیں۔",

  // ── Q14: the two timeout outcomes, kept apart ────────────────────────────
  "lapse.claimTimeout.label": "ایکسپائر: کسی نے کلیم نہیں کیا",
  "lapse.claimTimeout.note":
    "یہ پول میں پڑا رہا یہاں تک کہ کلیم کا وقت ختم ہو گیا۔ کسی ایڈیٹر نے اسے نہیں لیا، اور کری ایٹر کو رقم واپس کر دی گئی۔",
  "lapse.deliveryTimeout.label": "چھوٹ گیا: کلیم ہوا، ڈیلیور نہیں ہوا",
  "lapse.deliveryTimeout.note.mine":
    "آپ نے یہ کلیم کیا تھا اور واپس آنے سے پہلے ڈیلیوری کا وقت ختم ہو گیا۔ یہ منسوخ ہو گیا اور کری ایٹر کو رقم واپس کر دی گئی۔",
  "lapse.deliveryTimeout.note.other":
    "ایک ایڈیٹر نے یہ کلیم کیا اور ڈیلیوری کا وقت ختم ہو گیا۔ یہ منسوخ ہو گیا اور کری ایٹر کو رقم واپس کر دی گئی۔",
  "lapse.fallback.label": "منسوخ",
  "lapse.fallback.note": "یہ درخواست منسوخ کر دی گئی۔",
  "lapse.yourClaim": "یہ آپ کا کلیم تھا۔",

  // ── Handing a job back, and flagging one ─────────────────────────────────
  "issue.untitled": "بغیر عنوان درخواست",
  "issue.why": "کیوں؟",
  "issue.note.required": "بتائیں کیا ہوا (ضروری)",
  "issue.note.optional": "کچھ اور کہنا ہے؟ (اختیاری)",
  "issue.cancel": "منسوخ کریں",
  "issue.release.title": "یہ جاب واپس کر دیں؟",
  "issue.release.lede":
    "یہ کسی دوسرے ایڈیٹر کے لیے واپس کھلے پول میں چلا جائے گا، اور آپ کا ایک ایکٹو سلاٹ خالی ہو جائے گا۔ اس جاب کی {pay} ادائیگی آپ کو نہیں ملے گی۔",
  "issue.release.confirm": "واپس کر دیں",
  "issue.release.failure": "وہ جاب واپس نہیں ہو سکا۔",
  "issue.release.toast": "جاب واپس کر دیا گیا۔ {pay} ادائیگی آپ کو نہیں ملی۔",
  "issue.release.toastWithSlots":
    "جاب واپس کر دیا گیا۔ {pay} ادائیگی آپ کو نہیں ملی۔ اب آپ {max} میں سے {active} جابز پر ہیں۔",
  "issue.escalate.title": "یہ درخواست فلیگ کریں",
  "issue.escalate.lede":
    "جاب میں کوئی تبدیلی نہیں آتی: اس سے معاملہ دیکھنے کے لیے Ripple کی ٹیم کے سامنے آ جاتا ہے۔ آپ کام جاری رکھیں، یا الگ سے اسے واپس کر دیں۔",
  "issue.escalate.confirm": "جائزے کے لیے فلیگ کریں",
  "issue.escalate.failure": "وہ درخواست فلیگ نہیں ہو سکی۔",
  "issue.escalate.toast":
    "جائزے کے لیے فلیگ کر دی گئی۔ ہم دیکھ کر آپ کو بتائیں گے۔",

  // ── The transport half (EditorMarketplaceView) ───────────────────────────
  "view.loadFailed": "مارکیٹ پلیس لوڈ نہیں ہو سکا۔ تھوڑی دیر بعد دوبارہ کوشش کریں۔",
  "view.networkError": "نیٹ ورک کی خرابی۔ دوبارہ کوشش کریں۔",
  "view.presignFailed": "اپ لوڈ تیار نہیں ہو سکا۔",
  "view.uploadFailed": "اپ لوڈ مکمل نہیں ہوا۔ دوبارہ کوشش کریں۔",
  // ── Delivering: the states the upload passes through ─────────────────────
  "board.loading": "مارکیٹ پلیس لوڈ ہو رہا ہے",
  "claimed.loading": "آپ کے مارکیٹ پلیس جابز لوڈ ہو رہے ہیں",
  "deliver.busy": "ڈیلیور ہو رہا ہے…",
  "deliver.chosenFile": "منتخب کردہ کٹ",
  "deliver.finishing": "ڈیلیوری مکمل کی جا رہی ہے",
  "deliver.finishingBusy": "مکمل ہو رہا ہے…",
  "deliver.ready": "ڈیلیور کرنے کے لیے تیار",
  "deliver.removeAria": "منسلک فائل ہٹائیں",
  "deliver.replace": "بدلیں",
  "deliver.retry": "دوبارہ کوشش کریں",
  "deliver.sentOf": "{total} میں سے {sent}",
  // ⚠️ The file survives a failed upload, so the second sentence is the point.
  "deliver.uploadFailedKept": "اپ لوڈ نہیں ہو سکا۔ فائل اب بھی منسلک ہے۔",
  "deliver.uploadingAria": "کٹ اپ لوڈ ہو رہا ہے",
} satisfies Namespace;
