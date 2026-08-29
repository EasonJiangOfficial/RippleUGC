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
  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "Dashboard",
  "shell.nav.jobs": "Pekerjaan",
  "shell.nav.marketplace": "Marketplace",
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

  "application.portfolio.label": "Link portofolio atau reel",
  "application.portfolio.help":
    "Bagian yang paling menentukan. Sebuah reel, folder Drive, atau channel: di mana pun hasil kerja Anda bisa ditonton. Maksimal {max}.",
  "application.portfolio.linkLabel": "Link portofolio {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "Hapus link {index}",
  "application.portfolio.addLink": "Tambah link lain",

  "application.years.label": "Lama pengalaman mengedit video pendek",

  "application.software.label": "Software utama",
  "application.software.otherLabel": "Software lain yang mana",
  "application.software.otherPlaceholder": "Yang mana?",

  "application.capacity.label": "Jumlah video yang bisa Anda selesaikan per minggu",
  "application.capacity.help":
    "Jawab realistis: angka ini yang kami pakai untuk mencocokkan pekerjaan. Terpisah dari itu, Ripple mengizinkan Anda memegang {max} pekerjaan sekaligus, jadi angka yang lebih besar di sini berarti pengerjaan lebih cepat, bukan antrean lebih panjang.",
  "application.capacity.option": "{count} per minggu",

  "application.turnaround.label": "Waktu pengerjaan biasa untuk satu video",
  "application.turnaround.help":
    "Dari mengambil pekerjaan sampai mengirimkannya. Tenggat Ripple sendiri adalah {hours} jam. Jawab jujur, kami lebih baik tahu sekarang.",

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
  "become.none.intro":
    "Editor di Ripple mengambil pekerjaan editing dari kreator di seluruh platform. Jawab pertanyaan berikut dan seseorang akan membacanya langsung, biasanya dalam sehari. Anda bisa bergabung ke brand atau komunitas tertentu nanti, di samping pool umum.",
  "become.pending.body":
    "Lamaran Anda sudah kami terima. Setiap editor disetujui secara manual, jadi butuh sedikit waktu. Anda akan mendapat akses ke ruang kerja editor begitu lamaran lolos.",
  "become.pending.sentLabel": "Yang Anda kirim",
  "become.pending.edit": "Ubah jawaban saya",
  "become.approved.body":
    "Anda sudah disetujui dan masuk pool umum Ripple. Buka marketplace untuk mengambil pekerjaan pertama Anda.",
  "become.approved.cta": "Buka marketplace editor",
  "become.revoked.body":
    "Akses editor pada akun ini dimatikan. Jika menurut Anda itu keliru, balas email Ripple mana pun dan kami akan memeriksanya.",
  "become.backToDashboard": "Kembali ke dashboard Anda",

  // ─── THE ANSWERS, READ BACK (EditorApplicationSummary.tsx) ──────────────
  "summary.empty":
    "Tidak ada lamaran tersimpan. Editor ini ditambahkan langsung oleh admin.",
  "summary.row.portfolio": "Portofolio",
  "summary.row.experience": "Pengalaman",
  "summary.row.software": "Software",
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
  "dashboard.person.total": "Total",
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
} satisfies Namespace;
