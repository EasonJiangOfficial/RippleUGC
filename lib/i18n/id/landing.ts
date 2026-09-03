/**
 * INDONESIAN (id) — the `landing` namespace. Mirrors the THREE English
 * fragments spread by lib/i18n/en/landing/index.ts (`./page`, `./demo`,
 * `./pricing`) key for key, in ONE flat file: translation parallelises by
 * LANGUAGE, not by component.
 *
 * REGISTER: conversational Indonesian aimed at a UGC creator or a video
 * editor. "kamu", never "Anda" — this sells a creator product, not a bank
 * account. Marketing cadence: short sentences, active verbs.
 *
 * GLOSSARY, held with the four other Indonesian namespaces:
 *   upload → unggah · download → unduh · schedule → jadwal / jadwalkan
 *   creator → kreator · earnings → penghasilan · dashboard → dasbor
 *   UGC deal → kerja sama UGC · campaign → kampanye · caption → caption
 *   base pay → bayaran pokok · warm up → memanaskan (akun)
 *   views → views (what Indonesian creators actually say)
 *
 * ⛔ DELIBERATELY LEFT IN ENGLISH, and why:
 *   · Brands and products: RippleUGC, Ripple, Instagram, TikTok, YouTube,
 *     Facebook, Google Drive, Discord, PayPal, CSV, API, AI, rippleugc.com.
 *   · Plan tier names: Lite, Pro, Max. Container formats: MP4, MOV, WebM.
 *   · Hashtags (`#skincare`) and the format acronym GRWM.
 *   · Creator loanwords that are the ordinary Indonesian word in this niche:
 *     video, konten, platform, caption, skincare, fashion, unboxing, haul,
 *     hook, vlog, views, boosted, trial, brand, GRWM, CSV, AI.
 *   · Month abbreviations that are identical in Indonesian (Nov, Jan, Feb,
 *     Mar, Apr) and the month-year label "April 2026".
 *
 * ⛔ NO EM DASHES IN ANY VALUE (colon, comma or full stop instead), and no
 * bidi control characters. Every `{token}` is spelled exactly as English
 * spells it; only the word order AROUND a token moves.
 *
 * The `…headingLead` / `…headingAccent` / `…headingTail` triples render
 * adjacent in source order, so each set below reads as ONE Indonesian
 * sentence in that order, with the accent part kept a real phrase.
 */
import type { Namespace } from "../catalogue";

export const landing = {
  // ─── Nav ────────────────────────────────────────────────────────────────
  "nav.features": "Fitur",
  "nav.howItWorks": "Cara Kerja",
  "nav.pricing": "Harga",
  "nav.forEditors": "Untuk Editor",
  "nav.signIn": "Masuk",
  "nav.getStarted": "Mulai Sekarang",
  "nav.toggleMenu": "Buka atau tutup menu navigasi",

  // ─── Hero ───────────────────────────────────────────────────────────────
  "hero.morph1": "Otomatiskan",
  "hero.morph2": "Kembangkan",
  "hero.morph3": "Sederhanakan",
  "hero.morph4": "Uangkan",
  "hero.pill": "Kini posting ke Instagram, TikTok, YouTube & Facebook",
  "hero.headlineLine1": "alur kerja",
  "hero.headlineLine2": "konten UGC kamu.",
  "hero.subhead":
    "Jadwalkan video ke Instagram, TikTok, YouTube dan Facebook di semua akun kamu. Unggah sekali, tentukan waktunya, dan biarkan RippleUGC mengurus sisanya, bahkan saat kamu tidur.",
  "hero.cta": "Mulai trial gratis kamu",

  // ─── Logo bar ───────────────────────────────────────────────────────────
  "logos.heading": "Dipakai kreator dari brand-brand ini",

  // ─── Workflow strip ─────────────────────────────────────────────────────
  "workflow.eyebrow": "ALUR KERJA",
  "workflow.headingLead": "Kamu berkarya. Kami urus",
  "workflow.headingAccent": "sisanya.",
  "workflow.subhead":
    "RippleUGC mengotomatiskan setiap langkah alur kerja konten kamu kecuali bagian kreatifnya, jadi kamu bisa fokus ke yang penting.",
  "workflow.ofSix": "dari 6",
  "workflow.hrs": "jam",
  "workflow.automatedShort": "otomatis",
  "workflow.savedShort": "hemat / bln",
  "workflow.extraShort": "tambahan / bln",
  "workflow.maxNote":
    "Paket Max: {brands} brand × {perDay}/hari. Belum termasuk bonus views.",
  "workflow.stepsAutomated": "langkah diotomatiskan",
  "workflow.savedPerMonth": "hemat per bulan",
  "workflow.extraEarning": "potensi penghasilan tambahan/bln",
  "workflow.maxEarningsNote":
    "Penghasilan maksimal: {brands} brand × {perBrandPerDay} video/hari = {perDay}/hari. Unggah dan posting otomatis menghemat ~{minutes} menit/video. Kalau waktu itu dipakai syuting lagi, itu sekitar {extraVideos} video tambahan/bln dengan bayaran ${pay} per video. Belum termasuk bonus views.",
  "workflow.step.inspiration": "Cari Inspirasi",
  "workflow.step.filming": "Syuting",
  "workflow.step.editing": "Editing",
  "workflow.step.warmup": "Memanaskan Akun",
  "workflow.step.posting": "Posting",
  "workflow.step.payment": "Pantau Pembayaran",
  "workflow.postingNote": "Tidak memengaruhi views",
  "workflow.tagAutomated": "Otomatis",
  "workflow.tagYou": "Kamu",

  // ─── Solo 1: scheduling ─────────────────────────────────────────────────
  "scheduling.eyebrow": "PENJADWALAN",
  "scheduling.headingLead": "Jadwalkan sekali, tayang",
  "scheduling.headingAccent": "di mana saja",
  "scheduling.body":
    "Hubungkan semua akun Instagram, TikTok, YouTube dan Facebook kamu. Pilih video, tulis caption, tentukan waktunya, dan RippleUGC memposting otomatis ke setiap akun yang kamu pilih. Geser dan lepas di kalender untuk mengubah jadwal seketika. Postingan tayang lewat API resmi tiap platform, jadi posting otomatis",
  "scheduling.bodyEmphasis": "tidak pernah memengaruhi views atau jangkauan kamu",
  "scheduling.bullet1":
    "Posting otomatis tidak pernah memengaruhi views atau jangkauan kamu",
  "scheduling.bullet2": "Posting ke banyak akun sekaligus",
  "scheduling.bullet3": "Kalender visual dengan tampilan bulan, minggu, dan hari",
  "scheduling.bullet4": "Geser dan lepas untuk mengubah jadwal postingan",
  "scheduling.bullet5": "Percobaan ulang otomatis saat ada kegagalan sementara",
  "scheduling.mock.newPost": "Postingan Baru",
  "scheduling.mock.caption": "Caption",
  "scheduling.mock.captionHint":
    "Ini akan dipasang sebagai caption di Instagram, TikTok, YouTube & Facebook",
  "scheduling.mock.captionPlaceholder": "Tulis caption yang menarik...",
  "scheduling.mock.script": "Naskah",
  "scheduling.mock.scriptHint":
    "Catatan pribadi saja, tidak ikut terkirim saat posting",
  "scheduling.mock.scriptPlaceholder": "Poin bicara kamu, catatan naskah...",
  "scheduling.mock.hashtags": "# Hashtag",
  "scheduling.mock.hashtagsHint": "Ditambahkan ke deskripsi saat posting",
  "scheduling.mock.video": "Video",
  "scheduling.mock.file": "Berkas",
  "scheduling.mock.uploadCta": "Klik atau seret untuk mengunggah",
  "scheduling.mock.uploadFormats": "MP4, MOV, WebM sampai 500MB",
  "scheduling.mock.schedule": "Jadwal",
  "scheduling.mock.scheduleValue": "1 Apr 2026 pukul 09.00",
  "scheduling.mock.accounts": "Akun",
  "scheduling.mock.submit": "Kirim untuk Disetujui",
  "scheduling.mock.schedulePost": "Jadwalkan Postingan",

  // ─── Solo 2: earnings ───────────────────────────────────────────────────
  "earningsSection.eyebrow": "PENGHASILAN",
  "earningsSection.headingLead": "Lacak",
  "earningsSection.headingAccent": "setiap",
  "earningsSection.headingTail": "dolar yang kamu hasilkan",
  "earningsSection.subhead":
    "Lihat persis berapa yang sudah kamu hasilkan: per video, per kerja sama UGC, per bulan. RippleUGC menghitung otomatis bayaran pokok plus bonus dari views, jadi kamu selalu tahu berapa hakmu.",
  "earningsSection.mock.title": "Keuangan",
  "earningsSection.mock.subtitle":
    "Lacak penghasilan kamu dari semua kerja sama UGC dan video.",
  "earningsSection.mock.exportCsv": "Ekspor CSV",
  "earningsSection.mock.totalEarned": "Total Penghasilan",
  "earningsSection.mock.thisMonth": "Bulan Ini",
  "earningsSection.mock.avgPerVideo": "Rata-rata per Video",
  "earningsSection.mock.totalVideos": "Total Video",
  "earningsSection.mock.chartTitle": "Penghasilan dari Waktu ke Waktu",
  "earningsSection.mock.week": "Minggu",
  "earningsSection.mock.month": "Bulan",
  "earningsSection.mock.year": "Tahun",
  "earningsSection.mock.basePay": "Bayaran Pokok",
  "earningsSection.mock.viewBonus": "Bonus Views",
  "earningsSection.mock.monthOct": "Okt",
  "earningsSection.mock.monthNov": "Nov",
  "earningsSection.mock.monthDec": "Des",
  "earningsSection.mock.monthJan": "Jan",
  "earningsSection.mock.monthFeb": "Feb",
  "earningsSection.mock.monthMar": "Mar",
  "earningsSection.mock.monthApr": "Apr",
  "earningsSection.bullet1": "Pantau bayaran pokok + bonus views per video",
  "earningsSection.bullet2":
    "Saring berdasarkan kerja sama UGC, periode waktu, atau platform",
  "earningsSection.bullet3": "Ekspor penghasilan kamu ke CSV kapan saja",

  // ─── Solo 3: dashboard ──────────────────────────────────────────────────
  "dashboard.eyebrow": "DASBOR",
  "dashboard.headingLead": "Lihat",
  "dashboard.headingAccent": "pusat kendali",
  "dashboard.headingTail": "kamu sekilas",
  "dashboard.subhead":
    "Lihat persis berapa postingan yang terjadwal, berapa yang sudah tayang hari ini, dan tandai kegagalan apa pun, semua dari satu dasbor. Statistik real-time, aktivitas terbaru, dan wawasan yang bisa langsung dipakai tanpa mengubek-ubek menu.",
  "dashboard.bullet1": "Jumlah postingan terjadwal, terbit, dan gagal",
  "dashboard.bullet2": "Aktivitas postingan terbaru dengan status langsung",
  "dashboard.bullet3":
    "Peringatan kegagalan seketika supaya tidak ada yang terlewat",
  "dashboard.mock.totalPosted": "Total Diposting",
  "dashboard.mock.scheduled": "Terjadwal",
  "dashboard.mock.totalViews": "Total Views",
  "dashboard.mock.earnings": "Penghasilan",
  "dashboard.mock.thisWeek": "Minggu Ini",
  "dashboard.mock.failed": "Gagal",

  // ─── Solo 4: Google Drive auto-schedule ─────────────────────────────────
  "drive.eyebrow": "JADWAL OTOMATIS",
  "drive.headingLine1": "Taruh video di Drive,",
  "drive.headingLine2Lead": "kami urus",
  "drive.headingLine2Accent": "sisanya",
  "drive.subhead":
    "Hubungkan satu folder Google Drive ke kerja sama UGC mana pun. Setiap kali kamu menambah video baru, RippleUGC mendeteksinya otomatis, mengunggahnya, dan menjadwalkannya ke semua akun kamu, dengan jarak waktu cerdas sesuai target posting harian kamu.",
  "drive.bullet1": "Mendeteksi video baru otomatis setiap 2 menit",
  "drive.bullet2": "Penjadwalan cerdas sesuai target posting harian kamu",
  "drive.bullet3":
    "Memakai nama berkas sebagai caption + hashtag bawaan kerja sama UGC",
  "drive.bullet4": "Mendukung folder Google Drive pribadi maupun bersama",
  "drive.mock.connected": "Terhubung",
  "drive.mock.slot": "{time} · Terjadwal otomatis",

  // ─── And more (carousel) ────────────────────────────────────────────────
  "more.eyebrow": "DAN LEBIH BANYAK LAGI",
  "more.headingLead": "Semua hal",
  "more.headingAccent": "lain",
  "more.headingTail": "yang kamu butuhkan",
  "more.subhead": "Alat ampuh yang melengkapi alur kerja konten kamu.",

  "more.calendar.title": "Kalender Konten Visual",
  "more.calendar.desc":
    "Lihat seluruh jadwal konten kamu sekilas. Tampilan bulan, minggu, atau hari. Geser dan lepas untuk mengubah jadwal.",
  "more.calendar.placeholder":
    "Kalender konten visual dengan tampilan bulan yang menunjukkan postingan Instagram dan TikTok terjadwal",
  "more.calendar.monthLabel": "April 2026",
  "more.calendar.week": "Minggu",
  "more.calendar.month": "Bulan",

  "more.scraper.title": "Scraper Inspirasi Video",
  "more.scraper.desc":
    "Telusuri akun kompetitor untuk melihat apa yang lagi viral. Jumlah views, suka, interaksi. Temukan yang berhasil.",
  "more.scraper.placeholder":
    "Scraper inspirasi video yang menampilkan video TikTok dan Instagram kompetitor lengkap dengan jumlah views dan interaksi",
  "more.scraper.trending": "Video Sedang Tren",

  "more.library.title": "Pustaka Video Awan",
  "more.library.desc":
    "Unggah sekali, pakai selamanya. Semua video kamu tersimpan aman, siap dijadwalkan ke akun mana pun.",
  "more.library.placeholder":
    "Pustaka video awan berisi video UGC terunggah yang siap dijadwalkan ke akun sosial",
  "more.library.yourVideos": "Video Kamu",
  "more.library.fileCount": "{count} berkas",

  "more.batch.title": "Unggah Massal dari Google Drive",
  "more.batch.desc":
    "Tempel tautan folder Drive, pindai semua video, dan jadwalkan sekaligus dengan waktu yang otomatis berjarak.",
  "more.batch.placeholder":
    "Unggah video secara massal dari Google Drive dengan waktu jadwal yang otomatis berjarak",
  "more.batch.mockTitle": "Unggah Massal",
  "more.batch.uploadCta": "Unggah & Jadwalkan ({count})",

  "more.inspiration.title": "Pustaka Inspirasi & Agen Riset",
  "more.inspiration.desc":
    "Simpan video yang sedang tren ke pustaka kamu dan tanya agen riset AI apa yang sedang berhasil: format, hook, dan niche pemenang yang diambil dari kreator sungguhan.",
  "more.inspiration.placeholder":
    "Pustaka inspirasi berisi video tren tersimpan dengan agen riset AI yang menjawab apa yang sedang berhasil",
  "more.inspiration.aiBadge": "AI",
  "more.inspiration.agent": "Agen riset",
  "more.inspiration.views": "{count} views",
  "more.inspiration.quote":
    "Hook di 2 detik pertama plus caption berupa pertanyaan paling banyak menghasilkan simpanan di niche kamu saat ini.",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.headingLead": "Sebenarnya berapa yang kamu",
  "pricing.headingAccent": "hasilkan",
  "pricing.flowSubhead":
    "Empat pertanyaan soal video, bayaran, dan jam kerja kamu. Tanpa daftar, tanpa bacaan panjang dulu.",
  "pricing.costEyebrow": "Dan berapa biayanya",
  "pricing.lockedHeading": "Selesaikan empat pertanyaannya untuk melihatnya.",
  "pricing.lockedCta": "Bawa aku ke pertanyaannya",
  "pricing.monthly": "Bulanan",
  "pricing.yearly": "Tahunan",
  "pricing.saveUpTo": "hemat sampai {percent}%",
  "pricing.toggleAria": "Ubah ke penagihan tahunan",
  "pricing.trialCtaMax": "Mulai uji coba gratismu",
  "pricing.trialNoCard": "Tanpa perlu kartu.",
  "pricing.trialFinePrint":
    "Gratis selama {days} hari. Batalkan kapan saja.",
  "pricing.badgeMostPopular": "PALING POPULER",
  "pricing.badgePowerCreator": "KREATOR SERIUS",
  "pricing.ugcVideos": "video UGC",
  "pricing.perMonthUnit": "/bln",
  "pricing.perMonth": "${price}/bln",
  "pricing.yearlyBilling": "${total}/tahun ditagih setahun sekali · diskon {percent}%",
  "pricing.billedMonthly": "Ditagih bulanan",
  "pricing.priceExplainer": "bayaran dari {count} video, bukan batas jumlah video",
  "pricing.choose": "Pilih {plan}",

  // ─── Final CTA ──────────────────────────────────────────────────────────
  "finalCta.headingLead": "Siap berhenti posting secara",
  "finalCta.headingAccent": "manual",
  "finalCta.subhead":
    "Gabung dengan para kreator yang mengotomatiskan alur konten UGC mereka bersama RippleUGC.",
  "finalCta.button": "Mulai gratis",
  "finalCta.fineprint": "Tanpa kartu kredit · Batalkan kapan saja",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "Otomatiskan alur kerja konten UGC kamu.",
  "footer.product": "Produk",
  "footer.features": "Fitur",
  "footer.pricing": "Harga",
  "footer.howItWorks": "Cara Kerja",
  "footer.company": "Perusahaan",
  "footer.contact": "Kontak",
  "footer.legal": "Hukum",
  "footer.privacy": "Kebijakan Privasi",
  "footer.terms": "Ketentuan Layanan",
  "footer.copyright": "© {year} RippleUGC. Seluruh hak cipta dilindungi.",

  // ─── Contact sales modal ────────────────────────────────────────────────
  "contact.title": "Hubungi Tim Sales",
  "contact.sent": "Pesan terkirim!",
  "contact.sentBody": "Kami akan segera menghubungi kamu kembali.",
  "contact.close": "Tutup",
  "contact.name": "Nama",
  "contact.namePlaceholder": "Nama kamu",
  "contact.email": "Email",
  "contact.emailPlaceholder": "kamu@perusahaan.com",
  "contact.company": "Perusahaan",
  "contact.companyPlaceholder": "Nama perusahaan kamu",
  "contact.message": "Pesan",
  "contact.messagePlaceholder": "Ceritakan apa yang kamu butuhkan...",
  "contact.error": "Ada yang tidak beres. Silakan coba lagi.",
  "contact.sending": "Mengirim...",
  "contact.send": "Kirim Pesan",

  // ═══ THE INTERACTIVE DEMO (fragment ./demo) ═════════════════════════════
  "demo.chrome.logoAlt": "Logo RippleUGC",
  "demo.money": "${amount}",
  "demo.range.7d": "7h",
  "demo.range.30d": "30h",
  "demo.range.90d": "90h",
  "demo.filter.all": "Semua",
  "demo.scheduledCount": "{count} terjadwal",
  "demo.status.published": "terbit",
  "demo.status.scheduled": "terjadwal",
  "demo.status.failed": "gagal",
  "demo.status.scheduledBadge": "Terjadwal",

  "demo.tab.dashboard": "Dasbor",
  "demo.tab.deals": "Kerja Sama UGC",
  "demo.tab.planner": "Posting Otomatis",
  "demo.tab.calendar": "Kalender",
  "demo.tab.inspiration": "Inspirasi",
  "demo.tab.editing": "Pengeditan",
  "demo.tab.analytics": "Analitik",
  "demo.tab.finances": "Keuangan",

  "demo.day.mon": "Sen",
  "demo.day.tue": "Sel",
  "demo.day.wed": "Rab",
  "demo.day.thu": "Kam",
  "demo.day.fri": "Jum",
  "demo.day.sat": "Sab",
  "demo.day.sun": "Min",

  "demo.dealName.summerSkincare": "Skincare Musim Panas",
  "demo.dealName.morningRoutine": "Rutinitas Pagi",
  "demo.dealName.productReviews": "Ulasan Produk",
  "demo.dealName.dateNightLooks": "Gaya Malam Kencan",
  "demo.dealName.dateNight": "Malam Kencan",

  "demo.post.morningRoutineGrwm": "GRWM rutinitas pagi #skincare",
  "demo.post.newSerumReview": "Ulasan serum baru ✨",
  "demo.post.dateNightHaul": "Haul outfit malam kencan",
  "demo.post.productComparison": "Video perbandingan produk",

  "demo.dashboard.greeting": "Selamat pagi, {name}",
  "demo.dashboard.subtitle": "Ini ringkasan performa konten kamu.",
  "demo.dashboard.action.createPost": "Buat Postingan",
  "demo.dashboard.action.createPost.sub": "Jadwalkan konten baru",
  "demo.dashboard.action.deals": "Kerja Sama UGC",
  "demo.dashboard.action.deals.sub": "Kelola kerja sama UGC",
  "demo.dashboard.action.accounts": "Akun",
  "demo.dashboard.action.accounts.sub": "Hubungkan akun sosial",
  "demo.dashboard.stat.posted": "Diposting",
  "demo.dashboard.stat.scheduled": "Terjadwal",
  "demo.dashboard.stat.thisWeek": "Minggu Ini",
  "demo.dashboard.stat.videos": "Video",
  "demo.dashboard.stat.earnings": "Penghasilan",
  "demo.dashboard.stat.failed": "Gagal",
  "demo.dashboard.viewsByDeal": "Views per Kerja Sama UGC",
  "demo.dashboard.engagement": "Interaksi",
  "demo.dashboard.engagement.views": "Views",
  "demo.dashboard.engagement.likes": "Suka",
  "demo.dashboard.engagement.comments": "Komentar",
  "demo.dashboard.engagement.earnings": "Penghasilan",
  "demo.dashboard.viewsByPlatform": "Views per Platform",
  "demo.dashboard.recentActivity": "Aktivitas Terbaru",
  "demo.dashboard.time.hoursAgo": "{count} jam lalu",
  "demo.dashboard.time.tomorrowAt": "Besok {time}",

  "demo.deals.subtitle": "Pantau postingan kamu dan kelola kerja sama UGC kamu.",
  "demo.deals.new": "Kerja Sama UGC Baru",
  "demo.deals.used": "{used}/{limit} kerja sama UGC terpakai",
  "demo.deals.stat.totalVideos": "Total Video",
  "demo.deals.stat.published": "Terbit",
  "demo.deals.postActivity": "Aktivitas Postingan",
  "demo.deals.yours": "Kerja Sama UGC Kamu",

  "demo.inspiration.subtitle":
    "Kreator yang sedang tren, format, dan agen riset AI untuk niche kamu.",
  "demo.inspiration.agent": "Agen riset",
  "demo.inspiration.agentQuery": '"Apa yang lagi tren di skincare minggu ini?"',
  "demo.inspiration.trendingFormats": "Format yang sedang tren",
  "demo.inspiration.format.grwm": "GRWM",
  "demo.inspiration.format.unboxing": "Unboxing",
  "demo.inspiration.format.dayInMyLife": "Sehari dalam hidupku",
  "demo.inspiration.format.productReview": "Ulasan produk",
  "demo.inspiration.popular": "Populer di niche kamu",
  "demo.inspiration.niche.skincare": "Skincare",
  "demo.inspiration.niche.beauty": "Kecantikan",
  "demo.inspiration.niche.fashion": "Fashion",

  "demo.planner.subtitle":
    "Rencanakan kalender konten kamu dan jadwalkan video ke semua platform.",
  "demo.planner.videosToday": "Video hari ini",
  "demo.planner.performance": "Performa",
  "demo.planner.publishedThisWeek": "{count} terbit minggu ini",
  "demo.planner.dealColumn": "Kerja Sama UGC",
  "demo.planner.done": "selesai",
  "demo.planner.sched": "jadwal",

  "demo.calendar.subtitle": "Lihat dan kelola jadwal posting kamu.",
  "demo.calendar.view.month": "Bulan",
  "demo.calendar.view.week": "Minggu",
  "demo.calendar.view.day": "Hari",
  "demo.calendar.monthLabel": "April 2026",
  "demo.calendar.upcoming": "Postingan Berikutnya",
  "demo.calendar.upcoming.one.date": "5 Apr, 09.00",
  "demo.calendar.upcoming.one.desc": "GRWM rutinitas pagi",
  "demo.calendar.upcoming.two.date": "5 Apr, 12.00",
  "demo.calendar.upcoming.two.desc": "Reel ulasan serum",
  "demo.calendar.upcoming.three.date": "7 Apr, 10.00",

  "demo.editing.subtitle": "Kirim rekaman mentah, terima postingan siap tayang.",
  "demo.editing.newRequest": "Permintaan Baru",
  "demo.editing.stat.credits": "Kredit",
  "demo.editing.stat.openRequests": "Permintaan Terbuka",
  "demo.editing.stat.delivered": "Terkirim",
  "demo.editing.yourRequests": "Permintaan Kamu",
  "demo.editing.request.one": "Skincare Musim Panas: hasil edit GRWM",
  "demo.editing.request.two": "Rutinitas Pagi: varian hook",
  "demo.editing.request.three": "Malam Kencan: perbaikan caption",
  "demo.editing.status.delivered": "Terkirim",
  "demo.editing.status.inProgress": "Sedang dikerjakan",
  "demo.editing.status.awaitingCredits": "Menunggu kredit",

  "demo.finances.subtitle":
    "Lacak penghasilan kamu dari semua kerja sama UGC.",
  "demo.finances.refreshViews": "Perbarui Views",
  "demo.finances.exportCsv": "Ekspor CSV",
  "demo.finances.stat.totalEarned": "Total Penghasilan",
  "demo.finances.stat.thisMonth": "Bulan Ini",
  "demo.finances.stat.avgPerVideo": "Rata-rata per Video",
  "demo.finances.earningsOverTime": "Penghasilan dari Waktu ke Waktu",
  "demo.finances.filter.allDeals": "Semua Kerja Sama UGC",
  "demo.finances.filter.allTime": "Sepanjang Waktu",
  "demo.finances.filter.mostRecent": "Terbaru",
  "demo.finances.recentEarnings": "Penghasilan Terbaru",

  "demo.reel.views": "{count} views",
  "demo.reel.morningRoutine": "Rutinitas Pagi",
  "demo.reel.grwmDateNight": "GRWM Malam Kencan",
  "demo.reel.productReview": "Ulasan Produk",
  "demo.reel.dayInMyLife": "Sehari dalam Hidupku",
  "demo.reel.skincareHaul": "Haul Skincare",
  "demo.reel.studyWithMe": "Belajar Bareng",
  "demo.reel.outfitInspo": "Inspirasi Outfit",
  "demo.reel.cookingHack": "Trik Masak",
  "demo.reel.apartmentTour": "Tur Apartemen",
  "demo.reel.getReady": "Siap-Siap",
  "demo.reel.workoutVlog": "Vlog Olahraga",
  "demo.reel.unboxing": "Unboxing",
  "demo.reel.dateNight": "Malam Kencan",
  "demo.reel.haulVideo": "Video Haul",
  "demo.reel.roomTour": "Tur Kamar",
  "demo.reel.mealPrep": "Siapkan Bekal",

  // ═══ THE PRICING FLOW (fragment ./pricing) ══════════════════════════════
  "flow.step": "Langkah {n} dari {total}",

  "flow.question.volume": "Berapa video yang kamu buat dalam sehari?",
  "flow.hint.volume": "Dari semua brand yang kamu kerjakan.",
  "flow.question.pay": "Berapa bayaran pokok kamu per video?",
  "flow.hint.pay":
    "Tarif tetap yang dibayar brand untuk satu video, sebelum bonus apa pun.",
  "flow.question.time": "Berapa lama satu video benar-benar memakan waktu kamu?",
  "flow.hint.time": "Menit di tiap langkah, dari awal sampai selesai.",

  "flow.leg.ideate": "Cari idenya",
  "flow.leg.film": "Syuting videonya",
  "flow.leg.edit": "Edit videonya",
  "flow.leg.post": "Posting videonya",

  "flow.field.videosPerDay": "Video per hari",
  "flow.field.videosPerDay.suffix": "= {count} sebulan",
  "flow.field.basePay": "Bayaran pokok per video",
  "flow.field.minutes.suffix": "mnt",

  "flow.reveal.heading": "Ini gambaran sebulan kamu.",
  "flow.reveal.summary":
    "{videos} video dalam {days} hari, dengan bayaran pokok {pay} per video.",

  "flow.earn.label": "Penghasilan kamu sekarang",
  "flow.earn.footnote": "untuk {hours} jam kerja: {minutes} menit per video",

  "flow.capability.edit": "Edit otomatis",
  "flow.capability.post": "Posting otomatis",
  "flow.capability.warmup": "Pemanasan akun otomatis",
  "flow.capability.ideate": "Pencarian ide",
  "flow.capability.saved": "−{minutes} mnt",
  "flow.capability.warmupSaved": "−{minutes} mnt / akun",

  "flow.filming":
    "Syuting tetap urusan kamu: {minutes} menit per video. Memanaskan satu akun secara manual makan waktu sekitar {warmup} menit; Ripple yang mengerjakannya, jadi waktu itu tidak pernah kamu keluarkan.",

  "flow.stat.hoursBack": "jam kembali / bulan",
  "flow.stat.moreVideos": "video tambahan yang bisa kamu buat",
  "flow.stat.allIn": "sebulan, semuanya",

  "flow.reconciliation":
    "{today} jam → {withRipple} jam. {saved} jam yang kembali dihitung dengan ritme kamu hari ini, {minutesToday} menit per video, bukan {minutesWithRipple} menit yang disisakan Ripple. Kamu tetap butuh kampanye untuk mengisinya.",
  "flow.stage.label": "Hitung berapa yang bisa kamu dapat",
  "flow.progress": "Pertanyaan {n} dari {total}: {question}",
  "flow.progressResult": "Hasil kamu",
  "flow.other": "Lainnya",
  "flow.otherLabel": "Menit",

  "flow.question.ideate": "Cari idenya.",
  "flow.hint.ideate": "Menyusun konsep, hook, dan naskahnya.",
  "flow.question.film": "Syuting videonya.",
  "flow.hint.film": "Kamera menyala, kamera mati.",
  "flow.question.edit": "Edit videonya.",
  "flow.hint.edit": "Potongan, teks, suara, ekspor.",
  "flow.question.post": "Posting videonya.",
  "flow.hint.post":
    "Mengunggah, menulis caption, dan menjadwalkan di setiap platform.",

  "flow.graphic.filmStays": "tetap urusan kamu",

  // ── Bab paket, dan rekomendasi yang lahir darinya ───────────────────────
  "flow.question.plan": "Kamu mau Ripple mengerjakan apa untuk kamu?",
  "flow.question.posted":
    "Berapa video sebulan yang mau diposting untuk kamu?",
  "flow.hint.posted": "Semua brand, semua platform, dijumlahkan.",
  "flow.question.edited": "Berapa di antaranya yang mau diedit untuk kamu?",
  "flow.hint.edited":
    "Potongan, teks, suara, ekspor. Diserahkan ke kami, bukan kamu yang mengerjakan.",
  "flow.question.boosted":
    "Berapa yang mau dipanaskan lalu diposting untuk kamu?",
  "flow.hint.boosted":
    "Tim kami memanaskan akun kamu di ponsel sungguhan, lalu memposting untuk kamu.",
  "flow.question.deals": "Berapa deal UGC yang kamu jalankan sekaligus?",
  "flow.hint.deals": "Brand yang sedang terikat kontrak dengan kamu sekarang.",
  "flow.field.videos.suffix": "video sebulan",
  "flow.field.exact": "Jumlah pasti",

  "flow.plan.heading": "Paket yang pas untuk sebulan kamu",
  "flow.plan.pick": "{plan} pilihannya.",
  "flow.plan.needPosts": "{posts} posting sebulan, {perDay} sehari",
  "flow.plan.needEdits": "{edits} diedit untuk kamu",
  "flow.plan.needBoosted": "{boosted} di-boost, tersebar di {deals} deal boosted",
  "flow.plan.needDeals": "{deals} deal UGC",
  "flow.plan.needCredits": "{credits} kredit sebulan",
  "flow.plan.col.deals": "Deal UGC",
  "flow.plan.col.posts": "Posting sehari",
  "flow.plan.col.boosted": "Deal boosted",
  "flow.plan.col.editing": "Editing untuk kamu",
  "flow.plan.col.credits": "Kredit termasuk",
  "flow.plan.unlimited": "Tanpa batas",
  "flow.plan.none": "Tidak ada di paket ini",
  "flow.plan.yes": "Termasuk",
  "flow.plan.recommended": "Direkomendasikan",
  "flow.plan.fits": "Cukup untuk sebulan kamu",
  "flow.plan.doesNotFit": "Tidak cukup untuk sebulan kamu",
  "flow.plan.topUp":
    "Kredit kamu kurang {short}. Top-up {pack} menambah {credits} dan itu sudah menutupinya.",
  "flow.plan.assumption":
    "Deal boosted dihitung dari porsi video kamu yang mau di-boost, dan tiap posting boosted dihargai di {platforms} platform.",

  "flow.reveal.withEyebrow": "Yang kamu hasilkan dengan Ripple, di {plan}",
  "flow.reveal.delta": "{amount} lebih setiap bulan",
  "flow.reveal.eyebrow": "Yang kamu hasilkan hari ini, sebelum Ripple",
  "flow.reveal.hoursLine":
    "Itu uang yang memang sudah kamu hasilkan, dan itu memakan {hours} jam kamu.",
  "flow.reveal.videosLine":
    "{videos} video dalam {days} hari, {minutes} menit per video.",
  "flow.reveal.impossibleDay":
    "Itu lebih dari satu hari kerja penuh dalam sehari. Coba cek lagi menitnya?",
  "flow.reveal.takes": "Ripple mengambil {saved} dari {total} menit itu.",
  "flow.reveal.savingsHeading": "Yang dihemat tiap paket untuk kamu",
  "flow.reveal.savingsRow": "{hours} jam hemat per bulan, senilai {amount}.",
  "flow.reveal.savingsWarmup":
    "Ditambah sekitar {minutes} menit pemanasan akun yang waktunya tidak pernah kamu keluarkan.",
  "flow.reveal.savingsTie":
    "Max menghasilkan sama seperti Pro sampai kamu posting lebih dari {posts} per hari. Di atas itu Pro sudah mentok dan Max terus jalan.",
  "flow.reveal.seePlans": "Lihat apa yang kamu dapat di tiap paket",


  "flow.back": "Kembali",
  "flow.next": "Lanjut",
  "flow.seeResult": "Lihat berapa yang kamu dapat",
  "flow.startOver": "Ulangi dari awal",

  "badge.cta": "Hasilkan sampai {amount}+/bln",
  "badge.why": "Kenapa {amount}+/bln?",
  "badge.assumption":
    "{plan}: {videosPerDay} video/hari × {minutesSaved} menit diotomatiskan × {days} hari = {hoursBack} jam kembali, dipakai lagi dengan {minutesPerVideo} menit per video dan bayaran pokok {basePay}.",
  "badge.bound.postingCap":
    "Dibatasi kuota posting paket ini. Perkiraan kasar; kamu tetap butuh kampanyenya.",
  "badge.bound.workingDay":
    "Dibatasi hari kerja 8 jam. Perkiraan kasar; kamu tetap butuh kampanyenya.",
  "badge.bound.brands":
    "Dibatasi jumlah brand yang dihitung. Perkiraan kasar; kamu tetap butuh kampanyenya.",
  "badge.personal.cta": "Kamu bisa dapat {amount}/bln di {plan}",
  "badge.personal.why": "Bagaimana kami sampai ke {amount} tambahan di {plan}",
  "badge.personal.today":
    "Kamu membuat {videosPerDay} video sehari, jadi {videosPerMonth} sebulan dalam {days} hari yang kami hitung. Dengan {basePay} per video, itu {monthlyBasePay} yang sudah kamu dapat sekarang, untuk {hours} jam kerja dengan {minutes} menit per video.",
  "badge.personal.automates":
    "{plan} mengambil {saved} dari {minutes} menit itu. Syuting tetap urusan kamu. Itu {hoursBack} jam per bulan yang kembali.",
  "badge.personal.reinvest":
    "Jam-jam itu kami hitung dengan ritme kamu hari ini, {minutes} menit per video, bukan {withRipple} menit yang disisakan Ripple. Itu {extraVideos} video tambahan, atau {extraEarnings}.",
  "badge.personal.noUplift":
    "Jam yang dihemat tidak punya tempat untuk dipakai di paket ini, jadi kami tidak menghitung video tambahan maupun penghasilan tambahan.",
  "badge.cap.none":
    "{plan} bisa memposting sampai {postsPerDay} per hari, {postsPerMonth} per bulan, dan kamu akan memakai {used}, jadi tidak ada yang dibatasi paket di sini.",
  "badge.cap.headroom":
    "{plan} bisa memposting sampai {postsPerDay} per hari. Kamu sudah memakai {used} di antaranya, jadi jam yang kembali hanya cukup untuk {allowed} video lagi, bukan {wanted} yang sebenarnya sempat kamu kerjakan.",
  "badge.cap.clipped":
    "{plan} memposting {postsPerDay} per hari dan kamu membuat {videosPerDay}. Kami hanya menghitung yang benar-benar akan tayang, dan tidak tersisa ruang untuk memposting apa pun dari waktu yang dihemat.",
  "badge.cap.missingLeg":
    "{plan} mengotomatiskan {saved} dari {minutes} menit kamu. Sisanya tetap kamu kerjakan, dan paket di atasnya juga mengambil editing dan pencarian ide.",
  "badge.personal.caveat":
    "Ini perkiraan kasar: kamu tetap butuh kampanye untuk mengisi jam-jam itu.",
  "badge.personal.warmup":
    "Pemanasan akun otomatis menghemat sekitar {minutes} menit per bulan lagi, dan itu belum dihitung di atas.",

  "plan.clip.postingCap":
    "{plan} memposting {postsPerDay} per hari. Kamu bilang {videosPerDay}, jadi {manual} per hari tetap manual.",
  "plan.clip.headroom":
    "{postsPerDay} per hari milik {plan} sudah penuh di {used}. Masih ada ruang untuk {allowed} lagi, bukan {wanted} yang sebenarnya sempat kamu kerjakan.",
  "plan.clip.missingLeg":
    "{plan} mengotomatiskan {saved} dari {minutes} menit kamu. Editing dan pencarian ide tetap kamu kerjakan.",
  "plan.clip.full":
    "Dengan {videosPerDay} per hari, {plan} sudah penuh. Waktu yang dihemat tidak punya tempat untuk dipakai.",
  "plan.clip.upgrade": "{plan} memposting {postsPerDay} per hari.",
  "plan.clip.ceiling": "Max adalah batas tertinggi kami, {postsPerDay} per hari.",
  "plan.sameAsPro":
    "Sama seperti Pro di volume ini. Max menambah {extraPosts} posting per hari untuk saat kamu melewatinya, dan memanaskan {maxAccounts} set akun dibanding {proAccounts} milik Pro.",


  "plan.tagline.lite":
    "Posting otomatis dan pustaka inspirasi lengkap. Tanpa kredit, tanpa UGC Deal boosted.",
  "plan.tagline.pro":
    "UGC Deal boosted, plus kredit untuk posting dan editing yang dikerjakan tim.",
  "plan.tagline.max":
    "Batas posting lewat API yang tidak bisa dibeli di Pro: 100 per hari.",

  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.
  "plan.inherit": "Semua yang ada di {plan}, plus:",

  "plan.included.lite.0": "{posts} unggahan video per hari",
  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.
  "plan.included.lite.1": "{deals} Kerja Sama UGC",
  "plan.included.lite.2":
    "Posting otomatis ke Instagram, TikTok, YouTube & Facebook",
  "plan.included.lite.3": "{refreshes} pembaruan views per hari",
  "plan.included.lite.4": "Impor massal dari Google Drive",
  "plan.included.lite.5": "Scraper inspirasi video",

  "plan.included.pro.0": "{posts} posting lewat API per hari, tanpa kredit",
  "plan.included.pro.1": "{deals} Kerja Sama UGC, boosted atau normal",
  "plan.included.pro.2":
    "{boosted} Kerja Sama UGC boosted termasuk, hingga {ceiling} dari {deals} boleh boosted",
  "plan.included.pro.3": "{refreshes} pembaruan views per hari",
  "plan.included.pro.4":
    "{credits} kredit sebulan untuk posting & editing premium",
  "plan.included.pro.5": "Impor massal dari Google Drive",
  "plan.included.pro.6": "Scraper inspirasi video",

  "plan.included.max.0": "{posts} posting lewat API per hari, tanpa kredit",
  "plan.included.max.1": "Kerja Sama UGC tanpa batas, boosted atau normal",
  "plan.included.max.2":
    "{boosted} Kerja Sama UGC boosted termasuk, tambah sebanyak yang kamu mau",
  "plan.included.max.3": "{refreshes} pembaruan views per hari",
  "plan.included.max.4":
    "{credits} kredit sebulan untuk posting & editing premium",
  "plan.included.max.5": "Impor massal dari Google Drive",
  "plan.included.max.6": "Scraper inspirasi video",
  "plan.included.max.7": "Agen riset AI",
  "plan.included.max.8":
    "Ruang perencanaan empat kali lipat: 120 slot terbuka per Kerja Sama UGC, bukan 30",

  "plan.notIncludedLite.0":
    "Editing video (auto-editing dan permintaan ke editor)",
  "plan.notIncludedLite.1":
    "UGC Deal boosted (dipanaskan & diposting untuk kamu)",

  "plan.railsSummary":
    "Posting otomatis gratis di semua paket, dan butuh akun yang sudah dipanaskan, karena fitur ini tidak memanaskan akun untuk kamu. Tim Ripple memanaskan akun kamu di HP sungguhan dan memposting untuk kamu. Kredit hanya untuk posting yang dikerjakan tim dan untuk editing.",

  "trial.limitSentence": "Trial kamu berakhir setelah {days} hari.",
  "trial.shortLabel": "Trial gratis {days} hari",
  "trial.includesSentence": "Akses penuh Max, tanpa kartu.",

  // ─── /editors (halaman rekrutmen editor) ────────────────────────────────
  "editors.nav.home": "Beranda Ripple",
  "editors.nav.forCreators": "Untuk kreator",
  "editors.nav.signIn": "Masuk",
  "editors.nav.apply": "Daftar",
  "editors.cta.apply": "Daftar jadi editor",
  "editors.hero.eyebrow": "Marketplace editor Ripple",
  "editors.hero.titleLine1": "Ambil pekerjaannya.",
  "editors.hero.titleLine2": "Edit. Dapat bayaran.",
  "editors.hero.body":
    "Para kreator Ripple mengirim footage short form yang butuh editor. Kamu memilih pekerjaan dari antrean langsung, mengirim hasilnya sebelum tenggat, dan mendapat kredit yang bisa dicairkan jadi dolar.",
  "editors.hero.seeNumbers": "Lihat angkanya",
  "editors.specs.heading": "Pekerjaannya, di atas kertas",
  "editors.specs.pay": "Bayaran per edit terkirim",
  "editors.specs.credit": "Satu kredit",
  "editors.specs.claims": "Klaim aktif, maksimal",
  "editors.specs.delivery": "Tenggat pengiriman",
  "editors.specs.deliveryValue": "{hours} DARI KLAIM",
  "editors.trace.label": "Antrean edit / jejak langsung",
  "editors.loop.idx": "01 / Alurnya",
  "editors.loop.title": "Empat langkah, tanpa rapat",
  "editors.loop.note":
    "Tidak perlu mengejar brief dan tidak perlu menagih klien. Antrean itulah seluruh hubungannya.",
  "editors.steps.apply.title": "Daftar sekali saja",
  "editors.steps.apply.body":
    "Daftar ke Ripple dan ajukan lamaran dari satu halaman. Setiap lamaran ditinjau orang, jadi persetujuannya manual, bukan instan.",
  "editors.steps.claim.title": "Ambil dari antrean",
  "editors.steps.claim.body":
    "Kreator mengirim footage yang butuh editor dan pekerjaannya masuk ke antrean bersama. Ambil yang cocok untukmu, hingga {max} sekaligus.",
  "editors.steps.deliver.title": "Kirim dalam {hours} jam",
  "editors.steps.deliver.body":
    "Waktu mulai berjalan saat kamu mengambil pekerjaan, bukan saat pekerjaan itu diposting. Tenggatnya langsung tercatat begitu kamu mengambilnya.",
  "editors.steps.balance.title": "Lihat saldonya bertambah",
  "editors.steps.balance.body":
    "Setiap edit yang terkirim menambah {credits} kredit ke saldo editormu, dan satu kredit sama dengan satu dolar.",
  "editors.money.idx": "02 / Uangnya",
  "editors.money.title": "Satu edit, dirinci",
  "editors.money.note":
    "Seluruh daftar harganya hanya empat baris, dan setiap angkanya adalah angka yang benar benar dijalankan sistem.",
  "editors.rate.heading": "Kartu tarif / per edit",
  "editors.rate.creatorPays": "Kreator membayar",
  "editors.rate.youEarn": "Kamu dapat",
  "editors.rate.rippleKeeps": "Ripple mengambil",
  "editors.rate.oneCredit": "1 kredit",
  "editors.rate.creditValue": "{value} USD",
  "editors.rate.withdrawal":
    "Kredit terkumpul di saldo editormu setiap kali kamu mengirim hasil. Saat butuh uang tunai, kamu mengajukan penarikan. Mengajukan bukan berarti uangnya langsung dikirim. Ripple membayar PayPal kamu secara manual, jadi tidak instan. Tidak ada pembayaran otomatis, tidak ada SLA. Minimalnya {minimum} kredit. Formulir pajak (W-9 di AS, W-8BEN di luar AS) harus sudah terkirim lebih dulu.",
  "editors.discipline.idx": "03 / Aturannya",
  "editors.discipline.title": "Antrean yang menjaga waktu",
  "editors.discipline.note":
    "Batas yang tegas itulah yang membuat pekerjaannya nyata: setiap pekerjaan di antrean sudah dibayar di muka, punya tenggat, dan bisa dikembalikan.",
  "editors.rules.claims.title": "Klaim aktif sekaligus",
  "editors.rules.claims.body":
    "Kirim satu dulu untuk mengambil yang berikutnya. Batas ini menjaga agar setiap pekerjaan yang diambil benar benar selesai.",
  "editors.rules.claimWindow.title": "Tenggat klaim",
  "editors.rules.claimWindow.body":
    "Pekerjaan yang tidak diambil siapa pun akan dibatalkan dan dananya dikembalikan ke kreator. Antrean tidak pernah tersumbat pekerjaan mati.",
  "editors.rules.delivery.title": "Tenggat pengiriman",
  "editors.rules.delivery.body":
    "Dihitung sejak kamu mengambilnya. Kalau lewat, pekerjaannya dilepas kembali ke antrean, jadi ambil yang sanggup kamu selesaikan.",
  "editors.rules.parity.title": "Kredit ke dolar",
  "editors.rules.parity.body":
    "Satu kredit sama dengan satu dolar AS. Tarif di pekerjaan itu sama dengan tarif di saldomu, tidak ada yang perlu ditebak.",
  "editors.closing.title": "Antreannya terbuka.",
  "editors.closing.alreadyApproved": "Sudah disetujui?",
  "editors.footer.wordmark": "Ripple / editor",
  "editors.footer.privacy": "Privasi",
  "editors.footer.terms": "Ketentuan",
} satisfies Namespace;
