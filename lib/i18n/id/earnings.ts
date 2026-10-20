/**
 * INDONESIAN (id) — the `earnings` namespace. Mirrors lib/i18n/en/earnings.ts
 * key for key: pay history, the tax form, the payout destination, being staffed.
 *
 * ⚠️ EditorManager.tsx (`staff.*`) IS SHARED WITH THE ORG LEADER SIDE, which
 * renders OUTSIDE `EditorLocaleProvider` and therefore stays English. These
 * translations only ever show to an editor under /editor.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Wise / PayPal, Stripe, Discord, the IRS, W-9, W-8BEN
 * and W-8BEN-E, currency codes, money amounts, file-format names, and every
 * string the SERVER sends already written. "US person" is the term of art on
 * the IRS form the editor is about to sign, so it stays in English here too:
 * the reader has to match it to the wording on the PDF.
 *
 * ⚠️ THE `Error: ` PREFIX IS CODE, NOT COPY, and lives at the call site. Only
 * the sentence after it is here.
 */
import type { Namespace } from "../catalogue";

export const earnings = {
  // ═══ THE BALANCE AND THE ASK (EditorEarningsView) ════════════════════════
  "withdraw.loading": "Memuat penghasilan Anda",
  "withdraw.loadFailed":
    "Tidak bisa memuat penghasilan Anda. Muat ulang untuk mencoba lagi.",
  "withdraw.available.title": "Tersedia untuk ditarik",
  // ⚠️ BOTH UNITS, ALWAYS. An editor earns credits but is paid dollars.
  "withdraw.available.rate": "{credits} kredit · 1 kredit = $1.00",
  "withdraw.minimum.shortfall": "Minimum ${minimum}. Kurang ${shortfall} lagi.",
  "withdraw.minimum.met": "Sudah melewati minimum ${minimum}.",
  "withdraw.amount.label": "Berapa banyak (kredit)",
  "withdraw.amount.hint.floor": "Minimal ${minimum} untuk mengajukan.",
  "withdraw.amount.hint.range":
    "${minimum} sampai ${available}, maksimal dua desimal.",
  "withdraw.cta": "Ajukan ${amount}",
  "withdraw.requesting": "Mengajukan",
  // ⛔ NEVER "uang Anda sedang dikirim". Requesting emails the owner; a person
  // pays by hand, whenever they get to it.
  "withdraw.notInstant":
    "Mengajukan tidak langsung mengirim uang. Seseorang membayar Wise / PayPal Anda secara manual lalu menandainya selesai.",
  "withdraw.banner.requested":
    "Diajukan ${amount}. Ripple sudah diminta membayar Anda. Pembayaran ke {masked} dilakukan manual, jadi tidak instan.",
  "withdraw.error.requestFailed": "Tidak bisa mengirim permintaan itu",
  "withdraw.error.network": "masalah jaringan, tidak ada yang diajukan.",

  // ═══ THE ONE OPEN REQUEST ════════════════════════════════════════════════
  "withdraw.open.asked": "Anda sudah mengajukan ${amount}.",
  "withdraw.open.requestedOn":
    "Diajukan {date} · dikirim ke {masked}. Dibayar manual, jadi tidak instan.",
  // The honest arithmetic, and why there is no second form: a dead button with
  // no explanation reads as a broken product.
  "withdraw.open.held":
    "Saldo Anda tetap ${available}. Tidak ada yang dipotong. Dari jumlah itu, ${held} sedang menunggu persetujuan dan pembayaran dari Ripple, dan baru dipotong setelah dibayar. Anda hanya boleh punya satu pengajuan terbuka: setelah dibayar atau dibatalkan, Anda bisa mengajukan sisanya.",

  // ═══ THE LEDGER (EditorEarningsView) ═════════════════════════════════════
  "history.title": "Riwayat penarikan",
  "history.empty": "Belum ada permintaan penarikan.",
  // One WHOLE line per outcome rather than a stem plus a glued-on tail.
  "history.requestedOn": "Diajukan {date}",
  "history.requestedAndPaid": "Diajukan {date} · Dibayar manual {settled}",
  "history.requestedAndCancelled": "Diajukan {date} · Dibatalkan {cancelled}",
  "history.reason": "Alasan: {reason}",

  // ═══ WHERE THE MONEY GOES (EditorPayoutDestinationCard) ══════════════════
  "payout.title": "Ke mana Anda dibayar",
  "payout.change": "Ubah",
  "payout.method.label": "Metode pembayaran",
  "payout.email.label": "Email {method} Anda",
  "payout.save": "Simpan",
  "payout.saving": "Menyimpan",
  "payout.cancel": "Batal",
  // ⚠️ Both facts are load-bearing: the mask, and the typo warning.
  "payout.maskNote":
    "Selalu ditampilkan sebagian, termasuk kepada Anda. Pembayaran dikirim manual, jadi satu salah ketik berarti uang Anda masuk ke orang lain.",
  "payout.banner.saved": "Tersimpan. Pembayaran akan dikirim ke {masked}.",
  "payout.error.saveFailed": "Tidak bisa menyimpan alamat itu",
  "payout.error.network": "masalah jaringan, tidak ada yang disimpan.",

  // ═══ THE TAX CERTIFICATE (EditorTaxFormCard) ═════════════════════════════
  "tax.title": "Formulir pajak Anda",
  "tax.loadFailed":
    "Tidak bisa memuat status formulir pajak Anda. Muat ulang untuk mencoba lagi.",
  "tax.status.onFile": "{label} tersimpan",
  "tax.status.onFileSince": "{label} tersimpan sejak {date}",
  "tax.status.none":
    "Belum ada formulir tersimpan. Anda tetap bisa mengumpulkan penghasilan, tetapi penarikan tetap diblokir sampai formulirnya masuk.",
  "tax.status.mismatch":
    "Anda mengubah jawaban atas pertanyaan US person setelah mengajukan formulir ini. Silakan unggah formulir yang cocok dengan jawaban baru Anda. Formulir lama tetap tersimpan untuk pembayaran yang sudah dilakukan.",
  // ⚠️ WHY, BEFORE WHAT. An editor in Jakarta asked for an IRS form will
  // reasonably read it as "you want me to pay US tax". Every clause here is the
  // answer to that.
  "tax.why":
    "Satu formulir bertanda tangan harus tersimpan sebelum pembayaran pertama Anda, bukan sesudahnya. Di luar AS formulir itu adalah W-8BEN: isinya menyatakan Anda bukan US person, tidak pernah dikirim ke IRS, dan Ripple hanya menyimpannya.",
  "tax.needDestination":
    "Tambahkan email Wise / PayPal Anda dulu: pertanyaan pajak adalah bagian dari mengatur ke mana Anda dibayar.",
  "tax.usPerson.question": "Apakah Anda US person?",
  "tax.usPerson.hint": "(warga negara AS, penduduk AS, atau perusahaan AS)",
  "tax.usPerson.yes": "US person",
  "tax.usPerson.no": "Bukan US person",
  "tax.step1.title": "1 · Ambil formulir kosongnya dan tanda tangani",
  "tax.form.blankLink": "Formulir {label} (PDF, dari IRS)",
  "tax.form.instructions": "Petunjuk",
  // ⛔ Ripple hosts no blank form and says so.
  "tax.form.irsNote":
    "Link ini membuka situs resmi IRS. Ripple tidak menyimpan atau mengisikan formulir pajak, dan tidak bisa memberi nasihat pajak.",
  "tax.step2.title": "2 · Unggah salinan Anda yang sudah ditandatangani",
  "tax.form.filing": "Saya mengajukan {label}",
  "tax.upload.label": "Unggah formulir pajak Anda yang sudah ditandatangani",
  // ⚠️ The formats and the privacy rule, beside the control they apply to.
  "tax.upload.note":
    "Berupa PDF, atau foto jelas dari halaman yang ditandatangani (JPEG, PNG atau HEIC). Ripple tidak menampilkannya kembali kepada Anda: hanya staf yang bisa membukanya, setiap pembukaan dicatat, dan mengunggah yang baru akan menggantinya.",
  "tax.working": "Memproses",
  "tax.workingEllipsis": "Memproses…",
  "tax.banner.received":
    "Diterima. Formulir bertanda tangan Anda sudah tersimpan. Anda bisa mengajukan penarikan begitu melewati batas minimum.",
  "tax.error.answerFailed": "Tidak bisa menyimpan jawaban itu",
  "tax.error.uploadStartFailed": "Tidak bisa memulai unggahan itu",
  "tax.error.uploadFailed": "unggahan tidak selesai. Coba lagi.",
  "tax.error.saveFormFailed": "Tidak bisa menyimpan formulir itu",
  "tax.error.networkSave": "masalah jaringan, tidak ada yang disimpan.",
  "tax.error.networkUpload": "masalah jaringan, tidak ada yang diunggah.",

  // ═══ THE MONTH OF PAY (EditorEarningsCalendar) ═══════════════════════════
  "calendar.loading": "Memuat kalender penghasilan",
  "calendar.loadFailed": "Tidak bisa memuat kalender penghasilan Anda",

  // ═══ BEING STAFFED (EditorManager — ALSO the org leader's team page) ═════
  "staff.title": "Editor video",
  "staff.blurb":
    "Undang editor dan tentukan siswa yang video editingnya mereka kerjakan. Seorang editor hanya melihat video siswa yang ditugaskan kepadanya pada tahap editing, tidak pernah melihat uang.",
  "staff.assignments.title": "Penugasan siswa",
  "staff.invite.title": "Undang editor",
  "staff.invite.namePlaceholder": "Nama (opsional)",
  "staff.invite.cta": "Undang",
  "staff.preferences.title": "Preferensi editor siswa",
  "staff.preferences.blurb":
    "Preferensi lama yang tersimpan (jika ada). Editor ditentukan oleh pemimpin tim, bukan dipilih kreator.",
  "staff.preferences.unknownEditor": "Editor tidak dikenal",
  "staff.empty.rosterTab":
    "Belum ada editor. Undang satu di tab Roster untuk memulai.",
  "staff.empty.above": "Belum ada editor. Undang satu di atas untuk memulai.",
  // TWO KEYS, ONE TERNARY AT THE CALL SITE. Indonesian marks no plural on the
  // noun, so both forms read the same; the pair stays because English has it.
  "staff.editor.studentCount.one": "{count} siswa",
  "staff.editor.studentCount.many": "{count} siswa",
  "staff.editor.noStudents": "Belum ada siswa yang ditugaskan.",
  "staff.editor.unassign": "Batalkan penugasan siswa",
  "staff.editor.assignPlaceholder": "Tugaskan siswa…",
  "staff.error.loadFailed": "Gagal memuat ({status})",
  "staff.error.generic": "Terjadi kesalahan",
  "staff.error.inviteFailed": "Tidak bisa mengundang editor",
  "staff.error.assignFailed": "Tidak bisa menugaskan",
  "staff.error.unassignFailed": "Tidak bisa membatalkan penugasan",

  // ═══ /editor/assignments ═════════════════════════════════════════════════
  "assignments.title": "Penugasan siswa",
  "assignments.blurb": "Tugaskan kreator ke editor di tim Anda.",

  // ═══ THE SHARED MONEY CALENDAR (components/finances/EarningsCalendar.tsx) ═
  // ⚠️ ONE COMPONENT, TWO AUDIENCES. The CREATOR's /finances calendar mounts
  // the same file OUTSIDE `EditorLocaleProvider`, so it keeps the English.
  //
  // ⛔ NO DATE, MONEY OR COUNT IS ASSEMBLED HERE. Every figure arrives as an
  // already formatted token; nothing adds a symbol or reorders a number.
  "calendar.title": "Kalender penghasilan",
  "calendar.subtitle": "Terkumpul per hari · {month}",
  "calendar.overTime.title": "Penghasilan seiring waktu",
  "calendar.overTime.subtitle": "Penghasilan mingguan",
  "calendar.overTime.empty": "Tidak ada penghasilan pada rentang ini",
  "calendar.overTime.emptyHint":
    "Perlebar rentangnya untuk menjangkau posting yang lebih lama.",
  "calendar.error.loadFailed": "Gagal memuat kalender",

  // The month pager and the Kalender | Seiring waktu switch.
  "calendar.tabs.ariaLabel": "Tampilan penghasilan",
  "calendar.tab.calendar": "Kalender",
  "calendar.tab.overTime": "Seiring waktu",
  "calendar.pager.ariaLabel": "Bulan",
  "calendar.pager.prev": "Bulan sebelumnya",
  "calendar.pager.next": "Bulan berikutnya",

  // ⚠️ ONE INITIAL PER COLUMN, from the Indonesian day names: Minggu, Senin,
  // Selasa, Rabu, Kamis, Jumat, Sabtu. Indonesian repeats S three times, which
  // is exactly why there are seven keys and not six.
  "calendar.weekday.sun": "M",
  "calendar.weekday.mon": "S",
  "calendar.weekday.tue": "S",
  "calendar.weekday.wed": "R",
  "calendar.weekday.thu": "K",
  "calendar.weekday.fri": "J",
  "calendar.weekday.sat": "S",

  // ⚠️ THE `$0` IS AN EXAMPLE, NOT AN AMOUNT: the figure we refuse to print
  // for a day nobody measured, so it stays inside the sentence.
  "calendar.legend":
    "Hari berbayar memakai warna uang. Hari ini punya lingkaran utama. Data yang tidak ada tampil sebagai tanda hubung, bukan $0.",

  // The little count on a day tile. TWO KEYS, ONE PER AUDIENCE: a creator
  // posts, an editor delivers jobs.
  "calendar.dayCount.posts": "{count} posting",
  "calendar.dayCount.jobs": "{count} pekerjaan",

  // The sidebar stats. Views and the top video are CREATOR ONLY.
  "calendar.stat.viewsToday": "Tayangan hari ini",
  "calendar.stat.postsToday": "Terbit hari ini",
  "calendar.stat.jobsToday": "Pekerjaan hari ini",
  "calendar.stat.avgPerVideo": "Rata-rata / video",
  "calendar.stat.avgPerJob": "Rata-rata / pekerjaan",
  "calendar.stat.lostThisMonth": "Hilang bulan ini",
  "calendar.stat.lostIn": "Hilang pada {month}",
  "calendar.day.lostCue": "hilang",
  "calendar.day.lossAria": "{amount} hilang",
  "calendar.nudge.today": "Posting {count} lagi hari ini atau kehilangan {amount}",
  "calendar.loss.estimate": "Perkiraan dari rata-rata bayaran per video kamu di tiap deal. Kalau belum ada riwayat, dipakai ketentuan bayaran deal, deal kamu yang lain, atau rata-rata Ripple.",
  "calendar.byDeal.title": "Per Deal UGC pada {month}",
  "calendar.byDeal.empty": "Tidak ada penghasilan deal.",

  // The highlight blocks under the grid.
  "calendar.bestDay.label": "Hari terbaik",
  "calendar.bestDay.empty": "Belum ada hari berbayar",
  "calendar.bestWeek.label": "Minggu terbaik",
  "calendar.bestWeek.empty": "Belum ada rentang 7 hari",
  "calendar.bestWeek.hint": "7 hari berturut-turut terbaik",
  "calendar.bestWeek.range": "{start} sampai {end}",
  "calendar.projected.label": "Perkiraan pendapatan",
  "calendar.projected.hint": "Jika target harian tercapai",
  "calendar.projected.hintPast": "Yang bisa dihasilkan pada {month}",
  "calendar.earned.label": "Pendapatan sejauh ini",
  "calendar.earned.hint": "Didapat bulan ini sejauh ini",
  "calendar.earned.hintPast": "Didapat pada {month}",

  // ═══ ADDED 2026-08-28 — see the note in this locale's workspace.ts. ═══════

  "withdraw.status.REQUESTED": "Menunggu",
  "withdraw.status.SETTLED": "Dibayar",
  "withdraw.status.CANCELLED": "Dibatalkan",
  "tax.who.W9":
    "Seorang US person (warga negara AS, penduduk AS, atau badan yang didirikan di AS).",
  "tax.who.W8BEN": "Perorangan yang bukan US person.",
  "tax.who.W8BENE": "Perusahaan atau badan lain yang bukan US person.",

  "orgCharge.title": "Tagihan organisasi",
  "orgCharge.blurb":
    "Ripple tidak membayar kredit kepada Anda untuk kerja organisasi. Atur tarif default, lalu ubah video yang lebih mudah atau lebih berat. Total memakai tarif masing-masing video.",
  "orgCharge.creditsPerVideo": "Kredit default",
  "orgCharge.usdPerVideo": "USD default",
  "orgCharge.save": "Simpan tarif",
  "orgCharge.saving": "Menyimpan",
  "orgCharge.saved":
    "Tersimpan. Tarif ini untuk menghitung berapa yang organisasi berhutang. Ripple tidak membayar jumlah ini.",
  "orgCharge.error.saveFailed": "Tidak bisa menyimpan tarif itu",
  "orgCharge.error.network": "masalah jaringan, tidak ada yang disimpan.",
  "orgCharge.creator": "Kreator",
  "orgCharge.videos": "Video yang diedit",
  "orgCharge.creditsDue": "Kredit",
  "orgCharge.usdDue": "USD",
  "orgCharge.emptyCreators": "Belum ada video selesai untuk organisasi ini.",
  "orgCharge.totals": "Total",
  "orgCharge.rateHint": "1 kredit = $1.00. Default dipakai setiap video selesai sampai Anda mengatur tarif berbeda pada video itu.",


  "orgCharge.defaultTitle": "Tarif default per video",
  "orgCharge.perVideoTitle": "Per video",
  "orgCharge.perVideoHint":
    "Video yang lebih mudah bisa lebih murah dari default. Biarkan baris di default kecuali Anda ingin tarif berbeda.",
  "orgCharge.useDefault": "Pakai default",
  "orgCharge.saveVideo": "Simpan",
  "orgCharge.videoSaved":
    "Tarif video itu tersimpan. Ripple tidak membayar jumlah ini.",
  "orgCharge.usesDefault": "Default",
  "orgCharge.customRate": "Khusus",

} satisfies Namespace;
