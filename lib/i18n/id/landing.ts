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
  "nav.autoPosting": "Posting Otomatis",
  "nav.autoWarmup": "Pemanasan Otomatis",
  "nav.editing": "Editing",
  "nav.pricing": "Harga",
  "nav.forEditors": "Untuk Editor",
  "nav.signIn": "Masuk",
  "nav.getStarted": "Mulai Sekarang",
  "nav.toggleMenu": "Buka atau tutup menu navigasi",

  // ─── Hero ──────────────────────────────────────────────────────────────────
  "hero.heading": "10x alur kerja UGC kamu",
  "hero.paragraph":
    "Capek jadi budak UGC? Biar papa yang urus. Ripple bakal warmup akun kamu, posting ke semua platform, bahkan mengurus editing. Kalau kamu masih mengerjakan semua ini sendiri, ya sudah tamat *whip sounds*",
  "hero.cta": "Mulai trial gratis kamu",

  // ─── The word stack (the second section) ────────────────────────────────
  "wordStack.heading": "Empat hal yang dikerjakan Ripple sementara kamu syuting",
  "wordStack.editing": "editing",
  "wordStack.warmup": "warmup",
  "wordStack.posting": "posting",
  "wordStack.inspo": "inspo",
  "statement.heading": "Kamu urus syuting, sisanya kami…",
  "statement.l1": "kamu urus",
  "statement.accent": "syuting",
  "statement.l2": ", sisanya",
  "statement.l3": "kami…",

  // ─── The Hall of Fame (body is the owner's lorem-ipsum placeholder) ─────
  "hallOfFame.h1": "Dibuat untuk kreator UGC",
  "hallOfFame.h2": "oleh seorang",
  "hallOfFame.accent": "kreator UGC",
  "hallOfFame.body":
    "Yo, aku Eason. Aku sudah 4 bulan jadi kreator UGC, dan di awal aku harus berjuang keras untuk mengunggah video secara konsisten dan membuat video yang bagus. Aku tahu rasanya bergulat dengan alur kerja dan menghadapi semua masalah itu. Kalau di sebelah kiri kamu melihat gambarmu, itu sekadar penghormatan. Aku ingin menghormati kreator UGC yang berani menampilkan diri dan membuat video rage-bait yang liar itu lol.\n\nSampai sekarang aku mungkin sudah menghabiskan ribuan jam menyempurnakan alat ini supaya semudah dan seintuitif mungkin bagi kreator UGC untuk mengoptimalkan setiap bagian alur kerjanya. Banyak sekali hal yang kupikirkan untuk produk ini, dan aku ingin ini menjadi produk alur kerja kreator terbaik yang ada. Kalau kamu punya masukan apa pun, aku sangat menghargainya. Produk ini untukmu. Ini dedikasi dari semangatku untuk membantu kreator UGC. Silakan coba.",
  "hallOfFame.fieldLabel": "Potret kreator UGC yang digambar dengan partikel",
  "hallOfFame.fieldTag": "UGC Hall of Fame",

  // ─── The word stack's phone screens ─────────────────────────────────────
  "wordStack.scene.newPost": "Postingan baru",
  "wordStack.scene.post": "Posting",
  "wordStack.scene.posted": "Sudah diposting",
  "wordStack.scene.caption": "3 hari di Tulum, semua direkam pakai HP",
  "wordStack.scene.saved": "Tersimpan",
  // ─── The interludes: the owner's three paragraphs (see en/landing/page.ts) ──
  "wordStack.interlude.ideation.heading": "Ripple Ideasi",
  "wordStack.interlude.ideation.body": "Mau berhenti doomscrolling cuma buat cari ide? Ripple punya library format UGC viral, video, dan kreator yang di-refresh setiap hari dengan skrip yang dibuat otomatis, jadi gampang nemuin video viral buat deal UGC kamu, niche kamu, atau nyoba format yang beda.",
  "wordStack.interlude.editing.heading": "Ripple Auto Editing",
  "wordStack.interlude.editing.body": "Aku tahu kamu rebahan di kasur sambil ngedit video dan akhirnya makan waktu berjam-jam. Itu literally aku 4 bulan lalu. Kamu tahu kamu buang banyak banget waktu tapi tetap aja dilakuin. Ucapkan selamat tinggal sama itu. Ripple punya jaringan editor yang spesialis UGC. Tinggal kirim klip kamu, bahan lainnya, dan satu video referensi, dan mereka kirim hasilnya dalam 24 jam.",
  "wordStack.interlude.warmupPosting.heading": "Ripple Auto Warmup + Posting",
  "wordStack.interlude.warmupPosting.body": "Boleh aku tendang kamu? Oh.. nggak? Terus kenapa kamu biarin UGC ngelakuin itu ke kamu. Aku tahu kamu habisin banyak banget waktu buat warmup dan posting tiap hari. TikTok, Instagram, YouTube, dan sekarang Facebook jugaaa? Kenapa sih aku harus posting brainrot buat para boomer ini?? Pokoknya, Ripple adalah software pertama dan satu-satunya yang ngurus auto warmup dan posting dari phone farm buat UGC tanpa efek ke views, beda sama platform lain yang pakai API. Ini lebih aman dan performanya lebih bagus daripada posting lewat API, karena semuanya terjadi di ponsel fisik.",

  // ─── The brand ribbon (section three) ───────────────────────────────────
  "brandRibbon.label": "dipakai kreator di:",

  // ─── Pricing ────────────────────────────────────────────────────────────
  "pricing.costEyebrow": "Dan berapa biayanya",
  "pricing.trialCtaMax": "Mulai uji coba gratismu",
  "pricing.trialNoCard": "Tanpa perlu kartu.",
  "pricing.trialFinePrint":
    "Gratis selama {days} hari. Termasuk 5 video beserta pengeditan, pemanasan akun, dan posting.",
  "pricing.badgeMostPopular": "PALING POPULER",
  "pricing.badgePowerCreator": "KREATOR SERIUS",
  "pricing.perMonthUnit": "/bln",
  "pricing.yearlyBilling": "atau ${monthly}/bln ditagih tahunan, ${total} setahun, diskon {percent}%",
  "pricing.choose": "Pilih {plan}",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "footer.tagline": "Otomatiskan alur kerja konten UGC kamu.",
  "footer.product": "Produk",
  "footer.pricing": "Harga",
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
  "flow.question.edited":
    "Berapa video sebulan yang mau diedit untuk kamu?",
  "flow.hint.edited":
    "Potongan, teks, suara, ekspor. Diserahkan ke kami, bukan kamu yang mengerjakan.",
  "flow.question.boosted":
    "Berapa video sebulan yang mau dipanaskan lalu diposting untuk kamu?",
  "flow.hint.boosted":
    "Tim kami memanaskan akun kamu di ponsel sungguhan, lalu memposting untuk kamu.",
  "flow.question.deals": "Berapa deal UGC yang kamu jalankan sekaligus?",
  "flow.hint.deals": "Brand yang sedang terikat kontrak dengan kamu sekarang.",
  "flow.field.videos.suffix": "video sebulan",
  "flow.field.exact": "Jumlah pasti",

  "flow.plan.heading": "Paket yang pas untuk sebulan kamu",
  "flow.plan.pick": "{plan} pilihannya.",
  "flow.plan.why":
    "{plan} bisa posting sampai {posts} sehari, cukup untuk {videos} sehari yang dibawanya untuk kamu.",
  "flow.plan.whyMax":
    "Kamu akan posting lebih dari {proPosts} sehari, batas Pro, jadi Max.",
  "flow.plan.whyMaxDeals":
    "Kamu menjalankan {deals} deal UGC dan Pro berhenti di {proDeals}, jadi Max.",
  "flow.plan.whyMaxBoosted":
    "Kamu menjalankan {deals} boosted deal. Max sudah termasuk {maxIncluded}, Pro termasuk {proIncluded} dan menagih {credits} kredit sebulan untuk tiap tambahan, dari kredit yang sama yang membayar editing kamu.",
  "flow.plan.whyMaxCredits":
    "Bulan kamu butuh {needed} kredit dan Pro hanya termasuk {proIncluded}, jadi pilihannya Max.",
  "flow.plan.whyMaxEdits":
    "Pro cukup untuk bulan kamu, tapi Max membawa kamu ke {maxVideos} video sehari, bukan {proVideos}.",
  "flow.plan.fig.posts": "video sebulan",
  "flow.plan.fig.edited": "diedit untukmu",
  "flow.plan.fig.boosted": "boosted",
  "flow.plan.fig.deals": "deal",
  "flow.plan.fig.credits": "kredit",
  "flow.plan.col.deals": "Maks. deal UGC",
  "flow.plan.col.posts": "Posting sehari",
  "flow.plan.col.boosted": "Deal boosted yang termasuk",
  "flow.plan.col.editing": "Editing dikerjakan untuk kamu",
  "flow.plan.col.credits": "Kredit sebulan",
  "flow.plan.dealsRoom": "Muat {possible}, kamu jalankan {asked}",
  "flow.plan.creditsEdits": "Mengedit {edits} dari {asked} videomu",
  "flow.plan.creditsEditsPack":
    "Mengedit {edits} dari {asked} videomu, +{credits} dari paket",
  "flow.plan.unlimited": "Tanpa batas",
  "flow.plan.none": "Tidak ada di paket ini",
  "flow.plan.yes": "Termasuk",
  "flow.plan.boostedTipLabel": "Apa itu deal boosted?",
  "flow.plan.boostedTip":
    "Deal boosted adalah deal UGC yang dijalankan Ripple untuk kamu: tim kami memanaskan akun kamu di ponsel asli dan memposting videomu, jadi kamu cukup syuting. Editing terpisah — ikut di Pro dan Max, bukan di boost.",
  // 2026-09-04, owner: "next to the credits have an i that breaks down how
  // many videos those credits will get you". Every {token} is derived by
  // lib/pricing/credit-breakdown.ts; no percent, because pack prices live in
  // Stripe. See en/landing/pricing.ts.
  "flow.plan.creditsTipLabel": "Kredit kamu bisa apa",
  "flow.plan.creditsTip.full":
    "{full} video diedit, dihangatkan dan diposting ke {platforms} platform",
  "flow.plan.creditsTip.boostOnly":
    "{boostOnly} video dihangatkan dan diposting, tanpa editing",
  "flow.plan.creditsTip.free":
    "Posting biasa gratis, sampai {posts} sehari",
  "flow.plan.recommended": "Direkomendasikan",
  "flow.plan.fits": "Cukup untuk sebulan kamu",
  "flow.plan.doesNotFit": "Tidak cukup untuk sebulan kamu",
  "flow.plan.boostedHeading":
    "Apa itu boosted deal",
  "flow.plan.boosted.what":
    "Tim kami menghangatkan HP asli lalu menayangkan video kamu di {platforms} platform sekaligus.",
  "flow.plan.boosted.notYours":
    "HP kami menghangatkan lalu menayangkan videomu di {platforms} platform, {credits} kredit per video. Untuk sekarang kamu tidak memilihnya.",
  "flow.plan.boosted.yours": "{boosted} boosted sebulan, {credits} kredit",
  "flow.plan.creditsHeading":
    "Kredit dipakai untuk apa",
  "flow.plan.credits.edits":
    "Di {plan} kreditmu mengedit {covered} videomu sebulan.",
  "flow.plan.credits.editsPack":
    "Di {plan} kreditmu mengedit {covered} videomu sebulan, dan paket {credits} kredit menutup sisanya.",
  "flow.plan.credits.packs":
    "Butuh lagi? Paket kredit makin besar, makin murah per kreditnya.",

  "flow.plan.credits.nothing":
    "Bulanmu tidak memakai kredit. Posting biasa gratis.",
  "flow.reveal.withEyebrow": "Yang kamu hasilkan dengan Ripple, di {plan}",
  "flow.reveal.delta": "{amount} lebih setiap bulan",
  "flow.reveal.eyebrow": "Yang kamu hasilkan hari ini, sebelum Ripple",
  "flow.reveal.impossibleDay":
    "Itu lebih dari satu hari kerja penuh dalam sehari. Coba cek lagi menitnya?",
  "flow.reveal.takes": "Ripple mengambil {saved} dari {total} menit itu.",
  "flow.reveal.savingsTie":
    "Untuk bulan yang kamu ceritakan, Max mengembalikan waktu yang sama seperti Pro. Pro berhenti di {posts} posting per hari; lewat itu kamu butuh Max.",
  "flow.plan.maxEdits":
    "Max mengedit {edits} video lebih banyak per bulan untukmu dibanding Pro.",
  "flow.plan.proEnough":
    "Max akan mengedit {edits} video lagi untukmu per bulan, tapi kamu tetap membuat {videos} per hari. Pro sudah cukup.",
  "flow.plan.noEditingTie":
    "Kamu tidak minta editing, jadi Pro dan Max mengembalikan waktu yang sama.",
  "flow.result.jump": "Hari ini, dan dengan Ripple",
  "flow.result.plan":
    "Paket kamu",
  "flow.result.cards": "Berapa biayanya",
  "flow.plan.vaHeading": "VA lawan Ripple",
  "flow.plan.va.other": "VA / API",
  "flow.plan.va.ripple": "Ripple",
  "flow.plan.va.row.post": "Per postingan",
  "flow.plan.va.other.post": "{rate} / platform",
  "flow.plan.va.ripple.post": "{rate} semua {platforms}",
  "flow.plan.va.row.month": "Bulan kamu",
  "flow.plan.va.row.vpn": "VPN drop",
  "flow.plan.va.other.vpn": "Shadowban",
  "flow.plan.va.ripple.vpn": "Aman",

  "flow.result.next.plan":
    "Paket mana yang pas",
  "flow.result.next.cards":
    "Lihat semua paket",
  "flow.jump.cap":
    "{cap} sehari adalah batas posting {plan}, dan kami tidak akan menjanjikan angka yang tidak bisa diposting paket mana pun.",
  "flow.plan.diagram.video":
    "Video kamu",
  "flow.plan.diagram.phones":
    "HP Ripple",
  "flow.plan.diagram.instagram":
    "Instagram",
  "flow.plan.diagram.tiktok":
    "TikTok",
  "flow.plan.diagram.youtube":
    "YouTube",
  "flow.plan.diagram.facebook":
    "Facebook",
  "flow.plan.diagram.perPlatform":
    "{credits} kredit",
  "flow.plan.diagram.perVideo":
    "{credits} kredit per video",
  "flow.plan.tile.edit":
    "Satu editan",
  "flow.plan.tile.editCost":
    "{credits} kredit per video",
  "flow.plan.tile.boost":
    "Satu boosted post",
  "flow.plan.tile.boostCost":
    "{credits} kredit per platform",
  "flow.plan.bar.edits":
    "{count} editan",
  "flow.plan.bar.boosted":
    "{count} video boosted",
  "flow.plan.bar.deals": "{count} deal boosted tambahan",
  "flow.plan.bar.left":
    "Sisa: {edits} editan lagi atau {boosted} video boosted lagi",
  "flow.plan.bar.topUp":
    "{credits} dari paket kredit",
  "flow.plan.bar.topUpVideos":
    "{credits} dari paket kredit, {videos} lagi per hari",
  "flow.plan.bar.included":
    "{credits} sudah termasuk",
  "flow.plan.freePosting":
    "Posting biasa gratis, sampai {posts} sehari.",
  "flow.jump.checkMinutes":
    "Cek lagi menitmu.",
  "flow.capacity.scenario": "Volume yang sama: {same}/bulan. Dengan {deals} Deal aktif ({videos} video/hari), jumlah video per Deal, bayaran, dan waktu per video tetap sama: skenario {scenario}/bulan. {limit}",
  "flow.capacity.proLimit": "Pro dibatasi hingga 5 Deal.",
  "flow.capacity.maxLimit": "Max tidak membatasi jumlah Deal; 10 Deal hanya ilustrasi, bukan jaminan.",
  "flow.jump.timeHeading":
    "Ke mana waktu satu video pergi",
  "flow.jump.leg.ideate":
    "Cari ide",
  "flow.jump.leg.film":
    "Syuting",
  "flow.jump.leg.edit":
    "Edit",
  "flow.jump.leg.post":
    "Warm-up dan posting",
  "flow.jump.minutes":
    "{minutes} mnt",
  "flow.jump.rowToday":
    "Sekarang",
  "flow.jump.rowPlan":
    "Dengan {plan}",
  "flow.jump.rippleDoes":
    "Ini dikerjakan Ripple",
  "flow.jump.timeSummary":
    "Sekarang satu video makan {today} menit. Di {plan} jadi {planMinutes}.",
  "flow.jump.videosHeading":
    "Video sehari",
  "flow.jump.capMark":
    "Dibatasi di {cap}",
  "flow.jump.hoursBack":
    "{hours} jam kembali sebulan.",
  "flow.jump.dealsHeading": "Deal UGC yang bisa kamu jalankan",
  "flow.jump.dealsMore": "Ada ruang untuk {count} lagi dengan {plan}, pada ritme kamu sendiri.",
  "flow.jump.dealsSame":
    "{plan} menampung deal yang sudah kamu jalankan, dengan ruang untuk posting lebih banyak di tiap deal.",
  "flow.jump.dealsNone":
    "Beri tahu jumlah deal kamu untuk melihat berapa lagi yang bisa kamu jalankan.",
  "flow.jump.dealsMoreTiles": "+{count} lagi",
  "flow.jump.editedOf": "{covered} dari {requested} diedit untuk kamu.",
  "flow.jump.editedNone":
    "Kamu tidak minta editing, jadi itu tetap punyamu. {plan} mengedit untukmu kapan pun kamu mau.",
  "flow.jump.asked": "{count} diminta",
  "flow.cards.lead":
    "{plan} yang kami pilih untuk sebulan kamu. Ini ketiganya.",
  "flow.cards.billedYearly":
    "Ditagih tahunan, ${total} setahun, hemat {percent}%",
  "flow.cards.monthly":
    "Bulanan",
  "flow.cards.yearly":
    "Tahunan",
  "flow.cards.intervalAria":
    "Tampilkan harga tahunan, bukan bulanan",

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


  // ⛳ THE INHERITANCE LINE (2026-09-03). Pro and Max stopped restating
  // the rows they inherit; `{plan}` is the SHORT plan name of the tier
  // below, which is the same word in every language. Mirrors
  // `plan.inherit` in lib/i18n/en/landing/pricing.ts.

  // ⛳ 2026-09-02: the TOTAL deal count and its BOOSTED slice are adjacent now
  // (owner: put the two next to each other), and LITE/PRO carry a real `{deals}`
  // number instead of "unlimited". Indices shifted; values follow en/landing/pricing.ts.





  // ── The plan cards (2026-09-04): the short lists. Owner: "It's so wordy.
  // No one wants to read all this." Mirrors PLAN_CARD_LINES via en/landing/pricing.ts.
  "plan.line.lite.0": "{posts} unggahan sehari",
  "plan.line.lite.1": "{deals} deal UGC",
  "plan.line.lite.2": "Instagram, TikTok, YouTube, Facebook",
  "plan.line.lite.3": "{refreshes} refresh tayangan sehari",
  "plan.line.lite.4": "Impor batch Google Drive",
  "plan.line.pro.0": "{posts} posting API sehari",
  "plan.line.pro.1": "{deals} deal UGC, {boosted} posting telepon Boosted termasuk",
  "plan.line.pro.2": "Editing video dikerjakan untukmu",
  "plan.line.pro.3": "{credits} kredit sebulan",
  "plan.line.pro.4": "Pustaka inspirasi",
  "plan.line.max.0": "{posts} posting API sehari",
  "plan.line.max.1": "Deal UGC tanpa batas, {boosted} posting telepon Boosted",
  "plan.line.max.2": "Editing video dikerjakan untukmu",
  "plan.line.max.3": "{credits} kredit sebulan",
  "plan.line.max.4": "Agen riset AI",
  "plan.not.lite.0": "Editing video",
  "plan.not.lite.1": "Posting telepon Boosted",
  "plan.not.pro.0": "Agen riset AI",
  "plan.getHeading": "Yang kamu dapat",
  "plan.notHeading": "Tidak termasuk",
  "plan.recommendedForYou": "Direkomendasikan untukmu",
  "plan.railsTipLabel": "Tentang posting dengan dan tanpa ponsel",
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
  // ─── Testimonials (the band between the still deep and the floor) ───────
  // The five quotes themselves are NOT here: a testimonial is a quotation and
  // is rendered lang="en". See lib/i18n/en/landing/testimonials.ts.
  "compare.heading": "VA dan scheduler lawan Ripple",
  "compare.row.post": "Satu video",
  "compare.row.edit": "Edit",
  "compare.row.warmup": "Warmup",
  "compare.row.vpn": "VPN drop",
  "compare.va.post": "Manual",
  "compare.va.edit": "Biaya tambahan",
  "compare.va.warmup": "Manual",
  "compare.va.vpn": "Risiko VPN",
  "compare.buffer.post": "Jadwal",
  "compare.repurpose.post": "Salin",
  "compare.ripple.post": "Satu post",
  "compare.no": "Tidak",
  "compare.yes": "Ya",
  "compare.buffer.vpn": "Risiko API",
  "compare.repurpose.vpn": "Risiko API",
  "compare.ripple.vpn": "Aman",
  "testimonials.heading": "Kreator yang jalan pakai Ripple",
  "testimonials.role": "Kreator UGC",
  "testimonials.readMore": "Baca selengkapnya",
  "testimonials.readLess": "Tampilkan lebih sedikit",
  // ─── FAQ (above the floor): see lib/i18n/en/landing/faq.ts ───────────
  "faq.eyebrow": "FAQ",
  "faq.heading": "Pertanyaan, terjawab.",
  "faq.lede": "Cara kerja posting, warmup, dan editing, serta biayanya. Untuk hal lain, gunakan Contact di bawah.",
  "faq.group.start": "Memulai",
  "faq.group.posting": "Posting dan warmup",
  "faq.group.editing": "Editing",
  "faq.group.plans": "Paket dan kredit",
  "faq.group.accounts": "Akun dan bantuan",
  "faq.start.what.q": "Apa itu Ripple?",
  "faq.start.what.a": "Ripple adalah alat workflow untuk kreator UGC. Kamu menjadwalkan video dan Ripple mempostingnya ke akunmu sendiri. Kamu mengirim klip mentah ke editor dan menerima video jadi. Kamu memantau views dan penghasilan di satu tempat.",
  "faq.start.platforms.q": "Ripple bisa posting ke platform apa saja?",
  "faq.start.platforms.a": "Instagram, TikTok, YouTube, dan Facebook. Kamu menghubungkan masing-masing di panel Accounts, lewat login milik platform itu sendiri.",
  "faq.posting.how.q": "Bagaimana cara kerja posting?",
  "faq.posting.how.a": "Unggah video, tulis caption, pilih akun dan waktunya. Ripple akan mempostingnya untukmu pada waktu itu. Posting normal ada di semua paket dan tidak pernah memakai kredit, sampai batas harian paketmu.",
  "faq.posting.warmup.q": "Bagaimana cara kerja warmup?",
  "faq.posting.warmup.a": "Warmup datang bersama boosted posting. Tim Ripple melakukan warmup akunmu di ponsel sungguhan dan memposting untukmu, jadi tidak ada yang perlu kamu jadwalkan atau publikasikan sendiri. Boosted UGC deal adalah deal yang berjalan dengan boosted posting. Pro sudah termasuk {proBoosted} boosted UGC deal dan Max {maxBoosted}. Posting normal tidak memakai warmup, jadi butuh akun yang sudah di-warmup.",
  "faq.editing.how.q": "Bagaimana cara kerja editing?",
  "faq.editing.how.a": "Lampirkan klip mentahmu ke sebuah postingan lalu kirim ke editor Ripple, atau ke editor yang ditugaskan untukmu. Kirim satu video, atau banyak sekaligus. Video jadi kembali ke postingan itu, dan revisi gratis tanpa batas. Editor Ripple memakai {editCredits} kredit per video, dipotong saat kamu mengirim job. Editor yang ditugaskan untukmu tidak memakai kredit.",
  "faq.editing.time.q": "Berapa lama satu edit?",
  "faq.editing.time.a": "Setelah seorang editor mengambil job-mu, video jadi kembali dalam {deliveryHours} jam. Kalau tidak ada editor yang mengambilnya dalam {claimHours} jam, job dibatalkan dan kreditmu kembali.",
  "faq.plans.price.q": "Berapa biaya Ripple?",
  "faq.plans.price.a": "Lite {lite} per bulan, Pro {pro}, dan Max {max}. Setiap paket sudah termasuk posting normal ke keempat platform. Pro dan Max menambahkan editing dan boosted posting. Tidak ada paket gratis.",
  "faq.plans.credits.q": "Apa itu kredit?",
  "faq.plans.credits.a": "Satu kredit sama dengan satu dolar AS. Kredit hanya untuk dua hal: editor Ripple, {editCredits} kredit per video, dan boosted posting, {boostedCredits} kredit untuk setiap platform tujuan video. Pro mendapat {proCredits} kredit per bulan dan Max {maxCredits}. Kredit tidak pernah kedaluwarsa. Lite tidak memiliki kredit.",
  "faq.plans.trial.q": "Apakah ada uji coba gratis?",
  "faq.plans.trial.a": "Ada. {days} hari akses Max penuh, tanpa kartu. Kamu mendapat kredit yang cukup untuk {posts} video yang diedit dan diposting dengan boosted posting. Setelah {days} hari selesai, kamu memilih paket untuk melanjutkan. Tidak ada tagihan otomatis.",
  "faq.plans.cancel.q": "Bisakah saya berhenti kapan saja?",
  "faq.plans.cancel.a": "Bisa. Buka Billing, tekan Cancel subscription, lalu konfirmasi di halaman Stripe yang terbuka. Kamu juga bisa mengganti atau menurunkan paket dari tempat yang sama.",
  "faq.accounts.safe.q": "Apakah akun saya aman?",
  "faq.accounts.safe.a": "Ripple tidak pernah meminta kata sandi media sosialmu. Kamu login di halaman milik tiap platform, jadi kata sandimu tidak pernah sampai ke kami. Token akses yang kami simpan dienkripsi dengan AES-256-GCM.",
  "faq.accounts.support.q": "Bagaimana cara mendapat bantuan?",
  "faq.accounts.support.a": "Setiap kreator mendapat channel Discord pribadi bersama tim Ripple. Halaman Support di aplikasi berisi jawaban cepat dan satu klik menuju channel itu. Belum daftar? Gunakan Contact di bawah.",
} satisfies Namespace;
