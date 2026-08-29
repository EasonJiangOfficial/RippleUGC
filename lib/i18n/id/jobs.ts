/**
 * INDONESIAN (id) — the `jobs` namespace. Mirrors lib/i18n/en/jobs.ts key for
 * key: a job the editor already holds, its clips, its countdown and its
 * delivery.
 *
 * ⚠️ `{step}` and `{steps}` arrive ALREADY FORMED from lib/editing/jobs-list.ts
 * and stay English, as do the duration units `formatDuration` renders. Only the
 * prose around them is translated here.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Discord, Drive, Instagram, TikTok, YouTube and
 * every `data-testid` value.
 *
 * ⚠️ NO PLURAL ENGINE. Indonesian marks no plural on the noun, so the clip /
 * ref and file / job pairs read the same in both members. The keys stay in step
 * with English because the CALL SITE chooses which one to ask for.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── components/editing/EditingJobsList.tsx ────────────────────────────────
  "list.stepper.aria": "{step}. Langkah: {steps}.",
  "list.row.noCampaign": "Tanpa kampanye",
  "list.row.unknownClient": "Klien tidak dikenal",
  // FOUR keys in English because a plural is a whole word there. Indonesian
  // needs no change between them, but the keys have to exist.
  "list.row.assets.oneClipOneRef": "{clips} klip · {refs} ref",
  "list.row.assets.oneClipManyRefs": "{clips} klip · {refs} ref",
  "list.row.assets.manyClipsOneRef": "{clips} klip · {refs} ref",
  "list.row.assets.manyClipsManyRefs": "{clips} klip · {refs} ref",
  "list.row.open.aria": "Buka {headline}",
  "list.row.showDetails.aria": "Tampilkan detail {headline}",
  "list.error.title": "Kami tidak bisa memuat pekerjaan editing Anda.",
  "list.error.retry": "Coba lagi",
  "list.loading": "Memuat pekerjaan Anda",
  "list.filters.aria": "Saring pekerjaan editing",
  "list.sort.label": "Urutkan",
  "list.summary.none": "Tidak ada yang menunggu Anda saat ini.",
  // The noun follows `{total}` and the verb follows `{yours}` in English. In
  // Indonesian the sentence does not change shape, so all three read the same.
  "list.summary.singleJob": "{yours} dari {total} pekerjaan menunggu Anda.",
  "list.summary.oneOfMany": "{yours} dari {total} pekerjaan menunggu Anda.",
  "list.summary.manyOfMany": "{yours} dari {total} pekerjaan menunggu Anda.",
  "list.filterEmpty": "Tidak ada apa pun di {filter}.",

  // ── components/editor/JobCountdown.tsx ─────────────────────────────────────
  "countdown.claim.unknown": "Jendela pengambilan tidak diketahui",
  "countdown.deliver.inProgress": "Sedang dikerjakan",
  "countdown.claim.closed": "Jendela pengambilan tutup: ini segera hangus",
  "countdown.deliver.pastDue": "Lewat tenggat: ini kembali ke pool",
  "countdown.claim.left": "{duration} lagi untuk mengambil",
  "countdown.deliver.left": "{duration} untuk mengirim",

  // ── components/editor/EditorClipAssets.tsx: IN ────────────────────────────
  "assets.kind.video": "Klip",
  "assets.kind.image": "Foto",
  "assets.kind.audio": "Suara",
  "assets.kind.other": "Berkas",
  "assets.loading": "MEMUAT",
  "assets.empty":
    "Tidak ada file tambahan di sini. Kreator hanya mengirim videonya.",
  "assets.meta": "{kind} · {size}",
  "assets.download": "Unduh",
  "assets.download.aria": "Unduh {filename}",
  "assets.linkUnavailable": "Link tidak tersedia",
  "assets.total.one": "{count} berkas · {size}",
  "assets.total.many": "{count} file · {size}",

  // ── components/editor/EditorClipAssets.tsx: OUT ───────────────────────────
  "delivery.heading": "File yang Anda kirim",
  "delivery.empty":
    "Belum ada yang dikirim balik. Tambahkan hasil editnya dan semua pendukungnya.",
  // The whole line per key, rather than a fragment glued on.
  "delivery.round": "Ronde {round} · {size}",
  "delivery.round.unfinished": "Ronde {round} · {size} · tidak selesai",
  "delivery.remove.aria": "Hapus {filename}",
  "delivery.working": "MEMPROSES",
  "delivery.busy.attaching": "Melampirkan",
  "delivery.busy.removing": "Menghapus",
  "delivery.add": "Tambah file pengiriman",
  "delivery.error.attach": "Tidak bisa melampirkan file itu.",
  "delivery.error.remove": "Tidak bisa menghapus file itu.",

  // ── components/editing/EditorJobsView.tsx ─────────────────────────────────
  // Split around a <Link>, so the sentence is two keys and the full stop after
  // the link stays structural JSX. "Discord" is a proper noun and never moves.
  "view.discord.note":
    "Permintaan pembayaran dan semua hal lain berjalan lewat Discord.",
  "view.discord.cta": "Selesaikan pengaturan Anda",
  "view.action.start": "Mulai edit",
  "view.action.pause": "Jeda",
  "view.action.resume": "Lanjut",
  "view.action.finish": "Selesai",
  "view.action.working": "Memproses",
  "view.action.error.notYours": "Pekerjaan ini tidak ditugaskan kepada Anda.",
  "view.action.error.failed": "Itu tidak berhasil. Coba lagi.",
  "view.action.error.network": "Kesalahan jaringan. Coba lagi.",
  "view.load.error.status": "Server menjawab {status}.",
  "view.load.error.unknown": "Terjadi kesalahan.",
  "view.title": "Pekerjaan",
  "view.capacity": "{active} dari {max} pekerjaan aktif",
  "view.assigned.heading": "Pekerjaan yang ditugaskan",
  "view.empty.title": "Belum ada pekerjaan",
  "view.empty.body":
    "Pekerjaan klien yang ditugaskan kepada Anda muncul di sini.",

  // ── components/editor/EditorJobAlertCard.tsx ──────────────────────────────
  "alert.headline.none": "Belum ada pekerjaan terbuka saat ini",
  "alert.headline.one": "{count} pekerjaan terbuka di marketplace",
  "alert.headline.many": "{count} pekerjaan terbuka di marketplace",
  "alert.detail.noneEmail":
    "Tidak ada yang menunggu diambil. Kami akan mengirim email begitu ada pekerjaan baru.",
  "alert.detail.none": "Tidak ada yang menunggu diambil.",
  "alert.detail.atCapacity":
    "Anda memegang {active} dari {max} pekerjaan aktif, jadi Anda tidak bisa mengambil lagi sebelum mengirim satu.",
  "alert.detail.race": "Editor pertama yang mengambil pekerjaan jadi pemiliknya.",
  "alert.cta": "Buka marketplace",
  "alert.email.toggle": "Kirimi saya email saat ada pekerjaan baru",

  // ── lib/editing/jobs-list.ts, RESOLVED AT THE CALL SITE ───────────────────
  // The filter chips. `list.filterEmpty` reuses the SAME key mid-sentence, so
  // these read naturally after "Tidak ada apa pun di …".
  "list.filter.all": "Semua",
  "list.filter.active": "Aktif",
  "list.filter.review": "Siap ditinjau",
  "list.filter.done": "Selesai",

  // The sort menu.
  "list.sort.needsYou": "Butuh Anda dulu",
  "list.sort.newest": "Terbaru",
  "list.sort.oldest": "Terlama",

  // The four stepper segments, in order. Also joined with ", " into `{steps}`.
  // "Editing" stays the loanword: it is the stage name this product already
  // uses in Indonesian ("pekerjaan editing", "tahap editing").
  "list.stepName.sent": "Dikirim",
  "list.stepName.editing": "Pengeditan",
  "list.stepName.delivered": "Terkirim",
  "list.stepName.accepted": "Diterima",

  // The stepper's own sentence, which becomes the `{step}` token above.
  "list.step.at": "Langkah {done} dari {total}: {name}",
  "list.step.notStarted": "Belum dimulai. Langkah 1 dari {total} adalah {name}",

  // The second badge a row wears while an EditBreak is open.
  "list.pausedBadge": "Waktu dijeda",

  // ── The row badge, in the EDITOR's voice ──────────────────────────────────
  "list.badge.readyToSend": "Belum dikirim",
  "list.badge.awaitingEditor": "Ditugaskan kepada Anda",
  "list.badge.editorWorking": "Anda sedang mengedit",
  "list.badge.revising": "Kembali untuk revisi",
  "list.badge.delivered": "Terkirim",
  "list.badge.inUse": "Disetujui",
  "list.badge.editorFinished": "Selesai",

  // ── The live state line, in the EDITOR's voice ────────────────────────────
  // `{duration}` arrives ALREADY FORMED ("1d 5h", "just now") and is never
  // reformatted here. ONE SENTENCE PER KEY, including the paused and the
  // "for {duration}" forms, so the clause order is chosen in Indonesian.
  "list.live.notSent": "Belum dikirim",
  "list.live.startOverdue": "Telat mulai {duration}",
  "list.live.deliveryOverdue": "Telat kirim {duration}",
  "list.live.waitingOnYou": "Menunggu Anda",
  "list.live.waitingOnYou.for": "Menunggu Anda {duration}",
  "list.live.editing": "Pengeditan",
  "list.live.editing.for": "Editing selama {duration}",
  "list.live.editing.paused": "Editing (dijeda)",
  "list.live.editing.for.paused": "Editing selama {duration} (dijeda)",
  "list.live.revising": "Kembali ke Anda untuk revisi",
  "list.live.revising.for": "Kembali ke Anda untuk revisi selama {duration}",
  "list.live.revising.paused": "Kembali ke Anda untuk revisi (dijeda)",
  "list.live.revising.for.paused":
    "Kembali ke Anda untuk revisi selama {duration} (dijeda)",
  "list.live.withCreator": "Di tangan kreator",
  "list.live.withCreator.for": "Di tangan kreator {duration}",
} satisfies Namespace;
