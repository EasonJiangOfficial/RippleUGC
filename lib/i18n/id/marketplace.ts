/**
 * INDONESIAN (id) — the `marketplace` namespace. Mirrors
 * lib/i18n/en/marketplace.ts key for key.
 *
 * ⚠️ MP4 and MOV in `deliver.formats` are CONTAINER FORMAT NAMES, not words.
 * They stay as they are in every locale; only the prose around them moves.
 *
 * ⚠️ THE `{pay}` TOKEN IN `issue.release.*` ARRIVES ALREADY FORMATTED, symbol
 * and all. It is passed through opaque; nothing here adds a symbol.
 *
 * ⚠️ NO PLURAL ENGINE. Indonesian does not mark plural on the noun, so a
 * `.one` / `.many` PAIR reads the same in both members. Both keys stay, because
 * the call site chooses by count and the English catalogue defines both.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Discord, PayPal, Instagram, TikTok, YouTube,
 * Drive, and every `data-testid` value. "Marketplace" is kept as-is: it is the
 * ordinary word in Indonesian product UI and the nav label has to stay short.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {
  sendCreditPrice: "Mengirim ke editor dikenai {credits} kredit. Perencanaan itu sendiri gratis.",
  sendCreditPriceOne: "Mengirim ke editor dikenai {credits} kredit. Perencanaan itu sendiri gratis.",
  "creatorRequest.back": "Kembali ke pengeditan",
  "creatorRequest.title": "Permintaan editor",
  "creatorRequest.loading": "Memuat permintaan Anda…",
  "creatorRequest.retry": "Coba lagi",
  "creatorRequest.notes": "Catatan asli Anda",
  "creatorRequest.reference": "Video referensi",
  "creatorRequest.referenceMissing": "Tautan referensi asli tidak tersedia.",
  "creatorRequest.referenceOpen": "Buka video referensi",
  "creatorRequest.finished": "Hasil edit",
  "creatorRequest.openFinished": "Buka hasil edit",
  "creatorRequest.deliveredVideos.one": "{count} video jadi telah dikirim",
  "creatorRequest.deliveredVideos.many": "{count} video jadi telah dikirim",
  "creatorRequest.finishedVideo": "Video jadi {count}",
  "creatorRequest.downloadVideo": "Unduh video {count}",
  "creatorRequest.previewDownload": "Pratinjau / unduh",
  "creatorRequest.viewPlanner": "Lihat di perencana",
  "creatorRequest.addPlanner": "Tambahkan ke perencana",
  "creatorRequest.deal": "UGC Deal untuk hasil edit Anda",
  "creatorRequest.chooseDeal": "Pilih UGC Deal",
  "creatorRequest.planner": "Buka di perencana",
  "creatorRequest.listError": "Permintaan editor lainnya tidak dapat dimuat.",
  "creatorRequest.listTitle": "Permintaan editor lainnya",
  "creatorRequest.listHelp": "Buka permintaan untuk melihat catatan asli dan hasil edit Anda.",
  "creatorRequest.listLimit": "Menampilkan 100 permintaan terbaru. Tautan permintaan lama tetap dapat membuka detailnya.",
  "creatorRequest.loadError": "Permintaan editor ini tidak dapat dimuat.",
  "creatorRequest.actionError": "Tindakan itu tidak dapat diselesaikan.",
  "creatorRequest.deliveryError": "Hasil edit tidak dapat dibuka.",
  "creatorRequest.AVAILABLE": "Menunggu editor",
  "creatorRequest.CLAIMED": "Editor sedang bekerja",
  "creatorRequest.DELIVERED": "Terkirim",
  "creatorRequest.TIMED_OUT_UNCLAIMED": "Dikembalikan: tidak ada yang mengambil",
  "creatorRequest.TIMED_OUT_UNDELIVERED": "Dikembalikan: editor tidak mengirim",
  "creatorRequest.WITHDRAWN": "Ditarik",
  "creatorRequest.CANCELLED": "Dibatalkan",

  "translation.label": "Diterjemahkan",
  "translation.viewOriginal": "Lihat teks asli",
  "translation.viewTranslation": "Lihat terjemahan",
  "translation.unavailable": "Menampilkan teks asli. Terjemahan tidak tersedia.",
  "translation.retry": "Coba terjemahkan lagi",

  // ── The board shell ──────────────────────────────────────────────────────
  "board.title": "Marketplace editing",
  "board.description":
    "Setiap permintaan di sini terbuka untuk semua editor dalam cakupan Anda. Editor pertama yang mengambil sebuah pekerjaan menjadi pemiliknya. Setelah itu unggah hasil edit final di sini untuk mengirimkannya.",
  "board.openJobs.title": "Pekerjaan terbuka",
  "board.openJobs.emptyTitle": "Belum ada pekerjaan terbuka saat ini",
  "board.openJobs.emptyText":
    "Permintaan baru muncul di sini begitu ada kreator yang mengirimnya, dan editor pertama yang mengambilnya menjadi pemiliknya.",
  "board.lapsed.title": "Hangus dalam 7 hari terakhir",
  "board.lapsed.subtitle":
    "Pekerjaan yang tidak diselesaikan pool. Ada dua hal berbeda yang terjadi di sini, dan keduanya bukan masalah yang sama.",

  // ── Q15 scope: where this editor may work, and who changes that ──────────
  "scope.none": "Tidak ada akses marketplace",
  "scope.global": "Mengedit untuk seluruh Ripple",
  "scope.brand": "Mengedit untuk brand Anda",
  "scope.inactive.title": "Anda belum masuk marketplace editing",
  "scope.inactive.body":
    "Akses marketplace diberikan oleh admin Ripple, bukan diminta dari sini. Pekerjaan editing per kreator yang sudah Anda pegang tidak terpengaruh. Hanya pool permintaan bersama yang dibatasi.",

  // ── The 6-job cap, always on screen ──────────────────────────────────────
  "capacity.count": "{active} dari {max} pekerjaan aktif",
  "capacity.atLimit":
    "Anda sudah di batas {max} pekerjaan aktif. Kirim satu untuk membebaskan slot: pekerjaan terbuka tetap ada di pool, tetapi editor lain bisa mengambilnya lebih dulu.",
  "capacity.headroom.one":
    "Anda masih bisa mengambil {remaining} pekerjaan lagi. Pekerjaan yang sudah dikirim tidak dihitung: begitu hasil edit Anda serahkan, slotnya bebas.",
  "capacity.headroom.many":
    "Anda masih bisa mengambil {remaining} pekerjaan lagi. Pekerjaan yang sudah dikirim tidak dihitung: begitu hasil edit Anda serahkan, slotnya bebas.",

  // ── The job heading and its creator byline ───────────────────────────────
  "request.untitled": "Permintaan edit tanpa judul",
  "request.anonymousCreator": "Seorang kreator Ripple",
  "request.ingredients.one": "{count} bahan",
  "request.ingredients.many": "{count} bahan",
  "request.ingredients.none": "tidak ada bahan terlampir",
  "request.finishedVideos.one": "{count} video jadi",
  "request.finishedVideos.many": "{count} video jadi",
  "request.ripplePayEstimate": "Untuk pekerjaan yang dibayar Ripple: {credits} kredit",
  "request.payEarned": "{credits} kredit diperoleh",

  // ── The reference video ──────────────────────────────────────────────────
  "reference.title": "Video referensi",
  "reference.titleForPlatform": "Video referensi {platform}",
  "reference.openAria": "Buka {title}",

  // ── The creator's post time ──────────────────────────────────────────────
  "schedule.none": "Belum ada waktu posting",
  "schedule.posts": "Tayang",
  "schedule.passed": "sudah lewat, posting ditahan",
  "schedule.beatThis": "kejar ini, bukan tenggatnya",
  "schedule.in": "dalam {duration}",

  // ── The pool card ────────────────────────────────────────────────────────
  "pool.reoffered": "Kembali ke pool: editor sebelumnya tidak mengirim",
  "job.openCta": "Tonton & baca brief",

  // ── Claiming, and its three outcomes ─────────────────────────────────────
  "claim.cta": "Ambil pekerjaan ini",
  "claim.busy": "Mengambil…",
  "claim.atLimitTitle": "Anda sudah di batas {max} pekerjaan aktif.",
  "claim.holding":
    "Anda memegang {active} dari {max} pekerjaan aktif. Kirim satu untuk bisa mengambil yang ini.",
  "claim.refusedCap":
    "Anda sudah di batas {max} pekerjaan aktif. Yang ini tetap di pool sampai Anda punya slot kosong.",
  "claim.lost": "Editor lain sudah mengambilnya lebih dulu.",
  "claim.failed": "Tidak bisa mengambil pekerjaan ini.",

  // ── /editor/queue's marketplace section ──────────────────────────────────
  "claimed.heading": "Pekerjaan marketplace",
  "claimed.deadlineNote":
    "Jika Anda melewati tenggat, kreator memilih: membuka kembali pekerjaan untuk editor lain, atau membatalkan dan menerima kembali kreditnya. Apa pun pilihannya, Anda tidak mendapat bayaran untuk pekerjaan itu.",
  "claimed.empty": "Anda belum mengambil pekerjaan marketplace mana pun.",
  "claimed.emptyLink": "Lihat pool terbuka",
  "claimed.handBack": "Kembalikan",
  "claimed.deliverCta": "Kirim hasil edit",

  // ── The brief, in the slide-out ──────────────────────────────────────────
  "slideout.untitled": "Permintaan edit",
  "slideout.caption": "Takarir",
  "brief.heading": "Yang diminta kreator",
  "brief.round": "Putaran {count}",
  "brief.revisionNote": "Apa yang harus diubah kali ini",

  // ── The creator's material ───────────────────────────────────────────────
  "assets.none": "Tidak ada materi terlampir",
  "assets.heading.one": "Materi dari kreator · {count} file",
  "assets.heading.many": "Materi dari kreator · {count} file",
  "assets.loading": "Memuat",
  "assets.download": "Unduh",
  "assets.downloadAll": "Unduh semua {count}",
  "assets.outputTitle": "Video jadi {count}",
  "assets.sharedMaterial": "Bahan bersama",
  "assets.unavailable": "Tidak tersedia",
  "assets.forbidden": "File itu tidak tersedia untuk Anda.",
  "assets.loadFailed": "Tidak bisa memuat daftar file. Coba lagi.",

  // ── Delivering the finished cut ──────────────────────────────────────────
  "deliver.heading": "Kirim hasil edit final",
  "deliver.multiIntro": "Unggah {count} video jadi untuk pekerjaan ini. Klip mentah adalah bahan, bukan video jadi.",
  "deliver.multiSlot": "Video jadi {count}",
  "deliver.keepPrevious": "Pertahankan hasil sebelumnya",
  "deliver.multiNotePlaceholder": "Catatan untuk kreator (opsional)",
  "deliver.multiUploading": "Mengunggah video jadi · {progress}%",
  "deliver.cancelUpload": "Batalkan unggahan",
  "deliver.multiCta": "Kirim {count} video jadi",
  "deliver.dropzone": "Letakkan hasil edit final di sini, atau pilih file",
  "deliver.formats": "MP4, MOV atau file video apa pun",
  "deliver.notePlaceholder":
    "Catatan untuk kreator, opsional (versi, pilihan hook…)",
  "deliver.progressAria": "Progres unggahan pengiriman",
  "deliver.cancelAria": "Batalkan unggahan",
  "deliver.cta": "Kirim",
  "deliver.done": "Terkirim. Kreator sudah diberi tahu.",
  "deliver.failed": "Tidak bisa mengirim pekerjaan ini.",

  // ── The terminal, delivered section ──────────────────────────────────────
  "delivered.heading": "Dikirim oleh Anda",
  "delivered.lede":
    "Hasil edit final yang sudah Anda serahkan. Pekerjaan yang sudah dikirim tidak dihitung dalam batas pekerjaan aktif Anda: begitu hasil edit Anda serahkan, slotnya bebas. Buka salah satu untuk melihat performanya setelah kreator mempostingnya.",
  "delivered.badge": "Terkirim",
  "delivered.on": "Dikirim {date}",
  "delivered.yourNote": "Catatan Anda:",
  "delivered.seePerformance": "Lihat performa",

  // ── Q17: how the delivered cut did ───────────────────────────────────────
  "performance.heading": "Performa",
  "performance.checking": "Memeriksa apakah ini sudah diposting…",
  "performance.failed": "Tidak bisa memuat performa pekerjaan ini.",
  "performance.notPosted":
    "Sudah dikirim. Kreator belum mempostingnya. Performa muncul di sini setelah mereka menayangkannya.",
  "performance.noPost":
    "Pengiriman ini tidak pernah dijadwalkan untuk diposting, jadi belum ada yang bisa dilaporkan.",

  // ── Q14: the two timeout outcomes, kept apart ────────────────────────────
  "lapse.claimTimeout.label": "Kedaluwarsa: tidak ada yang mengambil",
  "lapse.claimTimeout.note":
    "Ini menunggu di pool sampai jendela pengambilannya habis. Tidak ada editor yang mengambilnya, dan dana kreator dikembalikan.",
  "lapse.deliveryTimeout.label": "Gugur: sudah diambil, tidak pernah dikirim",
  "lapse.deliveryTimeout.note.mine":
    "Anda mengambil ini dan jendela pengiriman habis sebelum hasilnya kembali. Pekerjaan dibatalkan dan dana kreator dikembalikan.",
  "lapse.deliveryTimeout.note.other":
    "Seorang editor mengambil ini dan jendela pengiriman habis. Pekerjaan dibatalkan dan dana kreator dikembalikan.",
  "lapse.fallback.label": "Dibatalkan",
  "lapse.fallback.note": "Permintaan ini dibatalkan.",
  "lapse.yourClaim": "Ini pekerjaan yang Anda ambil.",

  // ── Handing a job back, and flagging one ─────────────────────────────────
  "issue.untitled": "Permintaan tanpa judul",
  "issue.why": "Kenapa?",
  "issue.note.required": "Ceritakan apa yang terjadi (wajib)",
  "issue.note.optional": "Ada tambahan? (opsional)",
  "issue.cancel": "Batal",
  "issue.release.title": "Kembalikan pekerjaan ini?",
  "issue.release.lede":
    "Pekerjaan kembali ke pool terbuka untuk editor lain, dan satu slot aktif Anda jadi bebas. Anda kehilangan bayaran {pay} untuk pekerjaan ini.",
  "issue.release.confirm": "Kembalikan",
  "issue.release.failure": "Tidak bisa mengembalikan pekerjaan itu.",
  "issue.release.toast":
    "Pekerjaan dikembalikan. Anda kehilangan bayaran {pay}.",
  "issue.release.toastWithSlots":
    "Pekerjaan dikembalikan. Anda kehilangan bayaran {pay}. Sekarang Anda di {active} dari {max} pekerjaan.",
  "issue.escalate.title": "Laporkan permintaan ini",
  "issue.escalate.lede":
    "Tidak ada yang berubah pada pekerjaannya: ini meneruskan masalahnya ke tim Ripple untuk ditinjau. Lanjutkan mengerjakannya, atau kembalikan secara terpisah.",
  "issue.escalate.confirm": "Laporkan untuk ditinjau",
  "issue.escalate.failure": "Tidak bisa melaporkan permintaan itu.",
  "issue.escalate.toast":
    "Sudah dilaporkan untuk ditinjau. Kami akan memeriksanya dan mengabari Anda.",

  // ── The transport half (EditorMarketplaceView) ───────────────────────────
  "view.loadFailed":
    "Tidak bisa memuat marketplace. Coba lagi sebentar lagi.",
  "view.networkError": "Kesalahan jaringan. Silakan coba lagi.",
  "view.presignFailed": "Tidak bisa menyiapkan unggahan.",
  "view.uploadFailed": "Unggahan tidak selesai. Coba lagi.",

  // ── The 164-key catch-up: the extracted editor surface ───────────────────
  "board.loading": "Memuat marketplace",
  "claimed.loading": "Memuat pekerjaan marketplace Anda",

  // The attachment row: one file, four phases. `deliver.sentOf` takes two
  // ALREADY FORMATTED byte sizes and never assembles a unit here.
  "deliver.chosenFile": "Hasil edit yang dipilih",
  "deliver.ready": "Siap dikirim",
  "deliver.sentOf": "{sent} dari {total}",
  "deliver.finishing": "Menyelesaikan pengiriman",
  "deliver.uploadFailedKept": "Unggahan gagal. File masih terlampir.",
  "deliver.replace": "Ganti",
  "deliver.removeAria": "Hapus file terlampir",
  "deliver.uploadingAria": "Mengunggah hasil edit",
  "deliver.busy": "Mengirim…",
  "deliver.finishingBusy": "Menyelesaikan…",
  "deliver.retry": "Coba lagi",
} satisfies Namespace;
