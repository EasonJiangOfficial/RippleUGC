/**
 * INDONESIAN (id) — the `workspace` namespace. Mirrors lib/i18n/en/workspace.ts
 * key for key; see that file for what each surface is and which files read it.
 *
 * ⚠️ THE APPLICATION IS READ BEFORE ANY LOCALE IS KNOWN, so `application.*`,
 * `become.*` and `summary.*` are translated for completeness and will normally
 * render in English anyway. Kept in step with English so nothing goes missing
 * the day that changes.
 *
 * GLOSSARY, held across all four Indonesian namespaces:
 *   job → pekerjaan · claim → ambil · deliver → kirim · the cut → hasil edit
 *   pool → pool · slot → slot · deadline → tenggat · brief → brief
 *   clip → klip · reference video → video referensi · round → ronde
 *   earnings → penghasilan · withdraw → tarik / ajukan penarikan
 *   upload → unggah (NEVER "upload") · download → unduh (NEVER "download")
 *   creator → kreator · student → siswa · team → tim · settings → Pengaturan
 *
 * ⛔ NEVER TRANSLATED: Ripple, Discord, Drive, Google, PayPal, the country
 * names and language endonyms in lib/i18n/locales.ts, the READY and RAW folder
 * names, and every `data-testid` value.
 */
import type { Namespace } from "../catalogue";

export const workspace = {
  "editorContact.waiting": "Menunggu editor",
  "editorContact.editor": "Editor",
  "editorContact.unavailable": "Nama pengguna Discord tidak tersedia",
  "editorContact.copyLabel": "Salin sebutan Discord editor",
  "editorContact.copied": "Disalin",
  "editorContact.copy": "Salin sebutan",

  "handOffNote.fieldLabel": "Catatan untuk editor kamu (opsional)",
  "handOffNote.fieldPlaceholder": "Apa pun yang perlu diketahui editor kamu: hook, tempo, musik, apa yang dipotong.",
  "handOffNote.fromCreator": "Catatan dari kreator",

  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "Dasbor",
  "shell.nav.jobs": "Pekerjaan",
  "shell.nav.marketplace": "Pasar kerja",
  "shell.nav.joinTeam": "Gabung tim",
  "shell.nav.earnings": "Penghasilan",
  "shell.nav.resources": "Sumber daya",
  "shell.nav.assignments": "Penugasan",
  "shell.nav.clients": "Klien Anda",
  "shell.role.editor": "Editor",
  "shell.role.headEditor": "Kepala editor",

  // ─── SHARED FAILURE COPY (two files say exactly this) ───────────────────
  "common.error.load": "Gagal memuat ({status})",
  "common.error.generic": "Terjadi kesalahan",

  // ─── THE APPLICATION FORM (EditorApplicationForm.tsx) ───────────────────
  "application.question.optional": "Opsional",
  "application.email.notice":
    "Kami mengirim email ke {email} begitu Anda disetujui. Itu alamat akun Ripple Anda. Ubah di Pengaturan, bukan di sini.",
  "application.email.fallback": "email akun Ripple Anda",
  "application.selectPrompt": "Pilih…",

  "application.country.label": "Anda tinggal di mana?",
  "application.country.help":
    "Ini menentukan bahasa yang dipakai ruang kerja editor Anda. Anda bisa mengubah bahasanya kapan saja di Pengaturan.",
  "application.country.placeholder": "Pilih negara",
  "application.country.US": "Amerika Serikat",
  "application.country.IN": "India",
  "application.country.PH": "Filipina",
  "application.country.PK": "Pakistan",
  "application.country.ID": "Indonesia",

  "application.portfolio.label": "Link portofolio atau reel",
  "application.portfolio.help":
    "Bagian yang paling menentukan. Sebuah reel, folder Drive, atau channel: di mana pun hasil kerja Anda bisa ditonton. Maksimal {max}.",
  "application.portfolio.linkLabel": "Link portofolio {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "Hapus link {index}",
  "application.portfolio.addLink": "Tambah link lain",

  "application.years.label": "Lama pengalaman mengedit video pendek",
  "application.years.UNDER_1": "Kurang dari satu tahun",
  "application.years.ONE_TO_TWO": "1 sampai 2 tahun",
  "application.years.THREE_TO_FIVE": "3 sampai 5 tahun",
  "application.years.FIVE_PLUS": "5 tahun atau lebih",

  "application.software.label": "Software utama",
  "application.software.otherLabel": "Software lain yang mana",
  "application.software.otherPlaceholder": "Yang mana?",
  // Product names. Identical in all five catalogues on purpose.
  "application.software.CAPCUT": "CapCut",
  "application.software.PREMIERE_PRO": "Premiere Pro",
  "application.software.AFTER_EFFECTS": "After Effects",
  "application.software.DAVINCI_RESOLVE": "DaVinci Resolve",
  "application.software.FINAL_CUT": "Final Cut Pro",
  "application.software.OTHER": "Lainnya",

  "application.capacity.label": "Jumlah video yang bisa Anda selesaikan per minggu",
  "application.capacity.help":
    "Jawab realistis: angka ini yang kami pakai untuk mencocokkan pekerjaan. Terpisah dari itu, Ripple mengizinkan Anda memegang {max} pekerjaan sekaligus, jadi angka yang lebih besar di sini berarti pengerjaan lebih cepat, bukan antrean lebih panjang.",
  "application.capacity.option": "{count} per minggu",

  "application.turnaround.label": "Waktu pengerjaan biasa untuk satu video",
  "application.turnaround.help":
    "Dari mengambil pekerjaan sampai mengirimkannya. Tenggat Ripple sendiri adalah {hours} jam. Jawab jujur, kami lebih baik tahu sekarang.",

  "application.turnaround.UNDER_24H": "Kurang dari 24 jam",
  "application.turnaround.ONE_TO_TWO_DAYS": "1 sampai 2 hari",
  "application.turnaround.TWO_TO_THREE_DAYS": "2 sampai 3 hari",
  "application.turnaround.MORE_THAN_THREE_DAYS": "Lebih dari 3 hari",

  "application.discord.label": "Handle Discord",
  "application.discord.help":
    "Editor Ripple bekerja lewat Discord. Setelah disetujui Anda tetap harus menghubungkan akun Discord, jadi lewat inilah kami menemukan Anda di server.",
  "application.discord.placeholder": "handleanda",

  "application.niches.label": "Niche atau gaya terkuat Anda",
  "application.niches.help":
    "Fitness, finansial, talking-head, gameplay, faceless: apa pun yang paling cepat Anda kerjakan.",
  "application.niches.placeholder": "misalnya fitness, talking-head, edit meme",

  "application.timezone.label": "Zona waktu",

  "application.notes.label": "Hal lain yang perlu kami tahu",
  "application.notes.placeholder": "Opsional. Tulis singkat saja.",

  "application.submit.create": "Kirim lamaran saya",
  "application.submit.update": "Perbarui lamaran saya",
  "application.footnote":
    "Setiap lamaran dibaca oleh orang sungguhan. Tidak ada isinya yang dipublikasikan.",

  "application.error.portfolioRequired":
    "Tambahkan minimal satu link ke hasil kerja Anda.",
  "application.error.portfolioScheme":
    "Link harus diawali http:// atau https://",
  "application.error.countryRequired": "Pilih lokasi Anda.",
  "application.error.pickOne": "Pilih satu.",
  "application.error.softwareRequired": "Pilih minimal satu.",
  "application.error.softwareOther": "Beri tahu kami software-nya.",
  "application.error.discordRequired": "Kami perlu handle Discord Anda.",

  // ─── THE APPLICATION CARD (BecomeEditorCard.tsx) ────────────────────────
  "become.heading.none": "Jadi editor untuk Ripple",
  "become.heading.pending": "Lamaran diterima",
  "become.heading.approved": "Anda editor Ripple",
  "become.heading.revoked": "Akses editor dimatikan",
  "become.heading.rejected": "Kami tidak melanjutkan",
  "become.none.intro":
    "Editor di Ripple mengambil pekerjaan editing dari kreator di seluruh platform. Jawab pertanyaan berikut dan seseorang akan membacanya langsung, biasanya dalam sehari. Anda bisa bergabung ke brand atau komunitas tertentu nanti, di samping pool umum.",
  "become.pending.body":
    "Lamaran Anda sudah kami terima. Setiap editor disetujui secara manual, jadi butuh sedikit waktu. Anda akan mendapat akses ke ruang kerja editor begitu lamaran lolos. Peran Editor Anda di Discord Ripple ditambahkan pada saat yang sama. Sampai saat itu, Discord menampilkan Anda sebagai kreator.",
  "become.pending.sentLabel": "Yang Anda kirim",
  "become.pending.edit": "Ubah jawaban saya",
  "become.approved.body": "Anda disetujui dan masuk ke pool umum Ripple. Selesaikan brief singkatnya dan antrean pekerjaan Anda terbuka.",
  "become.approved.cta": "Buka onboarding Anda",
  "become.revoked.body":
    "Akses editor pada akun ini dimatikan. Jika menurut Anda itu keliru, balas email Ripple mana pun dan kami akan memeriksanya.",
  "become.rejected.body": "Terima kasih sudah melamar. Untuk saat ini kami tidak melanjutkan yang satu ini.",
  "become.backToDashboard": "Kembali ke dashboard Anda",
  "become.error.alreadyApproved": "Anda sudah menjadi editor Ripple yang disetujui, jadi lamaran ini tidak bisa diubah.",
  "become.error.alreadyReviewed": "Lamaran ini sudah ditinjau, jadi tidak bisa diubah lagi. Balas email Ripple mana pun dan kami akan memeriksanya.",
  "become.error.generic": "Terjadi kesalahan. Coba lagi.",
  "become.loading": "Memuat",

  // ─── THE ANSWERS, READ BACK (EditorApplicationSummary.tsx) ──────────────
  "summary.empty":
    "Tidak ada lamaran tersimpan. Editor ini ditambahkan langsung oleh admin.",
  "summary.row.portfolio": "Portofolio",
  "summary.row.experience": "Pengalaman",
  "summary.row.software": "Perangkat lunak",
  "summary.row.capacity": "Kapasitas",
  "summary.row.turnaround": "Waktu pengerjaan",
  "summary.row.discord": "Discord",
  "summary.row.niches": "Niche",
  "summary.row.timezone": "Zona waktu",
  "summary.row.notes": "Catatan",
  "summary.portfolio.none": "Tidak ada link yang bisa dipakai.",
  // Two keys, one per plural form, chosen by the call site. Indonesian marks no
  // plural on the noun, so both forms read the same; they stay two keys because
  // the ENGLISH catalogue defines two and the call site picks by count.
  "summary.portfolio.droppedOne":
    "{count} link bukan http(s) dan tidak ditampilkan.",
  "summary.portfolio.droppedMany":
    "{count} link bukan http(s) dan tidak ditampilkan.",
  "summary.software.other": "Lainnya",
  "summary.capacity.one": "{count} video / minggu",
  "summary.capacity.many": "{count} video / minggu",

  // ─── DRIVE FOLDERS (DriveFoldersCard.tsx) ───────────────────────────────
  "drive.title": "Folder Drive",
  "drive.intro":
    "Ubah folder Google Drive mana yang dipantau auto-poster untuk kreator ini. Folder READY adalah sumber impor video; folder RAW tidak pernah diimpor.",
  "drive.empty": "Kreator ini belum punya deal UGC yang dipantau Drive.",
  "drive.loading": "Memuat folder Drive",
  "drive.status.active": "Impor otomatis aktif",
  "drive.status.paused": "Impor otomatis dijeda",
  "drive.status.notConnected": "Drive belum terhubung, penyimpanan tidak terverifikasi",
  "drive.field.mainId": "ID folder utama",
  "drive.field.mainName": "Nama folder utama",
  "drive.field.readyId": "ID folder READY (sumber impor)",
  "drive.field.readyName": "Nama folder READY",
  "drive.field.rawId": "ID folder RAW (tidak pernah diimpor)",
  "drive.field.rawName": "Nama folder RAW",
  "drive.save": "Simpan folder",
  "drive.saved": "Folder Drive diperbarui",
  "drive.error.save": "Tidak bisa menyimpan folder Drive",

  // ─── JOIN A TEAM (EditorOrgsView.tsx) ───────────────────────────────────
  "orgs.title": "Gabung tim",
  "orgs.description":
    "Masukkan kode tim dari brand atau komunitas Anda untuk bergabung ke ruang kerja mereka.",
  "orgs.joined":
    "Anda sudah bergabung dengan {name}. Ruang kerja aktif Anda tetap org asal kecuali admin menggantinya.",
  "orgs.code.title": "Punya kode tim?",
  "orgs.code.subtitle":
    "Masukkan kode dari brand atau komunitas Anda untuk langsung bergabung ke tim mereka.",
  "orgs.code.label": "Kode tim",
  "orgs.code.submit": "Gabung",
  "orgs.error.invalidCode":
    "Kode itu tidak valid. Periksa lagi dengan tim Anda.",
  "orgs.error.codeExpired":
    "Kode ini sudah kedaluwarsa. Minta kode baru ke tim Anda.",
  "orgs.error.codeRevoked":
    "Kode ini sudah tidak aktif. Minta kode baru ke tim Anda.",
  "orgs.error.codeExhausted": "Kode ini sudah mencapai batas pemakaian.",
  "orgs.error.alreadyMember": "Anda sudah menjadi anggota tim itu.",
  "orgs.error.crossOrgConflict":
    "Anda sudah punya kursi di tim Ripple lain dan hanya bisa memegang satu ruang kerja editor. Minta admin membereskan kursi Anda dulu.",
  "orgs.error.joinFailed": "Tidak bisa bergabung dengan kode itu. Coba lagi.",
  "orgs.error.network": "Kesalahan jaringan. Silakan coba lagi.",

  // ─── ONBOARDING (EditorOnboardingView.tsx + /editor/onboarding) ─────────
  "onboarding.loading": "Memuat checklist onboarding Anda",
  "onboarding.error.body":
    "Tidak bisa memuat checklist onboarding Anda. Muat ulang untuk mencoba lagi.",
  "onboarding.error.retry": "Coba lagi",
  "onboarding.checklist.title": "Checklist Anda",
  "onboarding.checklist.complete":
    "Semuanya beres: Anda bisa mengambil pekerjaan dari marketplace.",
  "onboarding.checklist.incomplete":
    "Selesaikan semua di bawah ini sebelum Anda bisa mengambil pekerjaan dari marketplace.",
  "onboarding.discord.title": "Gabung Discord Ripple",
  "onboarding.discord.done":
    "Anda sudah ada di Discord Ripple. Role editor dan channel pribadi Anda sudah disiapkan.",
  "onboarding.page.title": "Siapkan diri Anda sebagai editor Ripple",
  "onboarding.page.intro":
    "Baca empat kartu di bawah, lalu selesaikan checklist. Anda bisa mengambil pekerjaan setelah checklist selesai.",
  "onboarding.page.stepsLabel": "Cara kerja editing di Ripple",
  "onboarding.page.loading": "Memuat",
  "onboarding.page.acknowledged": "Anda sudah membaca ini.",
  "onboarding.page.acknowledge": "Saya sudah membaca ini",
  "onboarding.page.error": "Terjadi kesalahan. Coba lagi.",

  // ─── PUT THE PAGE AWAY / BRING IT BACK ──────────────────────────────────
  // "onboarding.title" is ALSO the nav row label and the Settings card
  // heading, so it stays one word.
  "onboarding.title": "Onboarding",
  "onboarding.putAway.body":
    "Semua langkah sudah selesai. Sembunyikan halaman ini kalau Anda sudah tidak memerlukannya. Anda bisa memunculkannya lagi di Pengaturan.",
  "onboarding.putAway.action": "Sembunyikan onboarding",
  "onboarding.bringBack.body":
    "Anda menyembunyikan onboarding. Munculkan lagi untuk memeriksa persiapan Anda.",
  "onboarding.bringBack.action": "Munculkan lagi",

  // ─── ONE CREATOR'S PLANNER (app/editor/[creatorId]/page.tsx) ────────────
  "creator.error.notAssigned": "Siswa ini tidak ditugaskan kepada Anda.",
  "creator.loading": "Memuat siswa ini",
  "creator.tile.inEditing": "Sedang diedit",
  "creator.tile.videosEdited": "Video diedit (30 hari)",
  "creator.tile.avgEditTime": "Rata-rata waktu edit",
  "creator.tile.inEditingNow": "Sedang diedit sekarang",

  // ─── SETTINGS (EditorSettingsView.tsx) ──────────────────────────────────
  "settings.title": "Pengaturan",
  "settings.description":
    "Bahasa, koneksi Discord, dan preferensi notifikasi Anda.",

  // ─── THE EDITOR COURSE (app/editor/course/page.tsx) ─────────────────────
  "course.loading": "Memuat kursus",

  // ─── THE LANGUAGE CARD (components/settings/EditorLanguageCard.tsx) ─────
  // ⚠️ The five ENDONYMS and the country names come from lib/i18n/locales.ts
  // and are NEVER keyed: somebody who needs the Hindi option cannot
  // necessarily read the word "Hindi". Only the marker around `{language}`
  // localises.
  "settings.language.title": "Bahasa",
  "settings.language.rowLabel": "Bahasa ruang kerja editor Anda",
  "settings.language.help":
    "Ini hanya mengubah kata-kata di halaman editor Anda. Brief video, nama dan link tetap persis seperti yang ditulis.",
  "settings.language.error.save": "Tidak bisa menyimpan itu. Coba lagi.",
  "settings.language.notReady": "{language} (belum diterjemahkan)",

  // ─── THE NOTIFICATIONS CARD (EditorNotificationsCard.tsx) ───────────────
  // The email toggle says the SAME sentence as jobs."alert.email.toggle": one
  // product, one voice.
  "settings.notifications.title": "Notifikasi",
  "settings.notifications.error.load":
    "Tidak bisa memuat preferensi notifikasi Anda. Muat ulang halaman untuk mencoba lagi.",
  "settings.notifications.email.label":
    "Kirimi saya email saat ada pekerjaan baru",
  "settings.notifications.email.help":
    "Satu email per pekerjaan, dikirim ke setiap editor yang bisa mengambilnya. Matikan ini untuk menghentikan emailnya tanpa mengubah hal lain.",

  // ─── THE NOTIFICATION INBOX (components/notifications/NotificationInbox.tsx)
  // Two keys for "Notifications" on purpose: the bell BUTTON and the panel
  // HEADING. Indonesian uses the same noun for both.
  "inbox.bell": "Notifikasi",
  "inbox.title": "Notifikasi",
  "inbox.markAllRead": "Tandai semua dibaca",
  "inbox.empty": "Belum ada notifikasi",
  "inbox.loading": "Memuat notifikasi",
  "inbox.osTitle.one": "Notifikasi baru",
  "inbox.osTitle.many": "{count} notifikasi baru",

  // ─── SHARED OVERLAY CHROME (components/ui/Modal.tsx, SlideoutPanel.tsx) ──
  "overlay.close": "Tutup",

  // ─── THE EDITOR DASHBOARD (components/workspace/dashboard/**) ───────────
  // The greeting is ONE key per time band with a {name} token, so the name can
  // sit wherever Indonesian wants it.
  "dashboard.greeting.morning": "Selamat pagi, {name}",
  "dashboard.greeting.afternoon": "Selamat siang, {name}",
  "dashboard.greeting.evening": "Selamat malam, {name}",
  "dashboard.subtitle":
    "Ruang kerja editing Anda: hasil kerja dan antrean dalam sekali lihat.",

  "dashboard.period.label": "Rentang waktu",
  "dashboard.period.7d": "7 hari",
  "dashboard.period.30d": "30 hari",
  "dashboard.period.90d": "90 hari",

  // ⚠️ `{period}` is the raw selector value (7d / 30d / 90d) and is NOT
  // translated. Every windowed label is one key with the token inside it.
  "dashboard.tile.earned": "Penghasilan ({period})",
  "dashboard.tile.videosEdited": "Video diedit",
  "dashboard.tile.avgEditTime": "Rata-rata waktu edit",
  "dashboard.tile.inEditing": "Sedang diedit",

  "dashboard.section.throughput.eyebrow": "Hasil kerja",
  "dashboard.section.throughput.title": "Editing dan antrean",
  "dashboard.section.quality.eyebrow": "Kualitas",
  "dashboard.section.quality.title": "Ke mana waktunya habis",
  "dashboard.section.record.eyebrow": "Rekam jejak",
  "dashboard.section.record.title": "Yang sudah Anda selesaikan",
  "dashboard.section.clients.eyebrow": "Klien",
  "dashboard.section.clients.title": "Klien yang ditugaskan ({count})",

  "dashboard.trend.title": "Editing selesai ({period})",
  "dashboard.trend.emptyHint":
    "Setiap hari Anda menyelesaikan satu editan, satu titik bertambah di garis ini.",

  // The queue is a LIVE snapshot and deliberately carries no {period}.
  "dashboard.queue.title": "Cuplikan antrean",
  "dashboard.queue.emptyHint":
    "Video yang menunggu Anda, sedang diedit, atau sedang direvisi muncul di sini begitu masuk.",
  "dashboard.queue.emptyDefault": "Antrean kosong",
  "dashboard.queue.centerLabel": "Total antrean",
  "dashboard.queue.total": "Total {count}",
  "dashboard.queue.notStarted": "Belum mulai diedit",

  "dashboard.editTime.title": "Sebaran waktu edit, di luar jeda ({period})",
  "dashboard.editTime.emptyHint":
    "Setiap editan yang selesai menambah data di sini, di luar jeda yang Anda ambil.",
  "dashboard.revisions.title": "Revisi per editan ({period})",
  "dashboard.revisions.emptyHint":
    "Ini terisi setelah kreator mulai mengirim editan kembali untuk revisi.",

  "dashboard.distribution.sampleNoun": "editan selesai",
  "dashboard.distribution.sampleCount": "{count} {noun}",
  "dashboard.distribution.thin":
    "Data belum cukup untuk menampilkan sebaran.",
  "dashboard.distribution.thinNeeded": "Butuh {count} dari {min} {noun}",
  "dashboard.distribution.tooltipUnit": "editan",

  "dashboard.byClient.title": "Per klien ({period})",
  "dashboard.byClient.empty": "Belum ada aktivitas klien",
  "dashboard.byClient.emptyHint":
    "Setiap kreator yang editannya Anda selesaikan dalam rentang ini muncul di sini beserta jumlahnya.",

  "dashboard.person.emptyDefault": "Belum ada data",
  "dashboard.person.total": "Jumlah",
  // Lower case on purpose: it sits inside a stat row under a client's name.
  "dashboard.person.inEditing": "sedang diedit",

  "dashboard.activity.title": "Aktivitas terbaru",
  "dashboard.activity.empty": "Belum ada aktivitas terbaru",
  "dashboard.activity.emptyHint":
    "Editan yang Anda mulai dan selesaikan dicatat di sini, yang terbaru lebih dulu.",

  // The hand-back card. `{days}` is the server's fixed release window and
  // never follows the period selector above.
  "dashboard.handback.label": "Dikembalikan ({days} hari terakhir)",
  "dashboard.handback.none":
    "Belum ada pekerjaan yang selesai atau dikembalikan.",
  "dashboard.handback.count": "{releases} dari {decided} pekerjaan",
  "dashboard.handback.rate":
    "{pct}% dari pekerjaan yang Anda selesaikan atau kembalikan dalam {days} hari terakhir.",
  "dashboard.handback.note":
    "Kartu ini selalu mencakup {days} hari terakhir. Kartu ini tidak mengikuti pemilih rentang di atas.",

  "dashboard.clients.empty": "Belum ada klien yang ditugaskan",
  "dashboard.clients.emptyHint":
    "Begitu brand atau komunitas Anda menugaskan seorang klien kepada Anda, klien itu muncul di sini.",

  // One page, one phrase for nothing.
  "dashboard.empty.noDataForPeriod": "Tidak ada data untuk rentang ini",

  "dashboard.error.dashboard": "Dashboard gagal ({status})",
  "dashboard.error.students": "Gagal memuat siswa ({status})",
  "dashboard.error.performance": "Gagal memuat performa ({status})",

  // ═══ ADDED 2026-08-28 — the second translation pass. Owner: *"not everything
  // is fully translated"*. Everything below was rendered in English on an
  // editor screen before this pass; the sweep that found it is a locale-vs-
  // English DIFF of the live pages, not a source scan.

  "shell.account.menu": "Menu pengguna",
  "shell.account.settings": "Pengaturan",
  "shell.account.darkMode": "Mode gelap",
  "shell.account.lightMode": "Mode terang",
  "shell.account.signOut": "Keluar",
  "shell.account.creator": "Creator",
  "shell.account.disableCreator": "Nonaktifkan akun creator",
  "course.empty": "Belum ada materi kursus.",
  "dashboard.person.avg": "rata-rata",
  "onboarding.step.howWorkArrives.title": "Bagaimana pekerjaan sampai ke Anda",
  "onboarding.step.howWorkArrives.body":
    "Pekerjaan sampai ke Anda lewat dua jalan. Kepala editor bisa menugaskan seorang creator kepada Anda: begitu creator itu menyerahkan klipnya, postingannya masuk ke antrean Anda tanpa Anda lakukan apa pun. Atau Anda buka Pasar kerja di sidebar dan mengambil sendiri pekerjaan yang terbuka. Pengambilan terbuka setelah Anda menyelesaikan halaman ini dan langkah penyiapan di bawahnya.",
  "onboarding.step.theRoundTrip.title": "Putaran penuh",
  "onboarding.step.theRoundTrip.body":
    "Buka sebuah postingan, tekan Start, dan postingan itu berpindah ke In progress. Setelah hasil potongan Anda terunggah, tekan Finish. Itu mengirim postingan kembali ke creator untuk masukan. Sebelum Anda menekan Finish, postingan tertahan dan tidak ada yang terbit.",
  "onboarding.step.revisions.title": "Revisi kembali ke Anda",
  "onboarding.step.revisions.body":
    "Creator bisa meminta revisi. Postingan kembali ke antrean Anda di posisi yang sama, lengkap dengan catatan mereka. Baca catatannya sebelum Anda membuka lagi timeline.",
  "onboarding.step.theBar.title": "Standarnya",
  "onboarding.step.theBar.body":
    "Samakan dengan gaya yang sudah dipakai creator, jaga hook di dua detik pertama, dan kirimkan dalam rentang waktu yang Anda sebut di lamaran. Kalau ada yang menghambat, katakan di postingan itu, jangan diam.",
  "planner.empty.title": "Belum ada yang bisa ditampilkan",
  "planner.empty.editor":
    "Saat seorang creator menyerahkan video untuk diedit, video itu muncul di sini.",
  "planner.empty.staff":
    "Postingan yang sedang dikerjakan creator Anda akan muncul di sini.",
  "planner.count.one": "{count} postingan",
  "planner.count.many": "{count} postingan",
  "planner.total": "{count} postingan",
  "planner.reference.none": "Tanpa referensi",
  "planner.openVideo": "Buka video",
  "planner.startEditing": "Mulai mengedit",
  "planner.starting": "Memulai…",
  "planner.deliver": "Kirim video jadi",
  "planner.sending": "Mengirim…",
  "planner.showLess": "Tampilkan lebih sedikit",
  "planner.showAll": "Tampilkan semua ({count})",
  "planner.openRow": "Buka detail postingan: {caption}",
  "planner.brand.uncategorized": "tanpa kategori",
  "planner.untitled": "(tanpa judul)",
  "planner.phase.NOT_STARTED": "Belum dimulai",
  "planner.phase.FILMING": "Pengambilan gambar",
  "planner.phase.EDITING": "Pengeditan",
  "planner.phase.FEEDBACK": "Masukan",
  "planner.phase.ERROR": "Gagal terbit",
  "planner.phase.POSTED": "Sudah diposting",
  "planner.error.notYours":
    "Sesi ini dipegang editor lain, jadi pengirimannya bukan lagi hak Anda.",
  "planner.error.save": "Tidak bisa menyimpan itu ({status}). Coba lagi.",
  "planner.error.network": "Gangguan jaringan. Coba lagi.",
  "planner.error.load": "Gagal memuat",
  "planner.state.notStarted": "Belum mulai diedit",
  "planner.state.inProgress": "Pengeditan",
  "planner.state.done": "Selesai",
  "planner.revisions.none": "Tanpa revisi",
  "planner.revisions.one": "1 revisi",
  "planner.revisions.many": "2+ revisi",
  "discord.description":
    "Hubungkan akun Discord Anda supaya bot Ripple tahu siapa Anda saat Anda memakai /remind dan /note. Menghubungkan tidak membuka channel pribadi Anda. Channel itu dibuat setelah Anda {joinLink}.",
  "discord.joinLink": "bergabung ke server Ripple",
  "discord.checking": "Memeriksa koneksi Discord Anda...",
  "discord.loadFailed": "Kami tidak bisa membaca koneksi Discord Anda saat ini.",
  "discord.retry": "Coba lagi",
  "discord.connectedAs": "Terhubung sebagai {name}",
  "discord.connectedGeneric": "Akun Discord terhubung",
  "discord.connectedOn": "Terhubung pada {date}",
  "discord.connectedShort": "Terhubung",
  "discord.disconnect": "Putuskan",
  "discord.disconnect.title": "Putuskan akun Discord ini?",
  "discord.disconnect.body1":
    "Bot Ripple di Discord akan berhenti mengenali Anda, jadi /remind dan /note tidak akan bekerja untuk Anda sampai Anda menghubungkan akun lagi. Ringkasan harian dan pesan peringatan Anda di Discord tidak terpengaruh, karena semuanya dikirim ke satu channel.",
  "discord.disconnect.body2":
    "Memutuskan juga membebaskan akun Discord ini, jadi Anda atau orang lain bisa menghubungkannya lagi ke sebuah akun Ripple.",
  "discord.disconnect.confirm": "Ya, putuskan",
  "discord.disconnect.working": "Memutuskan...",
  "discord.disconnect.cancel": "Batal",
  "discord.notConfigured.title": "Penghubungan Discord belum diaktifkan",
  "discord.notConfigured.body":
    "Situs ini belum menyiapkan aplikasi Discord-nya, jadi belum ada yang bisa dihubungkan. Anda tidak melakukan kesalahan.",
  "discord.notConnected":
    "Belum terhubung. Kami hanya menyimpan id akun Discord Anda. Kami tidak pernah memposting atas nama Anda, dan tidak menyimpan token Discord. Channel pribadi dibuat setelah Anda {joinLink}.",
  "discord.connect": "Hubungkan Discord",
  "discord.consentNotice":
    "Discord akan bertanya apakah kami boleh bergabung ke server atas nama Anda. Izin itulah yang kami pakai untuk menambahkan Anda ke server Ripple, dan kami tidak memakainya untuk hal lain.",
  "discord.setupWait":
    "Anda langsung berada di server. Peran Anda dan channel pribadi Anda dibuat oleh pemeriksaan yang berjalan setiap 10 menit, jadi tunggu beberapa menit.",
  "discord.joinFaster":
    "Sedang buru-buru? Bergabung lewat tautan di atas memberi Anda peran seketika.",
  "discord.server.member.title":
    "Anda berada di server Ripple",
  "discord.server.member.body":
    "Akun Anda terhubung dan Anda berada di server, jadi kedua bagian sudah selesai dan tidak ada yang menahan pembayaran Anda di sini.",
  "discord.server.setup.title":
    "Anda di server, kami masih menyiapkan Anda",
  "discord.server.setup.body":
    "Akun Anda terhubung dan Anda berada di server Ripple, jadi tidak ada yang menahan pembayaran Anda di sini. Peran Anda dan channel pribadi Anda dibuat oleh pemeriksaan yang berjalan setiap 10 menit. Tunggu beberapa menit; Anda tidak perlu melakukan apa pun.",
  "discord.server.missing.title":
    "Anda belum bergabung ke server Ripple",
  "discord.server.missing.body":
    "Akun Anda terhubung, tetapi Anda tidak berada di server Ripple, dan pembayaran tetap tertutup sampai Anda bergabung. Bergabung hanya perlu satu klik.",
  "discord.server.unknown.title":
    "Kami tidak dapat memeriksa server Ripple",
  "discord.server.unknown.body":
    "Akun Anda terhubung. Kami tidak dapat menanyakan ke Discord apakah Anda berada di server Ripple. Itu masalah kami, bukan Anda. Coba lagi sebentar, atau bergabung sendiri sekarang.",
  "resources.title": "Sumber daya",
  "resources.description":
    "Materi yang dibagikan tim Anda. Buka atau unduh apa pun di sini.",
  "resources.allResources": "Semua sumber daya",
  "resources.empty.title": "Belum ada apa pun di sini",
  "resources.empty.body":
    "Tim Anda akan menambahkan materi di sini. Setelah itu, Anda bisa membuka dan mengunduhnya dari halaman ini.",
  "resources.error.notFound":
    "Folder itu sudah tidak ada di sini. Kembali ke Semua sumber daya.",

  // ─── Resources: loading, the download action and every refusal class. ───

  "resources.loading": "Memuat…",
  "resources.download": "Unduh",
  "resources.downloadTitle": "Unduh {title}",
  "resources.retry": "Coba lagi",
  "resources.hidden.title": "Sumber daya dimatikan",
  "resources.hidden.body":
    "Organisasi Anda mematikan Sumber daya untuk peran Anda. Minta pemilik atau manajer menyalakannya lagi.",
  "resources.error.unauthenticated":
    "Sesi Anda sudah berakhir. Masuk lagi untuk melihat Sumber daya.",
  "resources.error.notEntitled":
    "Anda tidak punya akses ke Sumber daya. Tanyakan kepada pemilik atau manajer organisasi Anda.",
  "resources.error.refused":
    "Sumber daya tidak bisa dibuka. Tidak ada yang berubah.",
  "resources.error.server": "Ada masalah di sisi kami. Coba lagi sebentar lagi.",
  "resources.error.network":
    "Tidak bisa menjangkau server. Periksa koneksi Anda lalu coba lagi.",

  // ─── How long an edit took, and how long ago it finished. ───────────────

  "timing.took": "butuh {duration}",
  "timing.tookWithBreak": "butuh {duration} · {count} jeda",
  "timing.tookWithBreaks": "butuh {duration} · {count} jeda",
  "activity.justNow": "Baru saja",
  "activity.minutesAgo": "{count}m lalu",
  "activity.hoursAgo": "{count}h lalu",
  "activity.daysAgo": "{count}d lalu",
} satisfies Namespace;
